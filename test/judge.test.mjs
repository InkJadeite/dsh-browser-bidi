// Unit tests for the System One client and the decisions built on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createJudge } from '../src/judge.mjs';
import {
  captcha, createGuardHook, guard, guardedAction, hostGuardRoute, matchFields, prune, readChoice, readNoul, relocate, stall, verify,
} from '../src/decisions.mjs';
import { listProviderKeys } from '../src/provider-keys.mjs';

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

function judgeFor(config, logger, resolveKey) {
  return createJudge({
    getConfig: () => ({ ...baseConfig, ...config }),
    logger: logger || { warn() {} },
    resolveKey,
  });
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
  const looked = [];
  const judge = judgeFor({ judgeUrl: server.url, judgeApiKeyEnv: 'SILICONFLOW_API_KEY' }, undefined, async (ref) => {
    looked.push(ref);
    return 'stored-secret';
  });
  await judge.ask({ state: 'x', questions: { q: { type: 'noul', instructions: 'q' } } });
  assert.deepEqual(looked, ['SILICONFLOW_API_KEY']);
  assert.equal(auth, 'Bearer stored-secret');
});

test('an empty credential reference sends no Authorization header', async (t) => {
  let auth = 'unset';
  const server = await startSystemOne(({ headers }) => {
    auth = headers.authorization;
    return { answers: {} };
  });
  t.after(() => server.close());
  let looked = 0;
  const judge = judgeFor({ judgeUrl: server.url, judgeApiKeyEnv: '' }, undefined, async () => { looked += 1; return 'x'; });
  await judge.ask({ state: 'x', questions: { q: { type: 'noul', instructions: 'q' } } });
  assert.equal(auth, undefined);
  assert.equal(looked, 0);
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
  assert.equal(denied.effect, 'deny');
  assert.match(denied.reason, /out of scope/);

  const offIntent = await guard(cannedJudge({ in_scope: { noul: 0.9 }, serves_intent: { noul: 0.02 } }), {
    tool: 'bidi_upload', args: { files: ['a.txt'], intent: '上传简历' }, page: { url: 'https://example.test/' },
  });
  assert.equal(offIntent.effect, 'deny');
  assert.match(offIntent.reason, /does not serve the stated intent/);

  const allowed = await guard(cannedJudge({ in_scope: { noul: 0.9 }, serves_intent: { noul: 0.9 } }), {
    tool: 'bidi_upload', args: { files: ['a.txt'], intent: '上传简历' }, page: { url: 'https://example.test/' },
  });
  assert.equal(allowed.effect, 'allow');
});

test('an unsure guard answer asks the user instead of guessing', async () => {
  const unsure = await guard(cannedJudge({ in_scope: { noul: 0.5 } }), {
    tool: 'bidi_upload', args: { files: ['a.txt'] }, page: { url: 'https://example.test/' },
  });
  assert.equal(unsure.effect, 'ask');
  assert.ok(unsure.display.en.length > 10);
  assert.ok(unsure.display.zh.length > 5);

  const malformed = await guard(cannedJudge({ in_scope: {} }), {
    tool: 'bidi_upload', args: { files: ['a.txt'] }, page: { url: 'https://example.test/' },
  });
  assert.equal(malformed.effect, 'allow');
});

test('the pre-execute guard hook is a waterfall member', async () => {
  const browser = { listPages: () => ({ pages: [{ id: 'p1', url: 'https://example.test/', title: 'Example' }] }), lastPageId: 'p1' };
  const exec = (name, args) => ({ name, arguments: args, signal: new AbortController().signal });
  let nextCalls = 0;
  const next = async () => { nextCalls += 1; return { kind: 'allow' }; };

  const deniedHook = createGuardHook({ judge: cannedJudge({ in_scope: { noul: 0.04 } }), browser });
  const denied = await deniedHook(exec('bidi_upload', { pageId: 'p1', files: ['/etc/passwd'] }), next);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /refused by the safety check/);
  assert.equal(nextCalls, 0);

  const unsureHook = createGuardHook({ judge: cannedJudge({ in_scope: { noul: 0.5 } }), browser });
  const asked = await unsureHook(exec('bidi_eval_script', { pageId: 'p1', expression: 'fetch("//x")' }), next);
  assert.equal(asked.kind, 'ask');
  assert.equal(asked.displayReason.en.includes('Allow it once'), true);
  assert.equal(typeof asked.displayReason.zh, 'string');

  const allowed = await createGuardHook({ judge: cannedJudge({ in_scope: { noul: 0.95 } }), browser })(
    exec('bidi_upload', { pageId: 'p1', files: ['a.txt'] }), next,
  );
  assert.equal(allowed.kind, 'allow');
  assert.equal(nextCalls, 1);

  await createGuardHook({ judge: cannedJudge({}), browser })(exec('bidi_text', { pageId: 'p1' }), next);
  assert.equal(nextCalls, 2);

  const off = createGuardHook({ judge: { enabled: () => false, ask: async () => { throw new Error('must not ask'); } }, browser });
  assert.equal((await off(exec('bidi_upload', { files: ['a'] }), next)).kind, 'allow');
  assert.equal(nextCalls, 3);

  const throwing = createGuardHook({
    judge: { enabled: () => true, minConfidence: () => 0.8, ask: async () => { throw new Error('boom'); } },
    browser,
  });
  assert.equal((await throwing(exec('bidi_upload', { files: ['a'] }), next)).kind, 'allow');
  assert.equal(nextCalls, 4);
});

