// smoke-actions.mjs — real-Firefox checks for the action layer added in 0.5.0:
// stale-ref recovery, selector/text targeting, touch pointer, DOM-stable waits,
// hidden text, eval exception passthrough, same-origin iframe clicks, select /
// check helpers, page state, screenshot frame/scale and doctor.
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';
import { LeaseStore } from '../src/leases.mjs';
import { Pipeline } from '../src/pipeline.mjs';
import { compositeTools } from '../src/tools-composite.mjs';
import { standardTools } from '../src/tools-standard.mjs';

const PORT = Number(process.env.SMOKE_ACTION_HTTP_PORT || 8801);
const DEBUG_PORT = Number(process.env.SMOKE_ACTION_DEBUG_PORT || 9345);
const MARIONETTE_PORT = Number(process.env.SMOKE_ACTION_MARIONETTE_PORT || 2851);
const FIREFOX = process.env.SMOKE_FIREFOX
  || 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>ACTIONS</title>
<style>body{font:16px sans-serif;padding:24px} .row{margin:8px 0} #pad{height:1800px}</style></head><body>
<h1>actions</h1>
<div class="row"><input id="q" placeholder="query"></div>
<div class="row"><input id="long" placeholder="long text"></div>
<div class="row"><div id="ce" contenteditable="true" style="border:1px solid #999;min-height:28px"></div></div>
<div class="row">
  <div id="add" style="display:inline-block;padding:8px;background:#eee">添加工作经历</div>
  <div id="add-out">adds:0</div>
</div>
<div class="row">
  <button id="rr">重渲染按钮</button><span id="rr-out">rr:0</span>
</div>
<div class="row"><div id="dbl" style="display:inline-block;padding:8px;background:#ddd">双击我</div><span id="dbl-out">dbl:0</span></div>
<div class="row"><button id="multi"><span>预览</span><span>下载</span><span>重命名</span></button></div>
<div class="row"><div id="coord" style="display:inline-block;padding:8px;background:#ddd">坐标点我</div><span id="coord-out">coord:0</span></div>
<div class="row"><div id="touch" style="display:inline-block;padding:8px;background:#cde">触摸区域</div><span id="touch-out">touch:none</span></div>
<div class="row"><a id="next" href="/next">下一页</a> <a id="newtab" href="/next" target="_blank">新标签</a></div>
<div class="row"><button id="dlg-btn" onclick="alert('SMOKE-DIALOG')">Open alert</button>
<button id="popup-btn" onclick="const w=window.open('about:blank','smoke-popup','width=320,height=200');w.document.write('<!doctype html><title>POPUP</title><h1>popup content</h1>');w.document.close();">Open window</button></div>
<div class="row">
  <select id="sel"><option value="bj">北京</option><option value="sh">上海</option></select>
  <label><input type="checkbox" id="cb"> 同意</label>
</div>
<div style="display:none">HIDDEN-SECRET-42</div>
<div id="host"></div>
<iframe id="fr" style="width:320px;height:120px;border:1px solid #888"
  srcdoc="&lt;body style='margin:0;padding:8px'&gt;&lt;button id='in'&gt;帧内按钮&lt;/button&gt;
  &lt;div id='iout'&gt;iframe:0&lt;/div&gt;
  &lt;input id='iq' placeholder='iframe-input'&gt;
  &lt;select id='is'&gt;&lt;option value='a'&gt;A&lt;/option&gt;&lt;option value='b'&gt;B&lt;/option&gt;&lt;/select&gt;
  &lt;script&gt;document.getElementById('in').onclick=function(){document.getElementById('iout').textContent='IFRAME-CLICKED'};&lt;/script&gt;&lt;/body&gt;"></iframe>
