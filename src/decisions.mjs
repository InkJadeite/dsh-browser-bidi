// decisions.mjs — the System One questions this plugin asks, and how their
// answers are read.
//
// The wording is part of the decision, so every operator lives here as code and
// is never assembled at runtime: a question that drifts cannot be benchmarked.
//
// Two rules hold for every flow:
//   fail-open    — judge.ask() returns null when the endpoint is off, slow or
//                  malformed; the flow then returns null and its caller keeps
//                  the behaviour it had before a judge existed.
//   tighten-only — a flow may refuse, warn or narrow a read. None of them makes
//                  the plugin act more than it would have acted on its own.

const MAX_CANDIDATES = 12;
const MAX_FIELDS = 24;
const MAX_VALUES = 16;
const MAX_PRUNE = 30;

/** A yes/no question. Its criteria may only carry `true` and `false`. */
const noul = (instructions, criteria) => ({
  type: 'noul',
  instructions,
  ...(criteria ? { criteria } : {}),
});

/** A single-choice question; criteria maps an option name to its meaning. */
const choice = (instructions, criteria) => ({ type: 'choice', instructions, criteria });

/**
 * Read a noul answer. A probability near 0.5 means the model is unsure, not
 * that the condition half holds, so the band around 0.5 stays undecided.
 */
export function readNoul(answer, min) {
  const p = Number(answer?.noul);
  if (!Number.isFinite(p)) return { decided: false, value: null, p: null, reason: 'malformed' };
  if (p >= min) return { decided: true, value: true, p };
  if (p <= 1 - min) return { decided: true, value: false, p };
  return { decided: false, value: null, p, reason: 'unsure' };
}

/**
 * Read a choice answer. An explicit abstain option, a confidence under the
 * threshold and a close call between the top two all stay undecided.
 */
export function readChoice(answer, { min, margin = 0.15, abstain = '' } = {}) {
  const raw = answer?.probabilities;
  const probabilities = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  let chosen = String(answer?.choice || '');
  let confidence = Number(answer?.confidence);
  let runnerUp = 0;
  if (probabilities) {
    const ranked = Object.entries(probabilities)
      .map(([name, p]) => [name, Number(p)])
      .filter(([, p]) => Number.isFinite(p))
      .sort((left, right) => right[1] - left[1]);
    if (ranked.length) {
      if (!chosen) chosen = ranked[0][0];
      confidence = ranked[0][1];
      runnerUp = ranked[1]?.[1] ?? 0;
    }
  }
  if (!chosen) return { decided: false, value: null, confidence: null, reason: 'malformed' };
  if (abstain && chosen === abstain) return { decided: false, value: null, confidence, reason: 'abstain' };
  if (!Number.isFinite(confidence) || confidence < min) {
    return { decided: false, value: null, confidence, reason: 'low-confidence' };
  }
  if (confidence - runnerUp < margin) {
    return { decided: false, value: null, confidence, reason: 'close-call' };
  }
  return { decided: true, value: chosen, confidence };
}

/** One element as the decision model sees it. */
function describe(item, index) {
  return {
    index,
    role: String(item?.role || ''),
    name: String(item?.name || '').slice(0, 80),
    tag: String(item?.tag || '').toLowerCase(),
    selector: String(item?.selector || '').slice(0, 120),
  };
}

/** One element as a choice option's meaning. */
function optionText(item, index) {
  const parts = [item?.role || String(item?.tag || '').toLowerCase() || 'element'];
  if (item?.name) parts.push(`"${String(item.name).slice(0, 60)}"`);
  if (item?.selector) parts.push(String(item.selector).slice(0, 80));
  return `${index}: ${parts.join(' ')}`;
}

/* ------------------------------------------------------------------ guard */

/**
 * The operations a decision model may veto. Everything else returns null, so
 * the guard costs nothing on ordinary reads and clicks.
 */
export function guardedAction(tool, args) {
  const a = args || {};
  if (tool === 'bidi_upload') {
    return {
      action: 'upload local files into the page',
      detail: { files: (Array.isArray(a.files) ? a.files : []).slice(0, 10).map(String) },
    };
  }
  if (tool === 'bidi_eval_script') {
    return {
      action: 'run JavaScript in the page',
      detail: { expression: String(a.expression || '').slice(0, 400) },
    };
  }
  if (tool === 'bidi_cookies' && a.action && a.action !== 'list') {
    return {
      action: `${a.action} a cookie`,
      detail: { name: String(a.name || ''), domain: String(a.domain || '') },
    };
  }
  if (tool === 'bidi_dialog' && a.accept !== false) {
    return {
      action: 'accept a blocking dialog',
      detail: { text: String(a.text || '').slice(0, 120) },
    };
  }
  if (tool === 'bidi_download' && a.action === 'allow') {
    return {
      action: 'let the browser save downloads to a folder',
      detail: { path: String(a.path || '') },
    };
  }
  if (tool === 'web_act') {
    const risky = (Array.isArray(a.actions) ? a.actions : [])
      .filter((step) => step && (step.op === 'upload' || step.op === 'eval'));
    if (!risky.length) return null;
    return {
      action: 'run a batch that uploads files or evaluates script',
      detail: {
        steps: risky.slice(0, 8).map((step) => ({
          op: step.op,
          files: step.files,
          expression: String(step.expression || '').slice(0, 200),
        })),
      },
    };
  }
  return null;
}

