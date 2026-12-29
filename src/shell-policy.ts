import { backoffSeconds } from './retry-policy.js';

export const APPROVED_DEP_HOSTS = [
  'repo.maven.apache.org',
  'repo1.maven.org',
  'plugins.gradle.org',
  'services.gradle.org',
  'dl.google.com',
  'maven.pkg.jetbrains.space',
] as const;

export interface ShellRetryConfig {
  maxRetries: number;
  jobMaxRetries: number | null;
  confidenceThreshold: number;
  initialDelaySeconds: number;
  backoffMultiplier: number;
  maxDelaySeconds: number;
  jitterRatio: number;
  dryRun: boolean;
  allowedTestHosts: string[];
}

export interface ScriptEligibility {
  eligible: boolean;
  reason: string;
  executable?: string;
  args?: string[];
}

export interface Causal429Assessment {
  correlated429: boolean;
  mixedFailure: boolean;
  reason: string;
  excerpt: string;
}

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const TS_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T\S+\s+/;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GRADLE_BIN_RE = /^(?:\.\/gradlew|gradlew|gradle|.*\/gradlew)$/;
const UNSAFE_TASK_RE =
  /(?:^|:)(?:publish\w*|\w*publish\w*|upload\w*|deploy\w*|promote\w*|release|sonatype\w*|nexus\w*|artifactory\w*|closeandrelease\w*)$/i;

const HTTP_429_RE =
  /(?:received\s+status\s+code\s+429\b|http(?:\/\d(?:\.\d)?)?\s+429\b|status(?:\s+code)?\s*(?:=|:|is)?\s*429\b)/i;
const GRADLE_DEP_FAIL_RE =
  /(?:could not resolve|could not download|could not get|could not head|failed to get resource|unable to load maven meta-data|repository (?:mavenrepo|gradle central plugin repository) is disabled|artifactresolutionexception)/i;
const PERMANENT_FAILURE_RE =
  /(?:compilation error|unresolved reference|type mismatch|e:\s+file:\/\/|there were failing tests|assertionerror|assertionfailederror|comparisonfailure|spotless\w*check|format violations|received\s+status\s+code\s+40[134]\b|http(?:\/\d(?:\.\d)?)?\s+40[134]\b|task\s+':[^']*compile\w*'\s+failed)/i;
const URL_HOST_RE = /https?:\/\/([a-z0-9.-]+)(?::\d+)?\//gi;
const HOST_VALID_RE = /^[a-z0-9.-]+$/;

export function validateShellConfig(raw: Partial<ShellRetryConfig>): ShellRetryConfig {
  const maxRetries = raw.maxRetries ?? 3;
  const jobMaxRetries = raw.jobMaxRetries ?? null;
  const confidenceThreshold = raw.confidenceThreshold ?? 0.8;
  const initialDelaySeconds = raw.initialDelaySeconds ?? 60;
  const backoffMultiplier = raw.backoffMultiplier ?? 2;
  const maxDelaySeconds = raw.maxDelaySeconds ?? 300;
  const jitterRatio = raw.jitterRatio ?? 0.2;
  const dryRun = raw.dryRun ?? false;
  const allowedTestHosts = raw.allowedTestHosts ?? [];

  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 5) {
    throw new Error('Invalid maxRetries (must be integer 0-5)');
  }
  if (
    jobMaxRetries !== null &&
    (!Number.isSafeInteger(jobMaxRetries) || jobMaxRetries < 0 || jobMaxRetries > 20)
  ) {
    throw new Error('Invalid jobMaxRetries (must be null or integer 0-20)');
  }
  if (!Number.isFinite(confidenceThreshold) || confidenceThreshold < 0.5 || confidenceThreshold > 1) {
    throw new Error('Invalid confidenceThreshold (must be 0.5-1.0)');
  }
  if (!Number.isFinite(initialDelaySeconds) || initialDelaySeconds < 0 || initialDelaySeconds > 300) {
    throw new Error('Invalid initialDelaySeconds (must be 0-300)');
  }
  if (!Number.isFinite(backoffMultiplier) || backoffMultiplier < 1 || backoffMultiplier > 10) {
    throw new Error('Invalid backoffMultiplier (must be 1-10)');
  }
  if (!Number.isFinite(maxDelaySeconds) || maxDelaySeconds < 0 || maxDelaySeconds > 900) {
    throw new Error('Invalid maxDelaySeconds (must be 0-900)');
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 0.5) {
    throw new Error('Invalid jitterRatio (must be 0-0.5)');
  }
  if (typeof dryRun !== 'boolean') {
    throw new Error('Invalid dryRun (must be boolean)');
  }
  if (
    !Array.isArray(allowedTestHosts) ||
    allowedTestHosts.some((h) => typeof h !== 'string' || !HOST_VALID_RE.test(h.toLowerCase()))
  ) {
    throw new Error('Invalid allowedTestHosts');
  }

  return {
    maxRetries,
    jobMaxRetries,
    confidenceThreshold,
    initialDelaySeconds,
    backoffMultiplier,
    maxDelaySeconds,
    jitterRatio,
    dryRun,
    allowedTestHosts: allowedTestHosts.map((h) => h.toLowerCase()),
  };
}

