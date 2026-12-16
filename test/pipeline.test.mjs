// Unit tests for the middleware: page default, leases, the deny-only guard and
// change notices on both outcomes. Tools are called as `run(ctx, args)`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LeaseStore } from '../src/leases.mjs';
import { Pipeline, ownerOf } from '../src/pipeline.mjs';

const baseConfig = { leaseMode: 'warn', leaseTtlMs: 60000, toolsProfile: 'core', traceFile: '' };

/** A judge that is off: no flow may change anything. */
const offJudge = { enabled: () => false, minConfidence: () => 0.8, ask: async () => null };

/** A judge that answers whatever the test tells it to. */
function stubJudge(answers) {
  const asked = [];
  return {
    asked,
    enabled: () => true,
    minConfidence: () => 0.8,
    ask: async ({ questions }) => {
      asked.push(Object.keys(questions));
      return { answers, ms: 1, model: 'stub' };
    },
  };
}

function makePipeline(config, { browser, leases, judge } = {}) {
  const leaseStore = leases || new LeaseStore({ getConfig: () => config });
  return new Pipeline({
    getConfig: () => config,
    judge: judge || offJudge,
    browser: browser || { listPages: () => ({ pages: [] }) },
    leases: leaseStore,
    logger: { warn() {}, debug() {} },
  });
}

const execFor = (id) => ({ agent: { session: { id } }, signal: new AbortController().signal });

test('a call runs and returns the tool result', async () => {
  const pipeline = makePipeline(baseConfig);
  let calls = 0;
  const def = { name: 'bidi_text', leased: false, run: async () => ({ text: `call-${++calls}` }) };
  const result = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(calls, 1);
  assert.equal(result.text, 'call-1');
  assert.equal(ownerOf(execFor('a')), 'a');
});

test('lease enforce blocks another owner', async () => {
  const config = { ...baseConfig, leaseMode: 'enforce' };
  const leases = new LeaseStore({ getConfig: () => config });
  leases.claim('p5', 'owner-a', 'agent a');
  const pipeline = makePipeline(config, { leases });
  const def = { name: 'bidi_click', leased: true, run: async () => ({ clicked: true }) };
  await assert.rejects(
    () => pipeline.run(def, { pageId: 'p5', uid: 'e1' }, execFor('owner-b')),
    /leased by/,
  );
  const ok = await pipeline.run(def, { pageId: 'p5', uid: 'e1' }, execFor('owner-a'));
  assert.equal(ok.clicked, true);
});

test('lease warn reports contention without blocking', async () => {
  const config = { ...baseConfig, leaseMode: 'warn' };
  const leases = new LeaseStore({ getConfig: () => config });
  leases.claim('p6', 'owner-a');
  const pipeline = makePipeline(config, { leases });
  const def = { name: 'bidi_text', leased: true, run: async () => ({ text: 'ok' }) };
  const result = await pipeline.run(def, { pageId: 'p6' }, execFor('owner-b'));
  assert.equal(result.text, 'ok');
  assert.match(result.warnings[0], /leased by/);
});

test('a URL or title change during the call is reported as pageChanged', async () => {
  let page = { id: 'p7', url: 'https://example.test/a', title: 'A' };
  const browser = { listPages: () => ({ pages: [page], count: 1 }) };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = {
    name: 'bidi_click', leased: false,
    run: async () => {
      page = { id: 'p7', url: 'https://example.test/b', title: 'B' };
      return { clicked: true };
    },
  };
  const result = await pipeline.run(def, { pageId: 'p7', uid: 'e1' }, execFor('a'));
  assert.equal(result.clicked, true);
  assert.deepEqual(result.pageChanged, {
    from: { url: 'https://example.test/a', title: 'A' },
    to: { url: 'https://example.test/b', title: 'B' },
  });
});

