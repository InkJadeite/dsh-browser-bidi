// diff-smoke.mjs — show the compact pageDiff flow end to end.
// It opens a page, clicks a button that creates a DOM dialog, prints the
// panel result, then closes the dialog through the tool pipeline.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';
import { LiveController } from '../src/live.mjs';
import { Pipeline } from '../src/pipeline.mjs';

const page = `<!doctype html><html><head><meta charset="utf-8"><title>DIFF DEMO</title>
<style>body{font:16px sans-serif;margin:40px}button{font:inherit;padding:10px 16px}</style>
</head><body>
<button id="open">打开预览版说明</button>
<script>
  document.querySelector('#open').addEventListener('click', () => {
    const box = document.createElement('div');
    box.id = 'demo-dialog';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '预览版说明');
    box.innerHTML = '<h2>预览版说明</h2><button id="close">继续</button>';
    box.querySelector('#close').addEventListener('click', () => box.remove());
    document.body.appendChild(box);
  });
</script>
</body></html>`;

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const profile = mkdtempSync(path.join(os.tmpdir(), 'bidi-diff-'));
const config = {
  firefoxPath: process.env.SMOKE_FIREFOX || 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe',
  profilePath: profile,
  debugPort: Number(process.env.BIDI_PORT || 9666),
  marionettePort: Number(process.env.BIDI_MARIONETTE || 2966),
  headless: true,
  autoLaunch: true,
  downloadPath: path.join(profile, 'downloads'),
  allowDownloads: false,
};

const browser = new BrowserManager({ getConfig: () => config, logger: { info() {}, warn() {}, debug() {} } });
const live = new LiveController({ browser, getConfig: () => config, logger: console });
const pipeline = new Pipeline({
  getConfig: () => ({ ...config, leaseMode: 'off', judgeType: 'none', traceFile: '' }),
  judge: { enabled: () => false, minConfidence: () => 0.8, ask: async () => null },
  browser,
  leases: { check: () => null },
  gate: {},
  logger: { warn() {}, debug() {} },
});

const print = (label, value) => console.log(`${label}\n${JSON.stringify(value, null, 2)}`);

try {
  const opened = await live.action({ action: 'navigate', url });
  const pageId = opened.result.pageId;
  const rectOf = async (selector) => JSON.parse(String(await browser.evaluateOn(pageId,
    `JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); `
    + 'return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })())')));

  print('[1] before', await browser.pageSignature(pageId));
  const openPoint = await rectOf('#open');
  const openedDialog = await live.action({ action: 'click', pageId, ...openPoint });
  print('[2] panel click + pageDiff', { clicked: openedDialog.result.clicked, pageDiff: openedDialog.pageDiff });
  print('[3] after', await browser.pageSignature(pageId));

  const closePoint = await rectOf('#close');
  const toolResult = await pipeline.run({
    name: 'bidi_click',
    leased: false,
    parameters: { type: 'object', properties: { pageId: { type: 'string' } } },
    run: async ({ browser: target }, args) => target.click({
      ...args, waitForNavigation: false, waitAfter: 'none',
    }),
  }, closePoint, { agent: { session: { id: 'diff-demo' } }, signal: new AbortController().signal });
  print('[4] tool click + pageDiff', { clicked: toolResult.clicked, pageDiff: toolResult.pageDiff });
  print('[5] final', await browser.pageSignature(pageId));
} finally {
  try { await browser.close({ browser: true }); } catch { /* best effort */ }
  await new Promise((resolve) => server.close(resolve));
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
}
