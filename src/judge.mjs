// judge.mjs — the System One decision client.
//
// One POST {model, state, questions} → {model, answers, usage}. The plugin never
// lets a decision model generate text: callers send typed questions (noul /
// choice / score) and read probabilities back. Any failure, timeout or malformed
// answer returns null, and the caller keeps the path it would have taken without
// a judge. Nothing here can make the plugin act more than it would have.
const MAX_QUESTIONS = 32;

/** Create the configured System One client. */
export function createJudge({ getConfig, logger }) {
  return {
    kind: () => getConfig().judgeType,

    enabled() {
      const config = getConfig();
      return config.judgeType === 'systemone' && Boolean(config.judgeUrl);
    },

    minConfidence() {
      return getConfig().judgeMinConfidence;
    },

    /**
     * Ask one batch of typed questions about a shared state.
     * @returns {Promise<{answers: object, ms: number, model: string}|null>} null when the judge is off or unusable.
     */
    async ask({ state, questions, signal }) {
      const config = getConfig();
      if (config.judgeType !== 'systemone' || !config.judgeUrl) return null;
      const names = Object.keys(questions || {});
      if (names.length === 0) return null;
      if (names.length > MAX_QUESTIONS) {
        logger?.warn?.(`[browser-bidi] judge skipped: ${names.length} questions exceed the ${MAX_QUESTIONS} per request limit`);
        return null;
      }
      const key = config.judgeApiKeyEnv ? process.env[config.judgeApiKeyEnv] : '';
      const started = Date.now();
      try {
        const response = await fetch(config.judgeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({ model: config.judgeModel, state, questions }),
          signal: AbortSignal.any([AbortSignal.timeout(config.judgeTimeoutMs), signal].filter(Boolean)),
        });
        if (!response.ok) throw new Error(`systemone HTTP ${response.status}`);
        const body = await response.json();
        const answers = body?.answers;
        if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
          throw new Error('systemone returned no answers');
        }
        return {
          answers,
          ms: Date.now() - started,
          model: String(body?.model || config.judgeModel),
        };
      } catch (error) {
        logger?.warn?.(`[browser-bidi] judge unavailable, keeping the default path: ${error.message}`);
        return null;
      }
    },
  };
}