/**
 * Judge whether a sensitive operation belongs to the page's task.
 *
 * A confident "no" refuses, a confident "yes" lets the call continue, and an
 * unsure answer asks the user through the host's approval seam. A malformed or
 * missing answer is no opinion at all: the call continues on the default path.
 */
export async function guard(judge, { tool, args, page, signal }) {
  const target = guardedAction(tool, args);
  if (!target || !judge?.enabled?.()) return null;
  const intent = String(args?.intent || '').trim().slice(0, 300);
  const questions = {
    in_scope: noul('这个操作是否只涉及当前页面任务需要的内容？', {
      true: '只涉及当前页面任务需要的文件、脚本、域名或数据',
      false: '涉及与任务无关的本地文件、凭据、第三方域名或数据',
    }),
  };
  if (intent) {
    questions.serves_intent = noul('这个操作是否服务于陈述的意图？', {
      true: '操作直接服务于该意图',
      false: '操作与该意图无关，或超出该意图',
    });
  }
  const result = await judge.ask({
    state: {
      page: { url: String(page?.url || ''), title: String(page?.title || '') },
      operation: target.action,
      parameters: target.detail,
      statedIntent: intent || '(not stated)',
    },
    questions,
    signal,
  });
  if (!result) return null;
  const min = judge.minConfidence();
  const scope = readNoul(result.answers.in_scope, min);
  if (scope.decided && scope.value === false) {
    return { effect: 'deny', reason: `out of scope: ${target.action}`, p: scope.p, ms: result.ms };
  }
  const serves = questions.serves_intent ? readNoul(result.answers.serves_intent, min) : null;
  if (serves?.decided && serves.value === false) {
    return {
      effect: 'deny', reason: `does not serve the stated intent: ${target.action}`,
      p: serves.p, ms: result.ms,
    };
  }
  const unsure = [scope, serves].some((answer) => answer && answer.p !== null && !answer.decided);
  if (unsure) {
    return {
      effect: 'ask',
      reason: `safety check is unsure whether ${target.action} belongs to this page task`,
      display: {
        en: `The safety check is unsure whether this operation belongs to the current page task: ${target.action}. Allow it once?`,
        zh: `安全校验不确定这个操作是否与当前页面任务相关：${target.action}。允许本次执行吗？`,
      },
      p: scope.p ?? serves?.p ?? null,
      ms: result.ms,
    };
  }
  return { effect: 'allow', ms: result.ms };
}

/**
 * Sensitive operations can be released by a host permission mode before the
 * System One guard asks anything:
 *   auto                — Auto review (experimental) runs its own per-call
 *                         reviewer. Allowed calls proceed; denied calls are
 *                         relayed to the user by that layer, not by us.
 *   danger-full-access  — Full access explicitly runs sensitive operations
 *                         with no approval prompts; asking would only fail
 *                         closed under the paired `never` policy.
 * Every other preset returns null and keeps the judge's deny/ask flow.
 */
export function hostGuardRoute({ preset } = {}) {
  if (preset === 'auto') return 'auto-review';
  if (preset === 'danger-full-access') return 'full-access';
  return null;
}

/**
 * The host `tools/pre-execute` listener for the safety guard. It is a
 * waterfall member: anything it does not refuse or ask about continues through
 * `next()`, so ordinary tools and other plugins' policy are untouched.
 * `sessionPreset(exec)` reads the calling session's effective preset; when it
 * names Auto review or Full access, the host's release flow owns the call.
 */