export function computeJitteredBackoffSeconds(
  retryCount: number,
  config: Pick<ShellRetryConfig, 'initialDelaySeconds' | 'backoffMultiplier' | 'maxDelaySeconds' | 'jitterRatio'>,
  randomFn: () => number = Math.random
): number {
  const base = backoffSeconds(
    retryCount,
    config.initialDelaySeconds,
    config.backoffMultiplier,
    config.maxDelaySeconds
  );
  if (base === 0 || config.jitterRatio === 0) {
    return base;
  }
  const factor = 1 + (randomFn() * 2 - 1) * config.jitterRatio;
  const jittered = Math.round(base * factor * 1000) / 1000;
  return Math.max(0, Math.min(config.maxDelaySeconds, jittered));
}

function normalizeScriptLines(script: string): string | null {
  // Join backslash line continuations first, then drop blank and comment lines.
  const joined = script.replace(/\\\r?\n/g, ' ');
  const activeLines = joined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (activeLines.length !== 1) {
    return null;
  }
  return activeLines[0]!;
}

function tokenizeSimpleShellCommand(line: string): { ok: true; tokens: string[] } | { ok: false; reason: string } {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '`') return { ok: false, reason: 'command_substitution' };
      if (ch === '$' && line[i + 1] === '(') return { ok: false, reason: 'command_substitution' };
      if (ch === '\\' && i + 1 < line.length) {
        current += line[++i]!;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    // Outside quotes: reject compound/pipeline/redirect/substitution/subshell/background operators.
    if (ch === ';' || ch === '&' || ch === '|' || ch === '>' || ch === '<' || ch === '(' || ch === ')' || ch === '`') {
      return { ok: false, reason: 'unsafe_shell_operator' };
    }
    if (ch === '$' && line[i + 1] === '(') {
      return { ok: false, reason: 'command_substitution' };
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      current += line[++i]!;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (quote !== null) {
    return { ok: false, reason: 'unbalanced_quotes' };
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return { ok: true, tokens };
}

export function assessScriptEligibility(scriptContent: string): ScriptEligibility {
  if (typeof scriptContent !== 'string' || scriptContent.trim().length === 0) {
    return { eligible: false, reason: 'empty_script' };
  }
  const singleLine = normalizeScriptLines(scriptContent);
  if (singleLine === null) {
    return { eligible: false, reason: 'multi_command_script' };
  }

  const parsed = tokenizeSimpleShellCommand(singleLine);
  if (!parsed.ok) {
    return { eligible: false, reason: parsed.reason };
  }

  let idx = 0;
  while (idx < parsed.tokens.length && ENV_ASSIGN_RE.test(parsed.tokens[idx]!)) {
    idx++;
  }
  if (idx >= parsed.tokens.length) {
    return { eligible: false, reason: 'no_executable' };
  }

  const executable = parsed.tokens[idx]!;
  if (!GRADLE_BIN_RE.test(executable)) {
    return { eligible: false, reason: 'non_gradle_command' };
  }

  const args = parsed.tokens.slice(idx + 1);
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    if (UNSAFE_TASK_RE.test(arg)) {
      return { eligible: false, reason: 'unsafe_gradle_task' };
    }
  }

  return { eligible: true, reason: 'eligible_gradle_command', executable, args };
}

function cleanLine(line: string): string {
  return line
    .replace(ANSI_RE, '')
    .replace(TS_PREFIX_RE, '')
    .replace(/[^\x00-\x7f]/g, '')
    .trimEnd();
}

function extractHosts(text: string): string[] {
  const hosts: string[] = [];
  URL_HOST_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_HOST_RE.exec(text)) !== null) {
    hosts.push(match[1]!.toLowerCase());
  }
  return hosts;
}