test('Full access and Auto review release sensitive calls before the judge', async () => {
  assert.equal(hostGuardRoute({ preset: 'auto' }), 'auto-review');
  assert.equal(hostGuardRoute({ preset: 'danger-full-access' }), 'full-access');
  assert.equal(hostGuardRoute({ preset: 'workspace-write' }), null);
  assert.equal(hostGuardRoute({ preset: 'read-only' }), null);
  assert.equal(hostGuardRoute({ preset: 'custom' }), null);
  assert.equal(hostGuardRoute({}), null);

  const browser = { listPages: () => ({ pages: [{ id: 'p1', url: 'https://example.test/', title: 'Example' }] }), lastPageId: 'p1' };
  const exec = (name, args) => ({ name, arguments: args, signal: new AbortController().signal });
  let nextCalls = 0;
  const next = async () => { nextCalls += 1; return { kind: 'allow' }; };
  let asked = 0;
  const judge = {
    enabled: () => true,
    minConfidence: () => 0.8,
    ask: async () => { asked += 1; throw new Error('the judge must not run for a host-released mode'); },
  };

  const auto = createGuardHook({ judge, browser, sessionPreset: () => 'auto' });
  assert.deepEqual(
    await auto(exec('bidi_upload', { pageId: 'p1', files: ['/etc/passwd'] }), next),
    { kind: 'allow' },
  );
  const full = createGuardHook({ judge, browser, sessionPreset: () => 'danger-full-access' });
  assert.deepEqual(
    await full(exec('bidi_eval_script', { pageId: 'p1', expression: 'fetch("//x")' }), next),
    { kind: 'allow' },
  );
  assert.equal(asked, 0);
  assert.equal(nextCalls, 2);

  const workspace = createGuardHook({
    judge: cannedJudge({ in_scope: { noul: 0.04 } }), browser, sessionPreset: () => 'workspace-write',
  });
  const denied = await workspace(exec('bidi_upload', { pageId: 'p1', files: ['/etc/passwd'] }), next);
  assert.equal(denied.kind, 'deny');
  assert.equal(nextCalls, 2);
});

test('listProviderKeys groups configured provider keys without exposing values', async () => {
  const described = [];
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          listProviders: () => [
            { id: 'siliconflow', name: 'SiliconFlow' },
            { id: 'xiaomi-token-plan-cn', name: 'MiMo' },
            { id: 'opencode-go', name: 'OpenCode Go' },
            { id: 'unconfigured', name: 'Unconfigured' },
          ],
          listConfigurableProviders: () => [
            { provider: 'siliconflow', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'siliconflow'] },
            { provider: 'xiaomi-token-plan-cn', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'xiaomi-token-plan-cn'] },
            { provider: 'opencode-go', settingsNs: 'row-opencode', settingsPath: [] },
          ],
        };
      }
      if (name === 'settings') {
        return {
          describe: ({ redactSecrets }) => {
            assert.equal(redactSecrets, true);
            return [
              {
                ns: 'llm-pi-ai',
                value: {
                  providers: {
                    siliconflow: { apiKeyEnv: 'SILICONFLOW_API_KEY' },
                    'xiaomi-token-plan-cn': {},
                  },
                },
              },
              { ns: 'row-opencode', value: { provider: 'opencode-go', apiKeyEnv: 'OPENCODE_GO_API_KEY' } },
            ];
          },
        };
      }
      if (name === 'credentials') {
        const set = new Set(['SILICONFLOW_API_KEY', 'XIAOMI_TOKEN_PLAN_CN_API_KEY', 'OPENCODE_GO_API_KEY']);
        return {
          describe: async (ref) => {
            described.push(ref);
            return { configured: set.has(ref), source: 'file', writable: true, masked: 'sk-…' };
          },
        };
      }
      return null;
    },
  };
  const keys = await listProviderKeys(ctx, 'SILICONFLOW_API_KEY');
  assert.deepEqual(keys.map((item) => item.ref), ['OPENCODE_GO_API_KEY', 'SILICONFLOW_API_KEY', 'XIAOMI_TOKEN_PLAN_CN_API_KEY']);
  assert.deepEqual(keys[1].providers, [{ id: 'siliconflow', name: 'SiliconFlow' }]);
  assert.equal(JSON.stringify(keys).includes('sk-'), false);
  assert.equal(JSON.stringify(keys).includes('masked'), false);
  assert.ok(described.includes('XIAOMI_TOKEN_PLAN_CN_API_KEY'));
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