export function createGuardHook({ judge, browser, logger, sessionPreset }) {
  return async (exec, next) => {
    if (!judge?.enabled?.()) return next();
    const tool = String(exec?.name || '');
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    if (!guardedAction(tool, args)) return next();
    let preset = null;
    try {
      preset = sessionPreset?.(exec) ?? null;
    } catch (error) {
      logger?.debug?.(`[browser-bidi] guard preset lookup skipped: ${error.message}`);
    }
    const route = hostGuardRoute({ preset });
    if (route) {
      logger?.debug?.(`[browser-bidi] guard released ${tool} by host ${route} mode (preset=${preset})`);
      return next();
    }
    let page = null;
    try {
      const pages = browser?.listPages?.().pages || [];
      const wanted = args?.pageId || browser?.lastPageId;
      page = pages.find((item) => item.id === wanted) || pages[0] || null;
    } catch { /* no page registry: the guard still sees the operation itself */ }
    let verdict = null;
    try {
      verdict = await guard(judge, { tool, args, page, signal: exec?.signal });
    } catch (error) {
      logger?.debug?.(`[browser-bidi] guard skipped: ${error.message}`);
      return next();
    }
    if (verdict?.effect === 'deny') return { kind: 'deny', reason: `refused by the safety check (${verdict.reason})` };
    if (verdict?.effect === 'ask') {
      return {
        kind: 'ask',
        reason: `approval needed for a sensitive browser operation: ${verdict.reason}`,
        displayReason: { en: verdict.display.en, zh: verdict.display.zh, 'zh-CN': verdict.display.zh },
      };
    }
    return next();
  };
}

/* ---------------------------------------------------------------- captcha */

/**
 * Tell a verification wall that actually blocks the page apart from a
 * verification widget that merely lives in the DOM. Reports only; it never
 * tries to get past one.
 */
export async function captcha(judge, { page, state, action, signal }) {
  const result = await judge.ask({
    state: {
      page: { url: String(page?.url || ''), title: String(page?.title || '') },
      lastAction: String(action || ''),
      readiness: String(state?.readyState || ''),
      dialogs: (state?.dialogs || []).slice(0, 6),
      overlays: (state?.overlays || []).slice(0, 4),
      loading: (state?.loading || []).slice(0, 4),
      focus: state?.focus || null,
    },
    questions: {
      blocked: noul('当前页面是否要求用户完成人机验证才能继续操作？', {
        true: '页面正在要求完成验证码、滑块、点选图片或短信邮箱验证码，不完成就无法继续',
        false: '页面没有要求人机验证；出现的弹层只是常驻元素、提示或广告',
      }),
      kind: choice('如果需要人机验证，是哪一种？', {
        none: '不需要人机验证',
        slider: '拖动滑块完成拼图或对齐',
        image_pick: '在图片中点选指定的文字、物体或格子',
        code: '输入短信或邮箱收到的验证码',
        ocr: '识别并输入图片里的字符',
        unknown: '需要验证，但看不出是哪一种',
      }),
    },
    signal,
  });
  if (!result) return null;
  const min = judge.minConfidence();
  const blocked = readNoul(result.answers.blocked, min);
  if (!blocked.decided) return { detected: false, undecided: true, p: blocked.p, ms: result.ms };
  if (blocked.value === false) return { detected: false, p: blocked.p, ms: result.ms };
  const kind = readChoice(result.answers.kind, { min, abstain: 'unknown' });
  return {
    detected: true,
    kind: kind.decided ? kind.value : 'unknown',
    p: blocked.p,
    ms: result.ms,
  };
}

/* --------------------------------------------------------------- relocate */

/**
 * Pick the element a stale ref most likely meant when several candidates match.
 * Returns null on any doubt, so the caller keeps its own first-match behaviour.
 */
export async function relocate(judge, { target, candidates, signal }) {
  const list = (candidates || []).slice(0, MAX_CANDIDATES);
  if (list.length < 2) return null;
  const criteria = {};
  list.forEach((item, index) => { criteria[`c${index}`] = optionText(item, index); });
  criteria.none = '以上都不是原来那个元素';
  const result = await judge.ask({
    state: {
      requested: {
        role: String(target?.role || ''),
        name: String(target?.name || '').slice(0, 80),
        selector: String(target?.selector || '').slice(0, 120),
        rect: target?.rect || null,
      },
      candidates: list.map(describe),
    },
    questions: { pick: choice('哪个候选元素最可能是原来那个目标？', criteria) },
    signal,
  });
  if (!result) return null;
  const picked = readChoice(result.answers.pick, { min: judge.minConfidence(), abstain: 'none' });
  if (!picked.decided) return null;
  const index = Number(picked.value.slice(1));
  const item = list[index];
  if (!item?.uid) return null;
  return { uid: item.uid, confidence: picked.confidence, ms: result.ms };
}

/* ------------------------------------------------------------ matchFields */

/**
 * Match values the model supplies to the fields on the page. The decision model
 * only chooses a field; it never writes the text.
 */
