import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renderFind, renderPageText, renderComposite, renderSnapshot, renderState,
} from '../src/render.mjs';
import { standardTools } from '../src/tools-standard.mjs';
import { compositeTools } from '../src/tools-composite.mjs';

test('renderPageText emits meta, page and optional links', () => {
  const text = renderPageText({
    pageId: 'p1', url: 'https://example.test/a', title: 'A Title',
    text: '# A Title\n\nBody', chars: 14, source: 'markdown', format: 'markdown',
    links: [{ text: 'Guide', href: 'https://example.test/guide' }],
  });
  assert.match(text, /^\[meta\]\npageId: p1\nurl: https:\/\/example\.test\/a\ntitle: A Title\nchars: 14\nformat: markdown\nsource: markdown\n\[page\]\n# A Title\n\nBody\n\[links\]\n- Guide — https:\/\/example\.test\/guide$/);
});

test('renderPageText reports truncation and hidden reads', () => {
  const text = renderPageText({
    pageId: 'p2', url: 'https://example.test/b', title: 'B', text: 'abcdef', chars: 6,
    totalChars: 100, truncated: true, includeHidden: true, source: 'innerText', format: 'text',
  });
  assert.match(text, /chars: 6\ntotalChars: 100\nformat: text\nsource: innerText\nincludeHidden: true\ntruncated: true\n\[page\]\nabcdef$/);
});

test('renderComposite formats embedded page text and snapshots', () => {
  const opened = renderComposite({
    pageId: 'p1', url: 'https://example.test/', title: 'Example',
    text: { pageId: 'p1', url: 'https://example.test/', title: 'Example', text: '# Example\n\nHi', chars: 12, source: 'markdown', format: 'markdown' },
  });
  assert.match(opened, /^\{\n  "pageId": "p1"/);
  assert.match(opened, /\[meta\]\npageId: p1/);
  assert.match(opened, /\[page\]\n# Example\n\nHi$/);
  const snapshot = renderSnapshot({ pageId: 'p1', url: 'https://example.test/', title: 'Example', count: 2, lines: ['[e1] link "Home"', '[e2] button "Go"'] });
  assert.match(snapshot, /^\[meta\]\npageId: p1\nurl: https:\/\/example\.test\/\ntitle: Example\nlines: 2\n\[tree\]\n\[e1\] link "Home"\n\[e2\] button "Go"$/);
});

test('page-text tools advertise and use markdown by default', async () => {
  const bidiText = standardTools().find((def) => def.name === 'bidi_text');
  assert.deepEqual(bidiText.parameters.properties.format.enum, ['markdown', 'text']);
  const rendered = bidiText.output.render({}, {
    pageId: 'p1', url: 'https://example.test/', title: 'Example', text: '# Example', chars: 9,
    source: 'markdown', format: 'markdown',
  });
  assert.match(rendered[0].text, /^\[meta\]\npageId: p1/);
  assert.match(rendered[0].text, /\[page\]\n# Example$/);
  const seen = [];
  const fakeContext = {
    browser: { text: async (args) => { seen.push(args); return { pageId: args.pageId, text: '', chars: 0, url: '', title: '', source: 'markdown', format: args.format }; } },
    config: { maxTextChars: 500 },
  };
  await bidiText.run(fakeContext, { pageId: 'p1' });
  await bidiText.run(fakeContext, { pageId: 'p1', format: 'text' });
  assert.equal(seen[0].format, 'markdown');
  assert.equal(seen[1].format, 'text');
  const read = compositeTools().find((def) => def.name === 'web_read');
  assert.deepEqual(read.parameters.properties.format.enum, ['markdown', 'text']);
  const readSeen = [];
  const readContext = {
    browser: {
      listPages: () => ({ pages: [{ id: 'p1', url: 'https://example.test/', title: 'Example' }] }),
      text: async (args) => { readSeen.push(args); return { text: '# Example', chars: 9, source: 'markdown', format: args.format }; },
      evaluateOn: async () => '[]',
    },
    config: { maxTextChars: 500 },
  };
  const readResult = await read.run(readContext, { pageId: 'p1', links: true });
  assert.equal(readSeen[0].format, 'markdown');
  assert.equal(readResult.format, 'markdown');
  assert.equal(readResult.chars, 9);
  assert.deepEqual(readResult.links, []);
});

test('renderState emits compact scannable key lines', () => {
  const text = renderState({
    pageId: 'p1', url: 'https://example.test/', title: 'Example', readyState: 'complete',
    viewport: { width: 1280, height: 843, dpr: 1 },
    scroll: { x: 0, y: 12.4, docWidth: 1280, docHeight: 900, atBottom: false },
    focus: { tag: 'BUTTON', role: 'button', name: 'Go', id: 'go', rect: { x: 10.4, y: 20.6, width: 30.2, height: 10 } },
    dialogs: [], loading: [], overlays: [],
    topElement: { tag: 'MAIN', role: 'main', name: 'Hello world', id: '', rect: { x: 8, y: 50.4, width: 1264, height: 664 } },
    textLength: 272,
  });
  assert.match(text, /^\[meta\]\npageId: p1\nurl: https:\/\/example\.test\/\ntitle: Example\nready: complete\nviewport: 1280x843 dpr=1\nscroll: x=0 y=12 doc=1280x900\nfocus: button #go "Go" @10,21 30x10\ndialogs: none\nloading: none\noverlays: none\ntopElement: main "Hello world" @8,50 1264x664\ntextLength: 272$/);
});

test('renderFind emits one compact line per match', () => {
  const text = renderFind({
    pageId: 'p1', count: 2,
    matches: [
      { uid: 'e13', role: 'button', name: 'Open popup', tag: 'BUTTON', selector: '#popup', rect: { x: 734.6, y: 513.1, width: 84.1, height: 22 }, text: 'Open popup' },
      { uid: 'e16', role: 'section', name: 'Form', tag: 'SECTION', selector: '#form', rect: { x: 8, y: 436, width: 1264, height: 278 }, text: 'Form Email Note' },
    ],
  });
  assert.match(text, /^\[meta\]\npageId: p1\nmatches: 2\n\[matches\]\ne13 button #popup "Open popup" @735,513 84x22\ne16 section #form "Form" @8,436 1264x278 — Form Email Note$/);
  assert.match(renderFind({ pageId: 'p1', count: 0, matches: [] }), /\[matches\]\n\(no matches\)$/);
});

test('state and find tools render with the compact renderers', () => {
  const tools = standardTools();
  const state = tools.find((def) => def.name === 'bidi_state');
  const find = tools.find((def) => def.name === 'bidi_find');
  const stateText = state.output.render({}, { pageId: 'p1', title: 'T', readyState: 'complete', dialogs: [], loading: [], overlays: [] })[0].text;
  assert.match(stateText, /^\[meta\]\npageId: p1\n/);
  const findText = find.output.render({}, { pageId: 'p1', count: 1, matches: [{ uid: 'e1', role: 'link', name: 'Docs', tag: 'A', selector: 'a.docs', rect: { x: 1, y: 2, width: 3, height: 4 } }] })[0].text;
  assert.match(findText, /^\[meta\]\npageId: p1\nmatches: 1\n\[matches\]\ne1 link a a.docs "Docs" @1,2 3x4$/);
});
