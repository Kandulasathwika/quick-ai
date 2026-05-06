const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Comma-separated override, e.g. `GEMINI_MODEL_CHAIN=gemini-2.5-flash,gemini-2.5-flash-lite`
 * Defaults avoid deprecated gemini-2.0-flash when possible.
 */
export function getGeminiModelChain() {
    const raw = process.env.GEMINI_MODEL_CHAIN;
    if (raw?.trim()) {
        return raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview'];
}

function shouldTryAlternateModel(error) {
    const status = error?.status ?? error?.response?.status;
    if (status === 401 || status === 403) return false;
    if (isRateLimitError(error)) return true;
    if (status === 404) return true;
    const msg = String(error?.message ?? '').toLowerCase();
    if (status === 400 && (msg.includes('model') || msg.includes('invalid'))) return true;
    return false;
}

/** Treat as retryable overload (Gemini / Google often returns 429). */
export function isRateLimitError(error) {
    const status = error?.status ?? error?.response?.status;
    const msg = String(error?.message ?? '');
    return (
        status === 429 ||
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('Too Many Requests')
    );
}

/**
 * Retries chat.completions.create on rate limits with exponential backoff.
 */
export async function chatCompletionWithRetry(openaiClient, params, { maxRetries = 5 } = {}) {
    let lastErr;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
            return await openaiClient.chat.completions.create(params);
        } catch (err) {
            lastErr = err;
            const retryable = isRateLimitError(err);
            if (!retryable || attempt === maxRetries - 1) {
                throw err;
            }
            const delayMs = Math.min(12000, 1000 * 2 ** attempt);
            await sleep(delayMs);
        }
    }
    throw lastErr;
}

/**
 * Tries each model in {@link getGeminiModelChain} when the previous hits rate limits
 * or an incompatible / missing model error.
 */
export async function chatCompletionWithModelFallback(openaiClient, params, { maxRetriesPerModel = 5 } = {}) {
    const models = getGeminiModelChain();
    let lastErr;
    for (let i = 0; i < models.length; i++) {
        const model = models[i];
        try {
            return await chatCompletionWithRetry(openaiClient, { ...params, model }, { maxRetries: maxRetriesPerModel });
        } catch (err) {
            lastErr = err;
            const tryNext = i < models.length - 1 && shouldTryAlternateModel(err);
            if (tryNext) {
                console.warn(`[Gemini] model ${model} failed (${err.message}); trying fallback`);
            }
            if (!tryNext) throw err;
        }
    }
    throw lastErr;
}

export function friendlyAiError(error) {
    if (isRateLimitError(error)) {
        return 'Gemini rate limit or quota reached for all tried models. Wait and retry, set GEMINI_MODEL_CHAIN in .env, or raise limits / verify billing at Google AI Studio.';
    }
    return error?.message ?? 'Something went wrong';
}
