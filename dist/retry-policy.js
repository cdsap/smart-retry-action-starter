export function decide(input) {
    const count = Number.isSafeInteger(input.attempt) && input.attempt >= 1 ? input.attempt - 1 : 0;
    const reject = (reason) => ({ eligible: false, requestRetry: false, reason, retryCount: count });
    if (!Number.isSafeInteger(input.attempt) || input.attempt < 1 ||
        !Number.isSafeInteger(input.maxRetries) || input.maxRetries < 0 || input.maxRetries > 5 ||
        !Number.isFinite(input.threshold) || input.threshold < 0.5 || input.threshold > 1)
        return reject('invalid configuration');
    if (!input.sameRepository || !input.allowedWorkflow)
        return reject('unauthorized workflow');
    if (input.attempt !== input.expectedAttempt || input.status !== 'completed' || input.conclusion !== 'failure')
        return reject('stale or ineligible run');
    if (count >= input.maxRetries)
        return reject('retry budget exhausted');
    if (!input.jobs.length || input.jobs.some(j => j.permanentOrUnknown || !j.correlated429 ||
        !Number.isFinite(j.score) || j.score > 1 || j.score < input.threshold))
        return reject('failed job not eligible');
    return { eligible: true, requestRetry: !input.dryRun, reason: input.dryRun ? 'dry run' : 'eligible', retryCount: count };
}
export function backoffSeconds(retryCount, initial = 60, multiplier = 2, cap = 300) {
    if (!Number.isSafeInteger(retryCount) || retryCount < 0 || retryCount > 5 ||
        ![initial, multiplier, cap].every(Number.isFinite) || initial < 0 || multiplier < 1 || cap < 0 || cap > 900)
        throw new Error('invalid backoff');
    return Math.min(cap, initial * multiplier ** retryCount);
}
