import test from 'node:test';
import assert from 'node:assert/strict';
import { compositeTools } from '../src/tools-composite.mjs';

const act = compositeTools().find((def) => def.name === 'web_act');
const context = (browser) => ({ browser, gate: {}, exec: {}, config: { maxTextChars: 100, maxSnapshotLines: 10 } });

function makeBrowser() {
  const pages = [{ id: 'p1', url: 'http://a/1', title: 'One' }];
  const calls = [];
  const pending = [];
  const browser = {
    calls, pending, pages,
    listPages: () => ({ pages: pages.map((page) => ({ ...page })) }),
    activity: () => {
      const events = pending.splice(0);
      return { events };
    },
    waitStable: async () => ({ stable: true }),
    evaluateOn: async (pageId, expression) => { calls.push(['evaluateOn', pageId, expression]); return 'complete'; },
    evaluate: async (args) => { calls.push(['evaluate', args]); return { value: 42 }; },
    click: async (args) => { calls.push(['click', args]); return browser.nextClick; },
  };
  return browser;
}

test('web_act exposes stopOnNavigation and stops on navigation by default', async () => {
  assert.ok(act.parameters.properties.stopOnNavigation);
  assert.equal(act.parameters.properties.stopOnNavigation.type, 'boolean');
  const browser = makeBrowser();
  browser.nextClick = { clicked: true, pageId: 'p1', navigation: { navigated: true, url: 'http://a/2', title: 'Two' } };
  const customClick = browser.click;
  browser.click = async (args) => {
    browser.pending.push({ kind: 'navigation', pageId: 'p1', at: Date.now() + 1 });
    return customClick(args);
  };
  const result = await act.run(context(browser), {
    pageId: 'p1', actions: [{ op: 'click', selector: '#go' }, { op: 'eval', expression: '1' }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.stopped.reason, 'navigation');
  assert.equal(result.stopped.at, '1:click');
  assert.equal(result.next.action, 'web_act');
  assert.equal(result.next.pageId, 'p1');
  assert.equal(result.steps.length, 1);
  assert.equal(browser.calls.filter((call) => call[0] === 'evaluate').length, 0);
});

test('stopOnNavigation:false waits for the destination and continues on the same page', async () => {
  const browser = makeBrowser();
  browser.nextClick = { clicked: true, pageId: 'p1', navigation: { navigated: true, url: 'http://a/2', title: 'Two' } };
  const customClick = browser.click;
  browser.click = async (args) => {
    browser.pending.push({ kind: 'navigation', pageId: 'p1', at: Date.now() + 1 });
    return customClick(args);
  };
  const result = await act.run(context(browser), {
    pageId: 'p1',
    actions: [{ op: 'click', selector: '#go' }, { op: 'eval', expression: '1' }],
    stopOnNavigation: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.stopped, undefined);
  assert.equal(result.pageId, 'p1');
  assert.equal(result.steps.length, 2);
  assert.deepEqual(result.navigations, [{
    at: '1:click', reason: 'navigation', fromPageId: 'p1', pageId: 'p1', url: 'http://a/2', title: 'Two',
  }]);
  assert.ok(browser.calls.some((call) => call[0] === 'evaluateOn' && call[1] === 'p1' && call[2] === 'document.readyState'));
  const evalCall = browser.calls.find((call) => call[0] === 'evaluate');
  assert.equal(evalCall[1].pageId, 'p1');
  assert.equal(evalCall[1].expression, '1');
});

test('stopOnNavigation:false switches to a new tab and continues there', async () => {
  const browser = makeBrowser();
  browser.pages.push({ id: 'p2', url: 'http://a/new', title: 'New' });
  browser.nextClick = { clicked: true, pageId: 'p1', navigation: { navigated: true, newPageId: 'p2', samePage: false, url: 'http://a/new', title: 'New' } };
  const customClick = browser.click;
  browser.click = async (args) => {
    browser.pending.push({ kind: 'pageCreated', pageId: 'p2', url: 'http://a/new', at: Date.now() + 1 });
    return customClick(args);
  };
  const result = await act.run(context(browser), {
    pageId: 'p1',
    actions: [{ op: 'click', selector: '#go' }, { op: 'eval', expression: '2' }],
    stopOnNavigation: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.pageId, 'p2');
  assert.equal(result.steps.length, 2);
  assert.equal(result.navigations.length, 1);
  assert.equal(result.navigations[0].reason, 'newPage');
  assert.equal(result.navigations[0].fromPageId, 'p1');
  assert.equal(result.navigations[0].pageId, 'p2');
  const evalCall = browser.calls.find((call) => call[0] === 'evaluate');
  assert.equal(evalCall[1].pageId, 'p2');
  assert.ok(browser.calls.some((call) => call[0] === 'evaluateOn' && call[1] === 'p2'));
});

test('a dialog still stops the batch when stopOnNavigation is false', async () => {
  const browser = makeBrowser();
  browser.nextClick = { clicked: true, pageId: 'p1' };
  const customClick = browser.click;
  browser.click = async (args) => {
    browser.pending.push({ kind: 'dialog', pageId: 'p1', type: 'alert', text: 'hi', at: Date.now() + 1 });
    return customClick(args);
  };
  const result = await act.run(context(browser), {
    pageId: 'p1',
    actions: [{ op: 'click', selector: '#go' }, { op: 'eval', expression: '1' }],
    stopOnNavigation: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.stopped.reason, 'dialog');
  assert.equal(result.stopped.type, 'alert');
  assert.equal(result.next.action, 'bidi_dialog');
  assert.equal(result.steps.length, 1);
  assert.equal(browser.calls.filter((call) => call[0] === 'evaluate').length, 0);
});