export function assessCausalHttp429(
  rawOutput: string,
  options?: { allowedTestHosts?: readonly string[]; maxExcerptChars?: number }
): Causal429Assessment {
  const maxExcerptChars = options?.maxExcerptChars ?? 4000;
  const approvedHosts = new Set<string>([
    ...APPROVED_DEP_HOSTS,
    ...(options?.allowedTestHosts ?? []).map((h) => h.toLowerCase()),
  ]);

  const cleanedLines = rawOutput
    .split(/\r?\n/)
    .map(cleanLine)
    .filter((line) => line.trim().length > 0);
  const fullClean = cleanedLines.join('\n');

  // Prefer the terminal Gradle failure block ("FAILURE: Build failed with an exception") if present.
  let failureStart = -1;
  for (let i = cleanedLines.length - 1; i >= 0; i--) {
    if (/FAILURE:\s+Build failed/i.test(cleanedLines[i]!)) {
      failureStart = i;
      break;
    }
  }
  const terminalLines = failureStart >= 0 ? cleanedLines.slice(failureStart) : cleanedLines.slice(-80);
  const terminalText = terminalLines.join('\n');

  // Build bounded causal excerpt around 429 inside terminal block (or terminal tail).
  const hitIndex = terminalLines.findIndex((line) => HTTP_429_RE.test(line));
  const excerptLines =
    hitIndex >= 0
      ? terminalLines.slice(Math.max(0, hitIndex - 6), Math.min(terminalLines.length, hitIndex + 10))
      : terminalLines.slice(0, 20);
  const excerpt = excerptLines.join('\n').slice(0, maxExcerptChars);

  const hasTerminal429 = HTTP_429_RE.test(terminalText);
  const hasDepFailure = GRADLE_DEP_FAIL_RE.test(terminalText);
  const hosts = extractHosts(terminalText);
  const hasApprovedHost = hosts.some((h) => approvedHosts.has(h));
  const hasPermanentFailure = PERMANENT_FAILURE_RE.test(fullClean);

  if (hasPermanentFailure) {
    return {
      correlated429: false,
      mixedFailure: hasTerminal429,
      reason: hasTerminal429 ? 'mixed_failure' : 'permanent_failure',
      excerpt,
    };
  }

  if (!hasTerminal429) {
    return {
      correlated429: false,
      mixedFailure: false,
      reason: HTTP_429_RE.test(fullClean) ? 'incidental_429' : 'no_http_429',
      excerpt,
    };
  }

  if (!hasDepFailure || !hasApprovedHost) {
    return {
      correlated429: false,
      mixedFailure: false,
      reason: !hasDepFailure ? 'uncorrelated_429' : 'unapproved_host',
      excerpt,
    };
  }

  return {
    correlated429: true,
    mixedFailure: false,
    reason: 'correlated_gradle_http_429',
    excerpt,
  };
}