test('an unchanged page adds no pageChanged notice', async () => {
  const page = { id: 'p8', url: 'https://example.test/a', title: 'A' };
  const browser = { listPages: () => ({ pages: [page], count: 1 }) };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = { name: 'bidi_click', leased: false, run: async () => ({ clicked: true }) };
  const result = await pipeline.run(def, { pageId: 'p8', uid: 'e1' }, execFor('a'));
  assert.equal(result.pageChanged, undefined);
});

test('a click that already reports navigation does not duplicate pageChanged', async () => {
  let page = { id: 'p9', url: 'https://example.test/a', title: 'A' };
  const browser = { listPages: () => ({ pages: [page], count: 1 }) };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = {
    name: 'bidi_click', leased: false,
    run: async () => {
      page = { id: 'p9', url: 'https://example.test/b', title: 'B' };
      return {
        clicked: true,
        navigation: { navigated: true, url: 'https://example.test/b', title: 'B' },
      };
    },
  };
  const result = await pipeline.run(def, { pageId: 'p9', uid: 'e1' }, execFor('a'));
  assert.equal(result.navigation.navigated, true);
  assert.equal(result.pageChanged, undefined);
});

test('non-navigation activity is attached as a compact change notice', async () => {
  const browser = {
    listPages: () => ({ pages: [{ id: 'p1', url: 'https://example.test/', title: 'Example' }] }),
    activity: () => ({
      events: [
        { kind: 'dialog', pageId: 'p1', type: 'alert', text: 'saved', at: Number.MAX_SAFE_INTEGER },
        { kind: 'downloadStarted', pageId: 'p1', text: 'resume.pdf', url: '/resume.pdf', at: Number.MAX_SAFE_INTEGER },
      ],
    }),
  };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = { name: 'bidi_state', leased: false, run: async () => ({ pageId: 'p1' }) };
  const result = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(result.changes?.length, 2);
  assert.equal(result.changes[0].kind, 'dialog');
  assert.equal(result.changes[1].kind, 'download');
});

test('a missing pageId falls back to the last touched page', async () => {
  const browser = {
    lastPageId: 'p2',
    listPages: () => ({ pages: [{ id: 'p1' }, { id: 'p2' }] }),
  };
  const pipeline = makePipeline(baseConfig, { browser });
  let seen = null;
  const def = {
    name: 'bidi_text',
    leased: false,
    parameters: { type: 'object', properties: { pageId: { type: 'string' } } },
    run: async (ctx, args) => { seen = args.pageId; return { pageId: args.pageId }; },
  };
  await pipeline.run(def, {}, execFor('a'));
  assert.equal(seen, 'p2');
});

test('a missing pageId fails clearly when pages are ambiguous', async () => {
  const browser = {
    lastPageId: null,
    listPages: () => ({ pages: [{ id: 'p1' }, { id: 'p2' }] }),
  };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = {
    name: 'bidi_text',
    leased: false,
    parameters: { type: 'object', properties: { pageId: { type: 'string' } } },
    run: async () => ({ ok: true }),
  };
  await assert.rejects(() => pipeline.run(def, {}, execFor('a')), /no page is open yet/);
});

test('a plain wait delay does not require a page', async () => {
  const browser = { listPages: () => ({ pages: [] }) };
  const pipeline = makePipeline(baseConfig, { browser });
  let seen = null;
  const def = {
    name: 'bidi_wait',
    leased: false,
    parameters: { type: 'object', properties: { pageId: { type: 'string' }, ms: { type: 'number' } } },
    run: async (ctx, args) => { seen = args.ms; return { delayed: true }; },
  };
  await pipeline.run(def, { ms: 10 }, execFor('a'));
  assert.equal(seen, 10);
});

test('an action returns a flat dialog delta for the model', async () => {
  let call = 0;
  const browser = {
    listPages: () => ({ pages: [{ id: 'p1', url: 'https://example.test/', title: 'Example' }] }),
    lastPageId: 'p1',
    pageSignature: async () => (++call === 1
      ? { url: 'https://example.test/', title: 'Example', dialogs: [] }
      : { url: 'https://example.test/', title: 'Example', dialogs: ['预览版说明'] }),
  };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = {
    name: 'bidi_click',
    leased: false,
    parameters: { type: 'object', properties: { pageId: { type: 'string' } } },
    run: async () => ({ clicked: true }),
  };
  const result = await pipeline.run(def, {}, execFor('a'));
  assert.deepEqual(result.pageDiff.dialogs, { added: ['预览版说明'], removed: [] });
});

