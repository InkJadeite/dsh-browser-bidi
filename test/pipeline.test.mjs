// Unit tests for the middleware: judge decisions, cache skip, rewrite,
// fail-open, lease enforcement. Tools are called as `run(ctx, args)`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { LeaseStore } from '../src/leases.mjs';
import { createJudge } from '../src/judge.mjs';
import { Pipeline, ownerOf } from '../src/pipeline.mjs';

const baseConfig = {
  leaseMode: 'warn', leaseTtlMs: 60000, toolsProfile: 'core',
  judgeType: 'none', judgeUrl: '', judgeTimeoutMs: 300, traceFile: '',
};

function makePipeline(config, { browser, leases } = {}) {
  const leaseStore = leases || new LeaseStore({ getConfig: () => config });
  const judge = createJudge({ getConfig: () => config, logger: { warn() {}, debug() {} } });
  return new Pipeline({
    getConfig: () => config,
    judge,
    browser: browser || { listPages: () => ({ pages: [] }) },
    leases: leaseStore,
    logger: { warn() {}, debug() {} },
  });
}

async function startJudge(handler) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const answer = handler(JSON.parse(body || '{}'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

const execFor = (id) => ({ agent: { session: { id } }, signal: new AbortController().signal });

test('judge=none executes normally', async () => {
  const pipeline = makePipeline(baseConfig);
  let calls = 0;
  const def = { name: 'bidi_text', leased: false, cacheable: true, run: async () => ({ text: `call-${++calls}` }) };
  const result = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(calls, 1);
  assert.equal(result.text, 'call-1');
  assert.equal(ownerOf(execFor('a')), 'a');
});

test('judge skip serves the cached read result', async (t) => {
  const judge = await startJudge(() => ({ decision: 'skip' }));
  t.after(() => judge.close());
  const config = { ...baseConfig, judgeType: 'http', judgeUrl: judge.url };
  const pipeline = makePipeline(config);
  let calls = 0;
  const def = { name: 'bidi_text', leased: false, cacheable: true, run: async () => ({ text: `call-${++calls}` }) };
  const first = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  const second = await pipeline.run(def, { pageId: 'p1' }, execFor('a'));
  assert.equal(calls, 1);
  assert.deepEqual(second, first);
  assert.equal(pipeline.stats().skipped, 1);
});

test('judge skip without a fresh cache still executes', async (t) => {
  const judge = await startJudge(() => ({ decision: 'skip' }));
  t.after(() => judge.close());
  const config = { ...baseConfig, judgeType: 'http', judgeUrl: judge.url };
  const pipeline = makePipeline(config);
  let calls = 0;
  const def = { name: 'bidi_snapshot', leased: false, cacheable: false, run: async () => ({ lines: [`call-${++calls}`] }) };
  const result = await pipeline.run(def, { pageId: 'p2' }, execFor('a'));
  assert.equal(calls, 1);
  assert.deepEqual(result.lines, ['call-1']);
});

test('judge rewrite merges args for whitelisted tools', async (t) => {
  const judge = await startJudge(() => ({ decision: 'rewrite', args: { uid: 'e2' } }));
  t.after(() => judge.close());
  const config = { ...baseConfig, judgeType: 'http', judgeUrl: judge.url };
  const pipeline = makePipeline(config);
  let seen = null;
  const def = { name: 'bidi_click', leased: false, run: async (ctx, args) => { seen = args; return { clicked: true }; } };
  await pipeline.run(def, { pageId: 'p3', uid: 'e1' }, execFor('a'));
  assert.equal(seen.uid, 'e2');
  assert.equal(pipeline.stats().rewritten, 1);
});

test('judge failures fail open to execute', async (t) => {
  const judge = await startJudge(() => ({ decision: 'rewrite', args: null }));
  t.after(() => judge.close());
  const config = { ...baseConfig, judgeType: 'http', judgeUrl: judge.url };
  const pipeline = makePipeline(config);
  let calls = 0;
  const def = { name: 'bidi_click', leased: false, run: async () => ({ clicked: true, call: ++calls }) };
  const result = await pipeline.run(def, { pageId: 'p4', uid: 'e1' }, execFor('a'));
  assert.equal(calls, 1);
  assert.equal(result.clicked, true);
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
