// smoke.mjs — real-Firefox smoke test for the browser layer.
// Launches a headless Developer Edition on a temp profile and port, then
// exercises navigation, snapshot, fill/click, text, wait, screenshot, cookies,
// console and network capture.
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';

const PORT = Number(process.env.SMOKE_HTTP_PORT || 8799);
const DEBUG_PORT = Number(process.env.SMOKE_DEBUG_PORT || 9344);
const MARIONETTE_PORT = Number(process.env.SMOKE_MARIONETTE_PORT || 2846);
const FIREFOX = process.env.SMOKE_FIREFOX
  || 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>SMOKE</title></head>
<body style="font:16px sans-serif;padding:24px">
<h1>smoke</h1>
<input id="q" placeholder="query">
<button id="go">Go</button>
<div id="out">none</div>
<script>
  document.getElementById('go').addEventListener('click', () => {
    document.getElementById('out').textContent = 'OUT:' + document.getElementById('q').value;
    console.log('smoke-clicked');
  });
</script></body></html>`;

const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});

const profileDir = mkdtempSync(path.join(os.tmpdir(), 'bidi-smoke-'));
const config = {
  firefoxPath: FIREFOX,
  profilePath: profileDir,
  headless: true,
  debugPort: DEBUG_PORT,
  marionettePort: MARIONETTE_PORT,
  autoLaunch: true,
  toolsProfile: 'full',
  leaseMode: 'warn',
  leaseTtlMs: 60000,
  allowScript: true,
  allowCookieWrite: true,
  maxSnapshotLines: 200,
  maxTextChars: 4000,
  downloadPath: path.join(profileDir, 'downloads'),
  allowDownloads: true,
  judgeType: 'none',
  judgeUrl: '',
  judgeTimeoutMs: 500,
  traceFile: '',
};

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`smoke check failed: ${name}`);
}

async function main() {
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const browser = new BrowserManager({ getConfig: () => config, logger: console });
  try {
    const status = await browser.ensure();
    check('connect', browser.connected === true);

    const page = await browser.newPage({ url: `http://127.0.0.1:${PORT}/` });
    check('open page', Boolean(page.pageId), page.pageId);

    const snap = await browser.snapshot({ pageId: page.pageId, maxLines: 200 });
    check('snapshot carries url/title', snap.url === `http://127.0.0.1:${PORT}/` && snap.title === 'SMOKE',
      `${snap.url} · ${snap.title}`);
    const textbox = snap.lines.find((line) => line.includes('] textbox '));
    const button = snap.lines.find((line) => line.includes('] button '));
    check('snapshot refs', Boolean(textbox && button), `${snap.count} lines`);
    const boxUid = /\[(e\d+)\]/.exec(textbox)[1];
    const buttonUid = /\[(e\d+)\]/.exec(button)[1];

    await browser.fill({ pageId: page.pageId, uid: boxUid, value: 'hello-bidi' });
    await browser.click({ pageId: page.pageId, uid: buttonUid });
    const value = await browser.evaluateOn(page.pageId, "document.getElementById('out').textContent");
    check('fill+click', value === 'OUT:hello-bidi', String(value));

    const waited = await browser.waitFor({ pageId: page.pageId, text: 'OUT:hello-bidi', timeoutMs: 3000 });
    check('wait_for text', waited.matched === true);

    const text = await browser.text({ pageId: page.pageId });
    check('page text', text.text.includes('OUT:hello-bidi'));
    check('text carries title', text.title === 'SMOKE', text.title);

    const shot = await browser.screenshot({ pageId: page.pageId, fullPage: false, saveTo: path.join(profileDir, 'shot.png') });
    check('screenshot', existsSync(shot.path) && shot.bytes > 1000, `${shot.bytes} bytes`);

    await browser.cookies({
      pageId: page.pageId, action: 'set',
      cookie: { name: 'smoke', value: 'yes', path: '/' },
    });
    const cookies = await browser.cookies({ pageId: page.pageId, action: 'list' });
    check('cookie roundtrip', cookies.cookies.some((cookie) => cookie.name === 'smoke'));

    await browser.evaluateOn(page.pageId, "console.error('smoke-console')");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const consoleMessages = await browser.consoleMessages({ limit: 20 });
    check('console capture', consoleMessages.messages.some((message) => message.text.includes('smoke-console')));

    await browser.evaluateOn(page.pageId, "fetch('/again').catch(() => {})");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const network = await browser.networkRequests({ urlContains: '127.0.0.1', limit: 50 });
    check('network capture', network.requests.length > 0, `${network.requests.length} events`);

    const title = await browser.evaluateOn(page.pageId, 'document.title');
    check('title', title === 'SMOKE', String(title));

    const activity = browser.activity({ pageId: page.pageId, limit: 20 });
    check('activity feed', activity.events.some((event) => event.kind === 'load'));

    await browser.closePage(page.pageId);
    await browser.close({ browser: true });
    check('clean shutdown', browser.connected === false);
    console.log(`\nALL ${results.length} CHECKS PASSED`);
  } finally {
    try { await browser.close({ browser: true }); } catch { /* ignore */ }
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error('\nSMOKE FAILED:', error.message);
  process.exit(1);
});
