import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPageText, renderComposite, renderSnapshot } from '../src/render.mjs';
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
