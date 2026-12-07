// files-smoke.mjs — real-Firefox check for the file features: upload into a
// hidden file input (by ref and by button text), downloads into a configured
// folder, the page-content watch, and the activity feed.
// Run with `node scripts/files-smoke.mjs`.
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';

const HTTP_PORT = Number(process.env.SMOKE_HTTP_PORT || 8798);
const DEBUG_PORT = Number(process.env.SMOKE_DEBUG_PORT || 9347);
const MARIONETTE_PORT = Number(process.env.SMOKE_MARIONETTE_PORT || 2848);
const FIREFOX = process.env.SMOKE_FIREFOX
  || 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>FILES</title></head>
<body style="font:16px sans-serif;padding:24px">
<input id="f" type="file" style="display:none">
<label for="f" style="display:inline-block;padding:6px 12px;border:1px solid #888">选择文件</label>
<div id="out">none</div>
<a id="dl" href="/download">下载</a>
<div id="status">waiting</div>
<button id="tick">tick</button>
<script>
  const input = document.getElementById('f');
  input.addEventListener('change', () => {
    document.getElementById('out').textContent = 'FILES:' + [...input.files].map((f) => f.name + ':' + f.size).join(',');
  });
  document.getElementById('tick').addEventListener('click', () => {
    document.getElementById('status').textContent = 'ready:' + Date.now();
  });
</script></body></html>`;

const server = createServer((req, res) => {
  if (req.url === '/download') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="download-probe.bin"',
    });
    res.end('download-body');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});

const profileDir = mkdtempSync(path.join(os.tmpdir(), 'bidi-files-profile-'));
const uploadDir = mkdtempSync(path.join(os.tmpdir(), 'bidi-files-upload-'));
const downloadDir = mkdtempSync(path.join(os.tmpdir(), 'bidi-files-download-'));
const firstFile = path.join(uploadDir, 'first-file.txt');
const secondFile = path.join(uploadDir, 'second file.txt');
writeFileSync(firstFile, 'first-content', 'utf8');
writeFileSync(secondFile, 'second-content', 'utf8');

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
  maxSnapshotLines: 300,
  maxTextChars: 4000,
  downloadPath: downloadDir,
  allowDownloads: true,
  judgeType: 'none',
  judgeUrl: '',
  judgeTimeoutMs: 500,
  traceFile: '',
};

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`files smoke check failed: ${name}`);
}

async function main() {
  await new Promise((resolve) => server.listen(HTTP_PORT, '127.0.0.1', resolve));
  const browser = new BrowserManager({ getConfig: () => config, logger: null });
  try {
    await browser.ensure();
    const behavior = browser.downloads().behavior;
    check('download behavior applied on connect', behavior?.type === 'allowed' && behavior?.destinationFolder === downloadDir,
      JSON.stringify(behavior));

    const page = await browser.newPage({ url: `http://127.0.0.1:${HTTP_PORT}/` });
    check('open page', Boolean(page.pageId), page.pageId);

    const snap = await browser.snapshot({ pageId: page.pageId, maxLines: 300 });
    const fileLine = snap.lines.find((line) => line.includes('fileinput'));
    check('snapshot lists the hidden file input', Boolean(fileLine) && fileLine.includes('[hidden]'), fileLine || 'not found');
    const uid = /\[(e\d+)\]/.exec(fileLine)[1];

    const byRef = await browser.upload({ pageId: page.pageId, uid, files: [firstFile] });
    check('upload by ref reports the file', byRef.files?.[0]?.name === 'first-file.txt', JSON.stringify(byRef.files));
    const outAfterRef = await browser.evaluateOn(page.pageId, 'document.getElementById("out").textContent');
    check('upload fires the page change handler', String(outAfterRef) === 'FILES:first-file.txt:13', String(outAfterRef));

    const byText = await browser.upload({ pageId: page.pageId, text: '选择文件', files: [secondFile] });
    check('upload resolves the input through the label text', byText.files?.[0]?.name === 'second file.txt', JSON.stringify(byText.files));
    const outAfterText = await browser.evaluateOn(page.pageId, 'document.getElementById("out").textContent');
    check('second upload replaces the file set', String(outAfterText) === 'FILES:second file.txt:14', String(outAfterText));

    const since = Date.now();
    await browser.evaluateOn(page.pageId, 'document.getElementById("dl").click()');
    const finished = await browser.waitForDownload({ timeoutMs: 10000, since });
    const download = finished.download;
    check('download completes', download?.status === 'complete', JSON.stringify(download));
    check('download lands in the configured folder', download?.path === path.join(downloadDir, 'download-probe.bin'), String(download?.path));
    check('downloaded bytes are intact', existsSync(download.path) && readFileSync(download.path, 'utf8') === 'download-body');

    const listed = browser.downloads();
    check('download ledger has the entry', listed.downloads.some((item) => item.id === download.id));

    await browser.watchAdd({ pageId: page.pageId, selector: '#status' });
    await browser.evaluateOn(page.pageId, 'document.getElementById("tick").click()');
    const changed = await browser.watchCheck({ pageId: page.pageId });
    check('watch detects a change', changed.changed === true, JSON.stringify(changed.after));
    check('watch keeps the before/after text', changed.before?.text === 'waiting' && changed.after?.text.startsWith('ready:'),
      JSON.stringify({ before: changed.before?.text, after: changed.after?.text }));

    await browser.evaluateOn(page.pageId, 'setTimeout(() => { document.getElementById("status").textContent = "later:" + Date.now(); }, 900)');
    const waited = await browser.waitForChange({ pageId: page.pageId, timeoutMs: 8000 });
    check('wait blocks until the next change', waited.changed === true && waited.waitedMs >= 500, `${waited.waitedMs}ms`);
    check('wait returns the new text', waited.after?.text.startsWith('later:'), waited.after?.text);

    const activity = browser.activity({ pageId: page.pageId });
    check('activity records the navigation', activity.events.some((event) => event.kind === 'load'));
    check('activity records the finished download', activity.events.some((event) => event.kind === 'downloadFinished'));

    await browser.close({ browser: true });
    console.log(`\nALL ${checks.length} CHECKS PASSED`);
  } finally {
    try { await browser.close({ browser: true }); } catch { /* ignore */ }
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const dir of [profileDir, uploadDir, downloadDir]) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

main().catch((error) => {
  console.error('\nFILES SMOKE FAILED:', error.message);
  process.exit(1);
});
