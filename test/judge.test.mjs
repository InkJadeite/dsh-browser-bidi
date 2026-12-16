// Unit tests for the System One client and the decisions built on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createJudge } from '../src/judge.mjs';
import {
  captcha, guard, guardedAction, matchFields, prune, readChoice, readNoul, relocate, stall, verify,
} from '../src/decisions.mjs';

async function startSystemOne(handler) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const answer = handler({ headers: req.headers, body: JSON.parse(body || '{}') });
      if (answer === null) { res.writeHead(503); res.end('overloaded'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

const baseConfig = {
  judgeType: 'systemone', judgeUrl: '', judgeModel: 'SemIf', judgeApiKeyEnv: '',
  judgeTimeoutMs: 300, judgeMinConfidence: 0.8,
};

function judgeFor(config, logger) {
  return createJudge({ getConfig: () => ({ ...baseConfig, ...config }), logger: logger || { warn() {} } });
}

/** A judge that answers from a fixed map, without any HTTP. */
function cannedJudge(answers, min = 0.8) {
  return {
    enabled: () => true,
    minConfidence: () => min,
    ask: async ({ questions }) => {
      const picked = {};
      for (const name of Object.keys(questions)) picked[name] = answers[name];
      return { answers: picked, ms: 1, model: 'canned' };
    },
  };
}

test('ask posts model, state and questions and returns the answers', async (t) => {
  let seen = null;
  const server = await startSystemOne(({ body }) => {
    seen = body;
    return { model: 'SemIf', answers: { blocked: { type: 'noul', noul: 0.9 } }, usage: {} };
  });
  t.after(() => server.close());
  const judge = judgeFor({ judgeUrl: server.url });
  const result = await judge.ask({
    state: { page: { url: 'https://example.test/' } },
    questions: { blocked: { type: 'noul', instructions: '是否被挡住？' } },
  });
  assert.equal(seen.model, 'SemIf');
  assert.equal(seen.state.page.url, 'https://example.test/');
  assert.equal(seen.questions.blocked.type, 'noul');
  assert.equal(result.answers.blocked.noul, 0.9);
  assert.equal(result.model, 'SemIf');
});

test('ask sends the bearer key named by judgeApiKeyEnv', async (t) => {
  let auth = '';
  const server = await startSystemOne(({ headers }) => {
    auth = headers.authorization || '';
    return { answers: {} };
  });
  t.after(() => server.close());
  process.env.DSH_BIDI_TEST_KEY = 'secret-value';
  t.after(() => { delete process.env.DSH_BIDI_TEST_KEY; });
  const judge = judgeFor({ judgeUrl: server.url, judgeApiKeyEnv: 'DSH_BIDI_TEST_KEY' });
  await judge.ask({ state: 'x', questions: { q: { type: 'noul', instructions: 'q' } } });
  assert.equal(auth, 'Bearer secret-value');
});

test('ask returns null on a failed request and on a malformed body', async (t) => {
  const failing = await startSystemOne(() => null);
  t.after(() => failing.close());
  const broken = await startSystemOne(() => ({ model: 'SemIf' }));
  t.after(() => broken.close());
  const warnings = [];
  const judge = judgeFor({ judgeUrl: failing.url }, { warn: (line) => warnings.push(line) });
  assert.equal(await judge.ask({ state: 'x', questions: { q: { type: 'noul', instructions: 'q' } } }), null);
  const malformed = judgeFor({ judgeUrl: broken.url });
  assert.equal(await malformed.ask({ state: 'x', questions: { q: { type: 'noul', instructions: 'q' } } }), null);
  assert.equal(warnings.length, 1);
});

test('a judge that is off never asks', async () => {
  const judge = judgeFor({ judgeType: 'none' });
  assert.equal(judge.enabled(), false);
  assert.equal(await judge.ask({ state: 'x', questions: { q: { type: 'noul', instructions: 'q' } } }), null);
  const noUrl = judgeFor({ judgeUrl: '' });
  assert.equal(noUrl.enabled(), false);
});

test('ask refuses more questions than one request may carry', async () => {
  const questions = {};
  for (let index = 0; index < 33; index += 1) questions[`q${index}`] = { type: 'noul', instructions: 'q' };
  const judge = judgeFor({ judgeUrl: 'http://127.0.0.1:1/' });
  assert.equal(await judge.ask({ state: 'x', questions }), null);
});

test('readNoul treats the band around 0.5 as undecided', () => {
  assert.deepEqual(readNoul({ noul: 0.91 }, 0.8), { decided: true, value: true, p: 0.91 });
  assert.deepEqual(readNoul({ noul: 0.07 }, 0.8), { decided: true, value: false, p: 0.07 });
  assert.equal(readNoul({ noul: 0.52 }, 0.8).decided, false);
  assert.equal(readNoul({}, 0.8).decided, false);
});

test('readChoice abstains on the abstain option, low confidence and a close call', () => {
  const strong = { choice: 'c1', confidence: 0.86, probabilities: { c0: 0.1, c1: 0.86, none: 0.04 } };
  assert.equal(readChoice(strong, { min: 0.8, abstain: 'none' }).value, 'c1');
  const abstain = { choice: 'none', confidence: 0.9, probabilities: { none: 0.9, c0: 0.1 } };
  assert.equal(readChoice(abstain, { min: 0.8, abstain: 'none' }).decided, false);
  const weak = { choice: 'c1', confidence: 0.6, probabilities: { c0: 0.4, c1: 0.6 } };
  assert.equal(readChoice(weak, { min: 0.8, abstain: 'none' }).decided, false);
  const close = { choice: 'c1', confidence: 0.51, probabilities: { c0: 0.49, c1: 0.51 } };
  assert.equal(readChoice(close, { min: 0.8, abstain: 'none' }).reason, 'low-confidence');
  const tied = { choice: 'c1', confidence: 0.82, probabilities: { c0: 0.8, c1: 0.82 } };
  assert.equal(readChoice(tied, { min: 0.8, abstain: 'none' }).reason, 'close-call');
});

test('guardedAction covers only the sensitive operations', () => {
  assert.ok(guardedAction('bidi_upload', { files: ['a.txt'] }));
  assert.ok(guardedAction('bidi_eval_script', { expression: 'fetch(x)' }));
  assert.ok(guardedAction('bidi_cookies', { action: 'set', name: 'sid' }));
  assert.equal(guardedAction('bidi_cookies', { action: 'list' }), null);
  assert.ok(guardedAction('bidi_dialog', { accept: true }));
  assert.equal(guardedAction('bidi_dialog', { accept: false }), null);
  assert.ok(guardedAction('bidi_download', { action: 'allow', path: 'out' }));
  assert.equal(guardedAction('bidi_download', { action: 'list' }), null);
  assert.ok(guardedAction('web_act', { actions: [{ op: 'eval', expression: 'x' }] }));
  assert.equal(guardedAction('web_act', { actions: [{ op: 'click' }] }), null);
  assert.equal(guardedAction('bidi_text', {}), null);
});

test('guard refuses on a confident no and asks about intent only when one is stated', async () => {
  const denied = await guard(cannedJudge({ in_scope: { noul: 0.03 } }), {
    tool: 'bidi_upload', args: { files: ['/etc/passwd'] }, page: { url: 'https://example.test/' },
  });
  assert.equal(denied.denied, true);
  assert.equal(denied.reason, 'out of scope');

  const offIntent = await guard(cannedJudge({ in_scope: { noul: 0.9 }, serves_intent: { noul: 0.02 } }), {
    tool: 'bidi_upload', args: { files: ['a.txt'], intent: '上传简历' }, page: { url: 'https://example.test/' },
  });
  assert.equal(offIntent.denied, true);
  assert.equal(offIntent.reason, 'does not serve the stated intent');

  const allowed = await guard(cannedJudge({ in_scope: { noul: 0.9 }, serves_intent: { noul: 0.9 } }), {
    tool: 'bidi_upload', args: { files: ['a.txt'], intent: '上传简历' }, page: { url: 'https://example.test/' },
  });
  assert.equal(allowed.denied, false);
});

test('relocate picks a candidate and gives up on doubt', async () => {
  const candidates = [
    { uid: 'e1', role: 'button', name: '删除', selector: 'tr:nth-of-type(1) > button' },
    { uid: 'e2', role: 'button', name: '删除', selector: 'tr:nth-of-type(2) > button' },
  ];
  const picked = await relocate(cannedJudge({
    pick: { choice: 'c1', confidence: 0.9, probabilities: { c0: 0.08, c1: 0.9, none: 0.02 } },
  }), { target: { role: 'button', name: '删除' }, candidates });
  assert.equal(picked.uid, 'e2');

  const doubt = await relocate(cannedJudge({
    pick: { choice: 'none', confidence: 0.7, probabilities: { c0: 0.2, c1: 0.1, none: 0.7 } },
  }), { target: { role: 'button', name: '删除' }, candidates });
  assert.equal(doubt, null);

  assert.equal(await relocate(cannedJudge({}), { target: {}, candidates: [candidates[0]] }), null);
});

test('matchFields matches values to fields and reports the ones it could not place', async () => {
  const fields = [
    { uid: 'e1', role: 'textbox', name: '姓名', selector: '#name' },
    { uid: 'e2', role: 'textbox', name: '手机号', selector: '#phone' },
  ];
  const verdict = await matchFields(cannedJudge({
    v0: { choice: 'f0', confidence: 0.93, probabilities: { f0: 0.93, f1: 0.05, none: 0.02 } },
    v1: { choice: 'none', confidence: 0.6, probabilities: { f0: 0.2, f1: 0.2, none: 0.6 } },
  }), { fields, values: [{ key: '收货人', value: '张三' }, { key: '备注', value: '放门口' }] });
  assert.equal(verdict.matches[0].fieldIndex, 0);
  assert.equal(verdict.matches[0].reason, 'matched');
  assert.equal(verdict.matches[1].fieldIndex, null);
  assert.equal(verdict.matches[1].reason, 'abstain');
});

test('prune drops only confidently useless candidates and never empties the list', async () => {
  const candidates = [
    { uid: 'e1', role: 'link', name: '结算' },
    { uid: 'e2', role: 'link', name: '广告' },
  ];
  const pruned = await prune(cannedJudge({ c0: { noul: 0.95 }, c1: { noul: 0.04 } }), {
    goal: '去结算', candidates,
  });
  assert.deepEqual(pruned.keep.map((item) => item.uid), ['e1']);
  assert.equal(pruned.dropped, 1);

  const allUseless = await prune(cannedJudge({ c0: { noul: 0.02 }, c1: { noul: 0.03 } }), {
    goal: '去结算', candidates,
  });
  assert.equal(allUseless, null);
});

test('verify reports the stage and the goal only when one is stated', async () => {
  const verdict = await verify(cannedJudge({
    stage: { choice: 'submitted', confidence: 0.88, probabilities: { submitted: 0.88, unknown: 0.12 } },
    reached: { noul: 0.91 },
  }), { steps: [{ step: '1:click', ok: true }], page: { url: 'https://example.test/' }, goal: '提交订单' });
  assert.equal(verdict.stage, 'submitted');
  assert.equal(verdict.reached, true);

  const noGoal = await verify(cannedJudge({
    stage: { choice: 'unknown', confidence: 0.5, probabilities: { unknown: 0.5, loading: 0.5 } },
  }), { steps: [], page: {} });
  assert.equal(noGoal.stage, 'unknown');
  assert.equal(noGoal.reached, null);
});

test('captcha separates a blocking wall from a widget that is only present', async () => {
  const state = { readyState: 'complete', dialogs: [{ name: '请完成安全验证' }], overlays: [], loading: [] };
  const blocked = await captcha(cannedJudge({
    blocked: { noul: 0.94 },
    kind: { choice: 'slider', confidence: 0.9, probabilities: { slider: 0.9, none: 0.1 } },
  }), { page: { url: 'https://example.test/' }, state, action: 'bidi_click' });
  assert.equal(blocked.detected, true);
  assert.equal(blocked.kind, 'slider');

  const present = await captcha(cannedJudge({
    blocked: { noul: 0.06 },
    kind: { choice: 'none', confidence: 0.9, probabilities: { none: 0.9, slider: 0.1 } },
  }), { page: { url: 'https://example.test/' }, state, action: 'bidi_click' });
  assert.equal(present.detected, false);
  assert.equal(present.undecided, undefined);

  const unsure = await captcha(cannedJudge({ blocked: { noul: 0.52 }, kind: { choice: 'none' } }), {
    page: {}, state, action: 'bidi_click',
  });
  assert.equal(unsure.detected, false);
  assert.equal(unsure.undecided, true);
});

test('stall only reports a loop the model is sure about', async () => {
  const looping = await stall(cannedJudge({ looping: { noul: 0.9 } }), {
    recent: [{ tool: 'bidi_click', ok: false, ms: 900 }, { tool: 'bidi_click', ok: false, ms: 900 }],
  });
  assert.equal(looping.looping, true);
  const unsure = await stall(cannedJudge({ looping: { noul: 0.5 } }), { recent: [] });
  assert.equal(unsure.looping, null);
});