<h2 id="md-h">Markdown Section</h2>
<p>markdown <strong>bold</strong> and <a id="md-link" href="/next">md link</a></p>
<ul><li>md-one</li><li>md-two</li></ul>
<pre><code class="language-js">const answer = 42;</code></pre>
<table><tr><th>Key</th><th>Val</th></tr><tr><td>a</td><td>1</td></tr></table>
<div id="pad">pad</div>
<script>
  let adds = 0;
  document.getElementById('add').addEventListener('click', () => {
    adds += 1; document.getElementById('add-out').textContent = 'adds:' + adds;
  });
  let rr = 0;
  function bindRr() {
    const old = document.getElementById('rr');
    if (!old) return;
    old.addEventListener('click', () => {
      rr += 1; document.getElementById('rr-out').textContent = 'rr:' + rr;
      const next = document.createElement('button');
      next.id = 'rr'; next.textContent = '重渲染按钮';
      old.replaceWith(next); bindRr();
    });
  }
  bindRr();
  let dbl = 0;
  document.getElementById('dbl').addEventListener('dblclick', () => {
    dbl += 1; document.getElementById('dbl-out').textContent = 'dbl:' + dbl;
  });
  let coord = 0;
  document.getElementById('coord').addEventListener('click', () => {
    coord += 1; document.getElementById('coord-out').textContent = 'coord:' + coord;
  });
  document.getElementById('touch').addEventListener('pointerdown', (event) => {
    document.getElementById('touch-out').textContent = 'touch:' + event.pointerType;
  });
  const shadowHost = document.getElementById('host');
  const shadowRoot = shadowHost.attachShadow({ mode: 'open' });
  shadowRoot.innerHTML = '<button id="shadow-btn">影子按钮</button><div id="sout">shadow:0</div>';
  shadowRoot.getElementById('shadow-btn').addEventListener('click', () => {
    shadowRoot.getElementById('sout').textContent = 'SHADOW-CLICKED';
  });
</script></body></html>`;

const NEXT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>NEXT</title></head>
<body style="font:16px sans-serif;padding:24px"><h1>next page</h1><a id="back" href="/">back</a></body></html>`;

const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(req.url === '/next' ? NEXT_PAGE : PAGE);
});

const profileDir = mkdtempSync(path.join(os.tmpdir(), 'bidi-actions-'));
const config = {
  firefoxPath: FIREFOX, profilePath: profileDir, headless: true,
  debugPort: DEBUG_PORT, marionettePort: MARIONETTE_PORT, autoLaunch: true,
  toolsProfile: 'full', leaseMode: 'warn', leaseTtlMs: 60000, allowScript: true,
  allowCookieWrite: true, maxSnapshotLines: 400, maxTextChars: 20000,
  downloadPath: path.join(profileDir, 'downloads'), allowDownloads: true,
  judgeType: 'none', judgeUrl: '', judgeTimeoutMs: 500, traceFile: '',
};

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`check failed: ${name}`);
}
const pngSize = (file) => {
  const buffer = readFileSync(file);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};

