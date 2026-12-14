// live-smoke.mjs — end-to-end check of the sidebar's server side against a
// real Firefox: launch, navigate, capture a frame, click, type and wheel.
// Uses an isolated profile and ports so it never touches the configured one.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';
import { LiveController } from '../src/live.mjs';

const FIREFOX = process.platform === 'win32'
  ? 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe'
  : '/usr/bin/firefox';

const page = `<!doctype html><html><head><meta charset="utf-8"><title>Live Smoke</title>
<style>
  body { font: 16px sans-serif; margin: 20px; }
  #tall { height: 2400px; background: linear-gradient(#fff, #ddd); }
  button, input { font: inherit; padding: 8px 12px; margin: 8px 0; }
</style></head><body>
  <h1>Live smoke</h1>
  <button id="btn">Press me</button>
  <div id="out">idle</div>
  <input id="name" placeholder="name">
  <div id="tall">tall page</div>
  <script>
    document.querySelector('#btn').addEventListener('click', () => {
      document.querySelector('#out').textContent = 'clicked';
    });
  </script>
</body></html>`;

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const profilePath = mkdtempSync(path.join(os.tmpdir(), 'bidi-live-'));
const config = {
  firefoxPath: FIREFOX,
  profilePath,
  debugPort: Number(process.env.BIDI_PORT || 9333),
  marionettePort: Number(process.env.BIDI_MARIONETTE || 2933),
  headless: process.env.BIDI_HEADED !== '1',
  autoLaunch: true,
  downloadPath: path.join(profilePath, 'downloads'),
  allowDownloads: false,
};

const browser = new BrowserManager({ getConfig: () => config, logger: { info() {}, warn() {}, debug() {} } });
const live = new LiveController({ browser, getConfig: () => config, logger: console });

const checks = [];
const check = (name, ok, detail) => {
  checks.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

try {
  const opened = await live.action({ action: 'navigate', url });
  const pageId = opened.result.pageId;
  check('navigate opens a page', Boolean(pageId), `pageId=${pageId}`);

  const state = await live.state({ pageId });
  check('state reports the page and viewport', state.activePageId === pageId
    && state.viewport && state.viewport.width > 0, JSON.stringify(state.viewport));

  const frame = await live.frame({ pageId });
  check('frame is a real JPEG', frame.format === 'jpeg'
    && Buffer.from(frame.data, 'base64').subarray(0, 2).toString('hex') === 'ffd8',
    `${frame.bytes} bytes`);

  const rectOf = async (selector) => JSON.parse(String(await browser.evaluateOn(pageId,
    `JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); `
    + 'return { x: r.x, y: r.y, width: r.width, height: r.height }; })())')));

  const button = await rectOf('#btn');
  await live.action({
    action: 'click', pageId,
    x: button.x + button.width / 2, y: button.y + button.height / 2,
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const clicked = String(await browser.evaluateOn(pageId, "document.querySelector('#out').textContent"));
  check('takeover click reaches the page', clicked === 'clicked', clicked);

  const input = await rectOf('#name');
  await live.action({
    action: 'click', pageId,
    x: input.x + input.width / 2, y: input.y + input.height / 2,
  });
  await live.action({ action: 'type', pageId, text: 'hello' });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const typed = String(await browser.evaluateOn(pageId, "document.querySelector('#name').value"));
  check('takeover typing reaches the page', typed === 'hello', typed);

  await live.action({ action: 'wheel', pageId, x: 40, y: 120, dy: 420 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const scrollY = Number(await browser.evaluateOn(pageId, 'window.scrollY'));
  check('takeover wheel scrolls the page', scrollY > 0, `scrollY=${scrollY}`);
} catch (error) {
  check('live smoke ran without throwing', false, String(error && error.stack ? error.stack : error));
} finally {
  try { await browser.close({ browser: true }); } catch { /* best effort */ }
  await new Promise((resolve) => server.close(resolve));
  try { rmSync(profilePath, { recursive: true, force: true }); } catch { /* best effort */ }
}

const failed = checks.filter((ok) => !ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
