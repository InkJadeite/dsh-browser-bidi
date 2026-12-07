// judge.mjs — the pluggable judgment hook inside the tool middleware.
// `none` is the default and changes nothing; `http` posts one compact request
// to a local model endpoint and accepts execute / skip / rewrite. Any failure
// or timeout falls back to execute (fail-open) and is recorded for tracing.
const READ_TOOLS = new Set([
  'bidi_list_pages', 'bidi_status', 'bidi_snapshot', 'bidi_text', 'bidi_find',
  'bidi_network', 'bidi_console', 'bidi_events',
]);
const REWRITE_TOOLS = new Set([
  'bidi_click', 'bidi_fill', 'bidi_press', 'bidi_scroll', 'bidi_navigate',
  'web_act', 'web_open',
]);

export const JUDGE_READ_TOOLS = READ_TOOLS;
export const JUDGE_REWRITE_TOOLS = REWRITE_TOOLS;

/** Create the configured judge. */
export function createJudge({ getConfig, logger }) {
  return {
    kind: () => getConfig().judgeType,
    async decide(request, signal) {
      const config = getConfig();
      if (config.judgeType !== 'http' || !config.judgeUrl) {
        return { decision: 'execute', source: 'none' };
      }
      const started = Date.now();
      try {
        const response = await fetch(config.judgeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
          signal: AbortSignal.any([AbortSignal.timeout(config.judgeTimeoutMs), signal].filter(Boolean)),
        });
        if (!response.ok) throw new Error(`judge HTTP ${response.status}`);
        const answer = await response.json();
        const decision = String(answer?.decision || 'execute');
        if (!['execute', 'skip', 'rewrite'].includes(decision)) {
          throw new Error(`judge returned unknown decision "${decision}"`);
        }
        if (decision === 'rewrite') {
          if (!REWRITE_TOOLS.has(request.tool)) throw new Error(`tool ${request.tool} is not rewritable`);
          if (typeof answer.args !== 'object' || answer.args === null || Array.isArray(answer.args)) {
            throw new Error('judge rewrite needs an args object');
          }
        }
        if (decision === 'skip' && !READ_TOOLS.has(request.tool)) {
          throw new Error(`only read tools may be skipped; ${request.tool} is not one`);
        }
        return {
          decision,
          args: answer.args,
          reason: answer.reason,
          confidence: answer.confidence,
          source: 'http',
          ms: Date.now() - started,
        };
      } catch (error) {
        logger?.warn?.(`[browser-bidi] judge fell back to execute: ${error.message}`);
        return { decision: 'execute', source: 'fallback', error: error.message, ms: Date.now() - started };
      }
    },
  };
}