async function main() {
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const browser = new BrowserManager({ getConfig: () => config, logger: { info() {}, warn: console.warn, debug() {} } });
  try {
    await browser.ensure();
    const page = await browser.newPage({ url: `http://127.0.0.1:${PORT}/` });
    const pageId = page.pageId;

    // Snapshot: refs stay internal, stable fields are exposed.
    const snap = await browser.snapshot({ pageId, maxLines: 400 });
    check('snapshot hides ref metadata', snap.refs === undefined && snap.doc === undefined);
    const lineFor = (needle) => snap.lines.find((line) => line.includes(needle)) || '';
    const uidOf = (needle) => /\[(e\d+)\]/.exec(lineFor(needle))?.[1] || '';
    const queryUid = uidOf('textbox "query"');
    const rrUid = uidOf('button "重渲染按钮"');
    check('snapshot refs found', Boolean(queryUid && rrUid), `${queryUid} ${rrUid}`);
    check('snapshot traverses same-origin iframe', snap.lines.some((line) => line.includes('帧内按钮')));
    check('snapshot traverses open shadow root', snap.lines.some((line) => line.includes('影子按钮')));
    check('snapshot does not repeat interactive text',
      !snap.lines.some((line) => /^\s+text "重渲染按钮"$/.test(line)));
    check('snapshot joins inline label fragments', snap.lines.some((line) => line.includes('"预览 下载 重命名"')));

    // fill by uid, then by selector, then long text via the setter path.
    await browser.fill({ pageId, uid: queryUid, value: 'hello-uid' });
    check('fill by uid', await browser.evaluateOn(pageId, "document.getElementById('q').value") === 'hello-uid');
    await browser.fill({ pageId, selector: '#q', value: 'hello-selector' });
    check('fill by selector', await browser.evaluateOn(pageId, "document.getElementById('q').value") === 'hello-selector');
    const longText = 'x'.repeat(260);
    await browser.fill({ pageId, selector: '#long', value: longText });
    check('fill long text', await browser.evaluateOn(pageId, "document.getElementById('long').value.length") === 260);
    const editable = 'contenteditable-' + 'y'.repeat(240);
    await browser.fill({ pageId, selector: '#ce', value: editable });
    check('fill contenteditable', String(await browser.evaluateOn(pageId, "document.getElementById('ce').textContent")).length === editable.length);

    // Stale ref after a re-render: the old uid must be relocated to the new node.
    await browser.click({ pageId, uid: rrUid });
    const second = await browser.click({ pageId, uid: rrUid });
    check('stale ref relocated after re-render', second.relocated === true
      && await browser.evaluateOn(pageId, "document.getElementById('rr-out').textContent") === 'rr:2', JSON.stringify(second));

    // Same stale uid after a *new snapshot* replaced the page store: host descriptor fallback.
    const staleUid = rrUid;
    await browser.snapshot({ pageId });
    const third = await browser.click({ pageId, uid: staleUid });
    check('stale uid survives a later snapshot', third.relocated === true
      && await browser.evaluateOn(pageId, "document.getElementById('rr-out').textContent") === 'rr:3', JSON.stringify(third));

    // find by text (a plain clickable div), with a bounding box, then click by text.
    const found = await browser.find({ pageId, text: '添加工作经历' });
    const add = found.matches.find((match) => match.text.includes('添加工作经历'));
    check('find by text returns a box', Boolean(add && add.rect.width > 0 && add.rect.height > 0), JSON.stringify(found.matches[0]));
    const addClick = await browser.click({ pageId, text: '添加工作经历' });
    check('click plain div by text', addClick.clicked && await browser.evaluateOn(pageId, "document.getElementById('add-out').textContent") === 'adds:1');
    const expected = await browser.locate({
      pageId, selector: '#add', expectName: '添加工作经历', expectRole: 'div',
    });
    check('expectName/expectRole accept the intended target', expected.name.includes('添加工作经历'));
    let mismatch = '';
    try {
      await browser.click({ pageId, selector: '#add', expectName: '删除账号' });
    } catch (error) { mismatch = error.message; }
    check('expectName refuses a wrong target', mismatch.includes('target mismatch')
      && await browser.evaluateOn(pageId, "document.getElementById('add-out').textContent") === 'adds:1',
    mismatch.slice(0, 160));

    // find by selector and coordinates.
    const bySelector = await browser.find({ pageId, selector: '#coord' });
    check('find by selector', /^e\d+$/.test(bySelector.matches[0]?.uid || '')
      && bySelector.matches[0]?.rect.width > 0, bySelector.matches[0]?.uid);
    const coordRect = JSON.parse(String(await browser.evaluateOn(pageId,
      "JSON.stringify(document.getElementById('coord').getBoundingClientRect())")));
    await browser.click({ pageId, x: coordRect.x + 5, y: coordRect.y + 5 });
    check('click by coordinates', await browser.evaluateOn(pageId, "document.getElementById('coord-out').textContent") === 'coord:1');

    // Touch pointer is a real pointer sequence.
    const touchRect = JSON.parse(String(await browser.evaluateOn(pageId,
      "JSON.stringify(document.getElementById('touch').getBoundingClientRect())")));
    await browser.click({ pageId, x: touchRect.x + 5, y: touchRect.y + 5, pointer: 'touch' });
    check('touch pointer', await browser.evaluateOn(pageId, "document.getElementById('touch-out').textContent") === 'touch:touch');

    // Double click count.
    await browser.click({ pageId, selector: '#dbl', clickCount: 2 });
    check('double click', await browser.evaluateOn(pageId, "document.getElementById('dbl-out').textContent") === 'dbl:1');

    // Native select and checkbox.
    await browser.select({ pageId, selector: '#sel', label: '上海' });
    check('select by label', await browser.evaluateOn(pageId, "document.getElementById('sel').value") === 'sh');
    await browser.check({ pageId, selector: '#cb', checked: true });
    check('check checkbox', await browser.evaluateOn(pageId, "document.getElementById('cb').checked") === true);
    await browser.check({ pageId, selector: '#cb', checked: false });
    check('uncheck checkbox', await browser.evaluateOn(pageId, "document.getElementById('cb').checked") === false);

    // Hidden text.
    const visibleText = await browser.text({ pageId });
    const hiddenText = await browser.text({ pageId, includeHidden: true });
    check('innerText skips hidden content', !visibleText.text.includes('HIDDEN-SECRET-42'));
    check('includeHidden reads collapsed content', hiddenText.text.includes('HIDDEN-SECRET-42'), hiddenText.source);
    const markdown = await browser.text({ pageId });
    check('text returns markdown structure', markdown.format === 'markdown' && markdown.source === 'markdown'
      && markdown.text.includes('## Markdown Section') && markdown.text.includes('**bold**')
      && markdown.text.includes('[md link](http') && markdown.text.includes('- md-one')
      && markdown.text.includes('```js') && markdown.text.includes('| Key | Val |'), markdown.text.slice(0, 160));
    const plain = await browser.text({ pageId, format: 'text' });
    check('format text keeps innerText', plain.format === 'text' && plain.text.includes('Markdown Section')
      && !plain.text.includes('**bold**'));

    // Async exceptions surface with their message instead of collapsing to null.
    let asyncError = '';
    try {
      await browser.evaluate({ pageId, expression: '(async () => { throw new Error("boom-async") })()', awaitPromise: true });
    } catch (error) { asyncError = error.message; }
    check('async eval exception passthrough', asyncError.includes('boom-async') && asyncError.includes('script exception'), asyncError.slice(0, 160));
    const asyncValue = await browser.evaluate({ pageId, expression: '(async () => 42)()', awaitPromise: true });
    check('async eval value', asyncValue.value === 42, JSON.stringify(asyncValue));

    // Waits: plain delay, DOM stability, condition.
    const delay = await browser.waitFor({ pageId, ms: 120 });
    check('wait ms delay', delay.delayed === true && delay.waitedMs === 120);
    const stable = await browser.waitStable({ pageId, quietMs: 80, timeoutMs: 1500 });
    check('wait stable', stable.stable === true, JSON.stringify(stable));
    const matched = await browser.waitFor({ pageId, text: 'adds:1', timeoutMs: 2000 });
    check('wait for text', matched.matched === true);

    // Same-origin iframe: snapshot/find/click through the frame boundary.
    const iframeFind = await browser.find({ pageId, text: '帧内按钮' });
    check('find inside same-origin iframe', iframeFind.matches.length > 0, JSON.stringify(iframeFind.matches[0]));
    await browser.click({ pageId, text: '帧内按钮' });
    const iframeResult = await browser.evaluateOn(pageId,
      "document.getElementById('fr').contentDocument.getElementById('iout').textContent");
    check('click inside same-origin iframe', iframeResult === 'IFRAME-CLICKED', String(iframeResult));
    await browser.fill({ pageId, text: 'iframe-input', value: 'iframe-typed' });
    const iframeValue = await browser.evaluateOn(pageId,
      "document.getElementById('fr').contentDocument.getElementById('iq').value");
    check('fill inside same-origin iframe', iframeValue === 'iframe-typed', String(iframeValue));
    await browser.select({ pageId, selector: '#is', value: 'b' });
    const iframeSelect = await browser.evaluateOn(pageId,
      "document.getElementById('fr').contentDocument.getElementById('is').value");
    check('select inside same-origin iframe', iframeSelect === 'b', String(iframeSelect));

    // Open shadow root: find and click through the boundary.
    const shadowFind = await browser.find({ pageId, text: '影子按钮' });
    check('find inside open shadow root', shadowFind.matches.length > 0, JSON.stringify(shadowFind.matches[0]));
    await browser.click({ pageId, text: '影子按钮' });
    const shadowResult = await browser.evaluateOn(pageId,
      "document.getElementById('host').shadowRoot.getElementById('sout').textContent");
    check('click inside open shadow root', shadowResult === 'SHADOW-CLICKED', String(shadowResult));

    // Page state.
    await browser.fill({ pageId, selector: '#q', value: 'state-check' });
    const state = await browser.state({ pageId });
    check('state reports focus', state.focus?.name === 'query' || state.focus?.id === 'q', JSON.stringify(state.focus));
    check('state reports scroll/ready', state.readyState === 'complete' && typeof state.scroll?.y === 'number');

    // web_act: one call, mixed ops, stopOnError and screenshot step.
    await browser.viewport({ pageId, width: 800, height: 600 });
    const gate = {
      assertUploadFiles: async () => [],
      assertWritableDir: async (dir) => ({ path: dir }),
    };
    const act = compositeTools().find((def) => def.name === 'web_act');
    const batch = await act.run({ browser, config, gate, exec: {} }, {
      pageId,
      actions: [
        { op: 'fill', selector: '#q', value: 'batch-value' },
        { op: 'click', text: '添加工作经历' },
        { op: 'select', selector: '#sel', value: 'bj' },
        { op: 'check', selector: '#cb', checked: true },
        { op: 'assert', selector: '#add-out' },
        { op: 'sleep', ms: 40 },
        { op: 'waitStable', quietMs: 60 },
        { op: 'eval', expression: 'document.title' },
        { op: 'screenshot', saveTo: path.join(profileDir, 'batch.png'), scale: 0.5 },
      ],
    });
    check('web_act mixed batch', batch.ok === true && batch.steps.length === 9,
      JSON.stringify(batch.steps.filter((step) => !step.ok)));
    check('web_act applied fill/click/select/check', await browser.evaluateOn(pageId, `(() => JSON.stringify({
      q: document.getElementById('q').value,
      adds: document.getElementById('add-out').textContent,
      sel: document.getElementById('sel').value,
      cb: document.getElementById('cb').checked,
    }))()`) === JSON.stringify({ q: 'batch-value', adds: 'adds:2', sel: 'bj', cb: true }));
    check('web_act eval + screenshot step', batch.steps[7].result.value === 'ACTIONS'
      && batch.steps[8].result.width === 400 && batch.steps[8].result.height === 300,
    JSON.stringify({ eval: batch.steps[7].result, shot: batch.steps[8].result }));
    const blocked = await act.run({ browser, config, gate, exec: {} }, {
      pageId,
      actions: [
        { op: 'click', text: '新标签' },
        { op: 'fill', selector: '#q', value: 'should-not-run' },
      ],
    });
    check('web_act stops when a click opens a new tab',
      blocked.stopped?.reason === 'newPage' && blocked.steps.length === 1
      && blocked.next?.pageId === blocked.stopped.pageId,
      JSON.stringify(blocked.stopped || blocked));
    if (blocked.stopped?.pageId) await browser.closePage(blocked.stopped.pageId);

    // Scroll page and a container into view.
    await browser.scroll({ pageId, dy: 600 });
    const scrolledY = await browser.evaluateOn(pageId, 'window.scrollY');
    check('scroll by dy', Number(scrolledY) > 0, String(scrolledY));
    await browser.scroll({ pageId, text: '添加工作经历' });
    const scrolledBack = await browser.evaluateOn(pageId, 'window.scrollY');
    check('scroll text target into view', Number(scrolledBack) < Number(scrolledY), `${scrolledY} → ${scrolledBack}`);

    // Screenshot: viewport fixed, half-scale PNG, unique frame ids.
    await browser.viewport({ pageId, width: 800, height: 600 });
    const clipped = await browser.screenshot({
      pageId, saveTo: path.join(profileDir, 'clip.png'),
      clipX: 10, clipY: 10, clipWidth: 200, clipHeight: 100,
    });
    check('screenshot clip box', clipped.width === 200 && clipped.height === 100,
      `${clipped.width}x${clipped.height}`);
    const shot1 = await browser.screenshot({ pageId, saveTo: path.join(profileDir, 'scale.png'), scale: 0.5 });
    const size = pngSize(shot1.path);
    check('screenshot scale halves pixels', size.width <= 420 && size.width >= 380, `${size.width}x${size.height}`);
    check('screenshot frame metadata', Boolean(shot1.frameId && shot1.capturedAt), JSON.stringify({ frameId: shot1.frameId, bytes: shot1.bytes }));
    const shot2 = await browser.screenshot({ pageId, saveTo: path.join(profileDir, 'scale2.png'), scale: 0.5 });
    check('screenshot frame ids unique', shot1.frameId !== shot2.frameId);
    const forced = await browser.screenshot({ pageId, saveTo: path.join(profileDir, 'forced.png'), force: true });
    check('screenshot force waits for a frame', forced.forced === true);
    const pngFull = await browser.screenshot({ pageId, saveTo: path.join(profileDir, 'full.png') });
    const jpeg = await browser.screenshot({ pageId, saveTo: path.join(profileDir, 'small.jpg'), format: 'jpeg', quality: 0.5 });
    check('jpeg screenshot captured', jpeg.format === 'jpg' && jpeg.bytes > 0 && pngFull.format === 'png',
      `${jpeg.bytes} bytes jpeg / ${pngFull.bytes} bytes png`);
    const jpegScaled = await browser.screenshot({ pageId, saveTo: path.join(profileDir, 'scaled.jpg'), format: 'jpeg', scale: 0.5 });
    check('jpeg+scale returns scaled png', jpegScaled.format === 'png' && jpegScaled.width === 400 && jpegScaled.height === 300,
      JSON.stringify({ format: jpegScaled.format, width: jpegScaled.width, height: jpegScaled.height, note: jpegScaled.note }));

    // Helpful error for a missing target.
    let missing = '';
    try { await browser.locate({ pageId, text: '绝对不存在的元素XYZ' }); } catch (error) { missing = error.message; }
    check('missing target error is actionable', /bidi_find|bidi_snapshot/.test(missing), missing.slice(0, 160));

    // Follow a real link: same-tab navigation returns the destination page.
    const follow = compositeTools().find((def) => def.name === 'web_follow');
    const followed = await follow.run({ browser, config, gate, exec: {} }, { pageId, text: '下一页' });
    check('web_follow follows a same-tab link',
      followed.followed === true && followed.newPage === false
      && followed.pageId === pageId && followed.title === 'NEXT',
      JSON.stringify({ followed: followed.followed, title: followed.title, url: followed.url }));

    // Continue a batch on the destination document when the caller opts out of stopping.
    const continued = await act.run({ browser, config, gate, exec: {} }, {
      pageId,
      actions: [
        { op: 'click', text: 'back' },
        { op: 'eval', expression: 'document.title' },
        { op: 'fill', selector: '#q', value: 'after-nav' },
      ],
      stopOnNavigation: false,
    });
    const filledAfterNav = await browser.evaluateOn(pageId, "document.getElementById('q').value");
    check('web_act stopOnNavigation:false continues on destination',
      continued.ok === true && continued.pageId === pageId && continued.steps.length === 3
      && continued.steps[1].result.value === 'ACTIONS' && continued.navigations?.length === 1
      && continued.navigations[0].reason === 'navigation' && filledAfterNav === 'after-nav',
      JSON.stringify({ pageId: continued.pageId, stopped: continued.stopped, nav: continued.navigations, filledAfterNav }));

    // Dialog lifecycle through the real pipeline: an alert must stay open for bidi_dialog.
    const rawTools = new Map(standardTools().map((def) => [def.name, def]));
    const pipeline = new Pipeline({
      getConfig: () => config,
      judge: { enabled: () => false, minConfidence: () => 0.8, ask: async () => null },
      browser,
      leases: new LeaseStore({ getConfig: () => config }),
      gate,
      logger: { warn() {}, debug() {} },
    });
    const exec = { agent: { session: { id: 'smoke-dialog' } }, signal: new AbortController().signal };
    const dialogClick = await pipeline.run(rawTools.get('bidi_click'), { pageId, text: 'Open alert' }, exec);
    check('pipeline click reports an open alert', dialogClick.navigation?.dialog?.type === 'alert'
      && dialogClick.navigation.dialog.text === 'SMOKE-DIALOG', JSON.stringify(dialogClick.navigation));
    let blockedByDialog = '';
    try { await pipeline.run(rawTools.get('bidi_state'), { pageId }, exec); } catch (error) { blockedByDialog = error.message; }
    check('pipeline blocks tools while a dialog is open', /bidi_dialog/.test(blockedByDialog), blockedByDialog);
    const handledDialog = await pipeline.run(rawTools.get('bidi_dialog'), { pageId, accept: true }, exec);
    check('pipeline bidi_dialog handles the alert', handledDialog.accepted === true && handledDialog.message === 'SMOKE-DIALOG', JSON.stringify(handledDialog));

    // JS window popup: evaluate immediately after the click that opened it.
    const popupClick = await pipeline.run(rawTools.get('bidi_click'), { pageId, text: 'Open window' }, exec);
    const popupId = popupClick.navigation?.newPageId;
    check('pipeline click reports the new popup window', Boolean(popupId), JSON.stringify(popupClick.navigation));
    if (popupId) {
      let popupTitle = '';
      try { popupTitle = String(await browser.evaluateOn(popupId, 'document.title')); } catch (error) { popupTitle = 'ERR:' + error.message; }
      check('new popup window is immediately evaluable', popupTitle === 'POPUP', popupTitle);
      await browser.closePage(popupId);
    }

    // Doctor round-trip.
    const doctor = await browser.doctor();
    check('doctor ok', doctor.ok === true, doctor.checks
      .map((item) => `${item.name}:${item.ok ? 'ok' : `fail(${item.detail})`}`).join(', '));

    await browser.closePage(pageId);
    await browser.close({ browser: true });
    check('clean shutdown', browser.connected === false);
    check('screenshot file exists', existsSync(path.join(profileDir, 'scale.png')));
    console.log(`\nALL ${results.length} CHECKS PASSED`);
  } finally {
    try { await browser.close({ browser: true }); } catch { /* ignore */ }
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error('\nACTIONS SMOKE FAILED:', error.message);
  process.exit(1);
});
