export const PREPROCESSING_VERSION = 1;
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
}
export function normalize(text: string): string | null {
  if (text.length > 65536 || /[^\x00-\x7f]/.test(text)) return null;
  return text.replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/gm, '')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, 'https://redacted@')
    .replace(/\b(?:gh[pousr]_[a-z0-9]+|github_pat_[a-z0-9_]+)\b/gi, 'redacted')
    .replace(/\b(?:token|password|secret|authorization)\s*[:=]\s*[^\r\n]+/gi, 'redacted')
    .trim();
}