test('a failed call still reports what the page did', async () => {
  let page = { id: 'p1', url: 'https://example.test/a', title: 'A' };
  const browser = {
    listPages: () => ({ pages: [page], count: 1 }),
    lastPageId: 'p1',
    pageSignature: async () => ({ url: page.url, title: page.title, dialogs: [] }),
  };
  const pipeline = makePipeline(baseConfig, { browser });
  const def = {
    name: 'bidi_click',
    leased: false,
    run: async () => {
      page = { id: 'p1', url: 'https://example.test/b', title: 'B' };
      throw new Error('click timed out');
    },
  };
  await assert.rejects(
    () => pipeline.run(def, { pageId: 'p1' }, execFor('a')),
    /click timed out[\s\S]*page moved to https:\/\/example\.test\/b/,
  );
});

test('the guard refuses a sensitive call the decision model rejects', async () => {
  const judge = stubJudge({ in_scope: { type: 'noul', noul: 0.04 } });
  const pipeline = makePipeline(baseConfig, { judge });
  const def = { name: 'bidi_upload', leased: false, run: async () => ({ uploaded: 1 }) };
  await assert.rejects(
    () => pipeline.run(def, { pageId: 'p1', files: ['/etc/passwd'] }, execFor('a')),
    /refused by the safety check/,
  );
  assert.deepEqual(judge.asked[0], ['in_scope']);
  assert.equal(pipeline.stats().denied, 1);
});

test('an undecided guard answer lets the call through', async () => {
  const judge = stubJudge({ in_scope: { type: 'noul', noul: 0.5 } });
  const pipeline = makePipeline(baseConfig, { judge });
  const def = { name: 'bidi_upload', leased: false, run: async () => ({ uploaded: 1 }) };
  const result = await pipeline.run(def, { pageId: 'p1', files: ['notes.txt'] }, execFor('a'));
  assert.equal(result.uploaded, 1);
});

test('an ordinary read never reaches the guard', async () => {
  const judge = stubJudge({ in_scope: { type: 'noul', noul: 0.01 } });
  const pipeline = makePipeline(baseConfig, { judge });
  const def = { name: 'bidi_text', leased: false, run: async () => ({ text: 'ok' }) };
  const result = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(result.text, 'ok');
  assert.equal(judge.asked.length, 0);
});

test('a modal on screen gets a verification verdict, a clean page does not', async () => {
  const judge = stubJudge({
    blocked: { type: 'noul', noul: 0.93 },
    kind: { type: 'choice', choice: 'slider', confidence: 0.9, probabilities: { slider: 0.9, none: 0.1 } },
  });
  const browser = {
    listPages: () => ({ pages: [{ id: 'p1', url: 'https://example.test/', title: 'Example' }] }),
    lastPageId: 'p1',
    pageSignature: async () => ({ url: 'https://example.test/', title: 'Example', dialogs: ['请完成验证'] }),
    state: async () => ({ readyState: 'complete', dialogs: [{ name: '请完成验证' }], overlays: [], loading: [] }),
  };
  const pipeline = makePipeline(baseConfig, { browser, judge });
  const def = { name: 'bidi_click', leased: false, run: async () => ({ clicked: true }) };
  const result = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(result.captcha.detected, true);
  assert.equal(result.captcha.kind, 'slider');

  const quiet = { ...browser, pageSignature: async () => ({ url: 'https://example.test/', title: 'Example', dialogs: [] }) };
  const clean = makePipeline(baseConfig, { browser: quiet, judge });
  const plain = await clean.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(plain.captcha, undefined);
});