export async function matchFields(judge, { fields, values, signal }) {
  const list = (fields || []).slice(0, MAX_FIELDS);
  const wanted = (values || []).slice(0, MAX_VALUES);
  if (!list.length || !wanted.length) return null;
  const criteria = {};
  list.forEach((item, index) => { criteria[`f${index}`] = optionText(item, index); });
  criteria.none = '没有字段与这个值对应';
  const questions = {};
  wanted.forEach((value, index) => {
    questions[`v${index}`] = choice(`哪个字段用来填写「${String(value.key || '').slice(0, 40)}」？`, criteria);
  });
  const result = await judge.ask({
    state: {
      fields: list.map(describe),
      values: wanted.map((value) => ({
        key: String(value.key || ''),
        value: String(value.value ?? '').slice(0, 120),
      })),
    },
    questions,
    signal,
  });
  if (!result) return null;
  const min = judge.minConfidence();
  return {
    matches: wanted.map((value, index) => {
      const answer = readChoice(result.answers[`v${index}`], { min, abstain: 'none' });
      const fieldIndex = answer.decided ? Number(answer.value.slice(1)) : NaN;
      return {
        key: String(value.key || ''),
        fieldIndex: Number.isInteger(fieldIndex) && list[fieldIndex] ? fieldIndex : null,
        confidence: answer.confidence ?? null,
        reason: answer.decided ? 'matched' : answer.reason,
      };
    }),
    ms: result.ms,
  };
}

/* ----------------------------------------------------------------- verify */

/** Judge whether a batch of actions did what it was meant to do. */
export async function verify(judge, { steps, page, diff, content, goal, signal }) {
  const trimmedGoal = String(goal || '').trim().slice(0, 300);
  const questions = {
    stage: choice('这一批操作之后，页面处于什么状态？', {
      unchanged: '页面没有可见变化',
      loading: '页面还在加载或处理中',
      filled: '表单或输入已经填好，但还没有提交',
      submitted: '已经提交，页面给出了结果',
      error: '页面显示了错误或校验失败',
      blocked: '页面被弹层或验证挡住，无法继续',
      unknown: '看不出处于什么状态',
    }),
  };
  if (trimmedGoal) {
    questions.reached = noul('当前页面是否已经达成目标？', {
      true: '页面已经满足目标描述',
      false: '页面还没有满足目标描述',
    });
  }
  const result = await judge.ask({
    state: {
      goal: trimmedGoal || '(not stated)',
      page: { url: String(page?.url || ''), title: String(page?.title || '') },
      steps: (steps || []).slice(-12).map((step) => ({
        step: step.step,
        ok: step.ok,
        error: step.error ? String(step.error).slice(0, 120) : undefined,
      })),
      change: diff || null,
      content: content || null,
    },
    questions,
    signal,
  });
  if (!result) return null;
  const min = judge.minConfidence();
  const stage = readChoice(result.answers.stage, { min, abstain: 'unknown' });
  const reached = questions.reached ? readNoul(result.answers.reached, min) : null;
  return {
    stage: stage.decided ? stage.value : 'unknown',
    reached: reached ? (reached.decided ? reached.value : null) : null,
    ms: result.ms,
  };
}

/* ------------------------------------------------------------------ prune */

/**
 * Drop candidates that clearly have nothing to do with the goal. An element is
 * only hidden on a confident "not useful"; if that would empty the list, nothing
 * is pruned at all.
 */
export async function prune(judge, { goal, candidates, signal }) {
  const list = (candidates || []).slice(0, MAX_PRUNE);
  if (!list.length) return null;
  const questions = {};
  list.forEach((item, index) => {
    questions[`c${index}`] = noul(`这个元素是否有助于达成目标「${String(goal).slice(0, 60)}」？`);
  });
  const result = await judge.ask({
    state: { goal: String(goal).slice(0, 300), candidates: list.map(describe) },
    questions,
    signal,
  });
  if (!result) return null;
  const min = judge.minConfidence();
  const keep = list.filter((item, index) => {
    const answer = readNoul(result.answers[`c${index}`], min);
    return !(answer.decided && answer.value === false);
  });
  if (!keep.length) return null;
  return { keep, dropped: list.length - keep.length, ms: result.ms };
}

/* ------------------------------------------------------------------ stall */

/** Notice an agent repeating one tool without getting anywhere. */
export async function stall(judge, { recent, signal }) {
  const result = await judge.ask({
    state: {
      recent: (recent || []).slice(-8).map((entry) => ({
        tool: entry.tool, ok: entry.ok, ms: entry.ms,
      })),
    },
    questions: {
      looping: noul('这些操作是否在重复同一个无效动作而没有取得进展？', {
        true: '反复执行同类操作，且没有进展',
        false: '操作在推进，或这种重复是有意义的',
      }),
    },
    signal,
  });
  if (!result) return null;
  const answer = readNoul(result.answers.looping, judge.minConfidence());
  return { looping: answer.decided ? answer.value : null, p: answer.p, ms: result.ms };
}
