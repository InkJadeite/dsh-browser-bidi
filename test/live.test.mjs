import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveController, normalizeUrl } from '../src/live.mjs';

function makeBrowser(overrides = {}) {
  const calls = [];
  const pages = overrides.pages || [
    { id: 'p1', url: 'https://one.example/', title: 'One' },
    { id: 'p2', url: 'https://two.example/', title: 'Two' },
  ];
  const browser = {
    lastPageId: 'p1',
    connected: true,
    status: () => ({ connected: true, headless: false, autoLaunch: true, debugPort: 9223 }),
    isRunning: async () => true,
    listPages: () => ({ pages, count: pages.length }),
    evaluateOn: async () => '{"width":800,"height":600,"dpr":1}',
    pageSignature: async () => ({ url: 'https://one.example/', title: 'One', dialogs: [] }),
    ensure: async () => {},
    captureFrame: async (args) => {
      calls.push(['captureFrame', args]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { data: 'aGk=', format: 'jpeg', bytes: 2, capturedAt: Date.now() };
    },
    click: async (args) => {
      calls.push(['click', args]);
      return { clicked: true, ...args };
    },
    wheel: async (args) => {
      calls.push(['wheel', args]);
      return { wheeled: true, ...args };
    },
    press: async (args) => {
      calls.push(['press', args]);
      return { pressed: true, ...args };
    },
    typeText: async (args) => {
      calls.push(['typeText', args]);
      return { typed: args.text.length, pageId: args.pageId };
    },
    navigate: async (pageId, args) => {
      calls.push(['navigate', pageId, args]);
      return { pageId, url: args.url || 'back', title: 'Moved' };
    },
    reload: async (pageId) => {
      calls.push(['reload', pageId]);
      return { pageId, reloaded: true };
    },
    newPage: async (args) => {
      calls.push(['newPage', args]);
      return { pageId: 'new', url: args.url };
    },
    closePage: async (pageId) => {
      calls.push(['closePage', pageId]);
      return { closed: pageId };
    },
    launchMode: async (args) => {
      calls.push(['launchMode', args]);
      return { ok: true, headless: args.headless };
    },
    ...overrides,
  };
  return { browser, calls };
}

test('normalizeUrl accepts http(s), adds a scheme and rejects scripts', () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com/');
  assert.equal(normalizeUrl('http://127.0.0.1:8080/a'), 'http://127.0.0.1:8080/a');
  assert.throws(() => normalizeUrl('javascript:alert(1)'), /only http\(s\)/);
  assert.throws(() => normalizeUrl('file:///C:/secret.txt'), /only http\(s\)/);
  assert.throws(() => normalizeUrl('   '), /empty/);
});

test('state follows the page the model touched last', async () => {
  const { browser } = makeBrowser();
  browser.lastPageId = 'p2';
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  const state = await live.state();
  assert.equal(state.activePageId, 'p2');
  assert.equal(state.pages.length, 2);
  assert.deepEqual(state.viewport, { width: 800, height: 600, dpr: 1 });
});

test('a frame request coalesces concurrent polls and caches the last image', async () => {
  const { browser, calls } = makeBrowser();
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  const [first, second] = await Promise.all([live.frame(), live.frame()]);
  assert.equal(first, second);
  assert.equal(calls.filter(([name]) => name === 'captureFrame').length, 1);
  await live.frame();
  assert.equal(calls.filter(([name]) => name === 'captureFrame').length, 1);
});

test('takeover click keeps coordinates and does not wait for navigation', async () => {
  const { browser, calls } = makeBrowser();
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  await live.action({ action: 'click', pageId: 'p1', x: 120, y: 80, button: 'right', clickCount: 2 });
  const call = calls.find(([name]) => name === 'click');
  assert.ok(call);
  const args = call[1];
  assert.equal(args.pageId, 'p1');
  assert.equal(args.x, 120);
  assert.equal(args.y, 80);
  assert.equal(args.button, 'right');
  assert.equal(args.clickCount, 2);
  assert.equal(args.waitForNavigation, false);
});

test('navigate opens the first page instead of refusing an empty browser', async () => {
  const { browser, calls } = makeBrowser({ pages: [] });
  browser.lastPageId = null;
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  await live.action({ action: 'navigate', url: 'example.com' });
  const call = calls.find(([name]) => name === 'newPage');
  assert.ok(call);
  assert.equal(call[1].url, 'https://example.com/');
});

test('an unknown action is rejected instead of silently succeeding', async () => {
  const { browser } = makeBrowser();
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  await assert.rejects(() => live.action({ action: 'explode', pageId: 'p1' }), /unknown live action/);
});

test('a browser start page is refused before capture is attempted', async () => {
  const { browser, calls } = makeBrowser({
    pages: [{ id: 'p1', url: 'about:home', title: '' }],
  });
  browser.lastPageId = 'p1';
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  await assert.rejects(() => live.frame({ pageId: 'p1' }), /start page cannot be captured/);
  assert.equal(calls.filter(([name]) => name === 'captureFrame').length, 0);
});

test('element pick returns a flat element descriptor', async () => {
  const element = {
    tag: 'button', role: 'button', name: '登录', text: '登录',
    selector: 'main > button', url: 'https://one.example/', title: 'One',
  };
  const { browser } = makeBrowser({
    evaluateOn: async (pageId, expression) => (String(expression).includes('elementFromPoint')
      ? JSON.stringify(element)
      : '{"width":800,"height":600,"dpr":1}'),
  });
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  const result = await live.action({ action: 'element', pageId: 'p1', x: 10, y: 20 });
  assert.deepEqual(result.result.element, element);
});

test('an action reports a flat dialog delta', async () => {
  let call = 0;
  const { browser } = makeBrowser({
    pageSignature: async () => (++call === 1
      ? { url: 'https://one.example/', title: 'One', dialogs: [] }
      : { url: 'https://one.example/', title: 'One', dialogs: ['预览版说明'] }),
  });
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  const result = await live.action({ action: 'click', pageId: 'p1', x: 1, y: 2 });
  assert.deepEqual(result.pageDiff.dialogs, { added: ['预览版说明'], removed: [] });
});

test('new and close tab actions reach the browser and track the last page', async () => {
  const { browser, calls } = makeBrowser();
  const live = new LiveController({ browser, getConfig: () => ({ headless: false }), logger: {} });
  const opened = await live.action({ action: 'new' });
  assert.equal(opened.result.pageId, 'new');
  assert.equal(browser.lastPageId, 'new');
  await live.action({ action: 'close', pageId: 'p1' });
  assert.ok(calls.some(([name, id]) => name === 'closePage' && id === 'p1'));
});
