// decisions-smoke.mjs — real-Firefox checks for the decision-model layer and
// the read-back / content-diff / failure-notice additions from 0.7.0. The
// System One endpoint is a local stub so the check is deterministic and never
// sends real traffic; the judge client, HTTP request shape and model answers
// all travel the production path.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';
import { LeaseStore } from '../src/leases.mjs';
import { createJudge } from '../src/judge.mjs';
import { Pipeline } from '../src/pipeline.mjs';
import { compositeTools } from '../src/tools-composite.mjs';

const PORT = Number(process.env.SMOKE_DECISIONS_HTTP_PORT || 8802);
const DEBUG_PORT = Number(process.env.SMOKE_DECISIONS_DEBUG_PORT || 9346);
const MARIONETTE_PORT = Number(process.env.SMOKE_DECISIONS_MARIONETTE_PORT || 2852);
const FIREFOX = process.env.SMOKE_FIREFOX
  || 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>DECISIONS</title>
<style>body{font:16px sans-serif;padding:24px} input,button{margin:6px} #pad{height:1200px}</style></head>
<body>
<h1>decisions</h1>
<div><label>姓名 <input id="name" placeholder="姓名"></label></div>
<div><label>手机号 <input id="phone" placeholder="手机号"></label></div>
<div><input id="rollback" placeholder="受控输入" value="initial"></div>
<div><label><input type="checkbox" id="agree"> 同意</label></div>
<div><button id="toggle">切换文案</button><span id="spa">before-spa</span></div>
<div><button class="del" id="del-a">删除</button><button class="del" id="del-b">删除</button></div>
<div id="deleted">none</div>
<button id="show-dialog">显示验证弹窗</button>
<button id="go">去下一页</button>
<div id="pad">pad</div>
<script>
  const rollback = document.getElementById('rollback');
  rollback.addEventListener('input', () => { rollback.value = 'fixed'; });
  document.getElementById('toggle').addEventListener('click', () => {
    document.getElementById('spa').textContent = 'after-spa';
  });
  for (const button of document.querySelectorAll('.del')) {
    button.addEventListener('click', () => {
      document.getElementById('deleted').textContent = 'clicked ' + button.textContent;
    });
  }
  document.getElementById('show-dialog').addEventListener('click', () => {
    const box = document.createElement('div');
    box.id = 'captcha';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '请完成安全验证');
    box.innerHTML = '<p>请拖动滑块完成验证</p>';
    document.body.appendChild(box);
  });
  document.getElementById('go').addEventListener('click', () => { location.href = '/next'; });
</script></body></html>`;

const NEXT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>NEXT</title></head>
<body><h1>next page</h1></body></html>`;

const pageServer = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(req.url === '/next' ? NEXT_PAGE : PAGE);
});

function answerFor(questions) {
  const answers = {};
  for (const name of Object.keys(questions)) {
    const question = questions[name];
    if (question.type === 'noul') answers[name] = { type: 'noul', noul: 0.94 };
    else if (question.type === 'choice') {
      const options = Object.keys(question.criteria || {});
      answers[name] = {
        type: 'choice', choice: options[0], confidence: 0.9,
        probabilities: Object.fromEntries(options.map((option, index) => [option, index === 0 ? 0.9 : 0.1 / Math.max(1, options.length - 1)])),
      };
    }
  }
  return answers;
}

const judgeRequests = [];
const judgeServer = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const request = JSON.parse(body || '{}');
    judgeRequests.push({ auth: req.headers.authorization || '', body: request });
    const names = Object.keys(request.questions || {});
    let answers = answerFor(request.questions || {});
    if (names.includes('pick')) {
      answers = { pick: { type: 'choice', choice: 'c1', confidence: 0.9, probabilities: { c0: 0.08, c1: 0.9, none: 0.02 } } };
    } else if (names.includes('stage')) {
      answers = {
        stage: { type: 'choice', choice: 'submitted', confidence: 0.9, probabilities: { submitted: 0.9, unknown: 0.1 } },
        reached: { type: 'noul', noul: 0.92 },
      };
    } else if (names.includes('blocked')) {
      answers = {
        blocked: { type: 'noul', noul: 0.94 },
        kind: { type: 'choice', choice: 'slider', confidence: 0.9, probabilities: { slider: 0.9, none: 0.1 } },
      };
    } else if (names.includes('in_scope')) {
      answers = { in_scope: { type: 'noul', noul: 0.95 } };
    } else if (names.some((name) => /^v\d+$/.test(name))) {
      answers = {};
      for (const name of names) {
        const index = Number(name.slice(1));
        answers[name] = { type: 'choice', choice: `f${index}`, confidence: 0.95, probabilities: { [`f${index}`]: 0.95, none: 0.05 } };
      }
    } else if (names.some((name) => /^c\d+$/.test(name))) {
      answers = {};
      for (const name of names) {
        const index = Number(name.slice(1));
        answers[name] = { type: 'noul', noul: index === 0 ? 0.95 : 0.03 };
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: request.model || 'stub', answers, usage: { input_tokens: 1, output_tokens: 0 } }));
  });
});

const profileDir = mkdtempSync(path.join(os.tmpdir(), 'bidi-decisions-'));
const config = {
  firefoxPath: FIREFOX, profilePath: profileDir, headless: true,
  debugPort: DEBUG_PORT, marionettePort: MARIONETTE_PORT, autoLaunch: true,
  toolsProfile: 'full', leaseMode: 'warn', leaseTtlMs: 60000, allowScript: true,
  allowCookieWrite: true, maxSnapshotLines: 400, maxTextChars: 20000,
  downloadPath: path.join(profileDir, 'downloads'), allowDownloads: false,
  judgeType: 'systemone', judgeUrl: '', judgeModel: 'SemIf',
  judgeApiKeyEnv: 'MOCK_PROVIDER_KEY', judgeTimeoutMs: 1000, judgeMinConfidence: 0.8,
  traceFile: '',
};

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`check failed: ${name}`);
}

async function main() {
  await new Promise((resolve) => pageServer.listen(PORT, '127.0.0.1', resolve));
  await new Promise((resolve) => judgeServer.listen(0, '127.0.0.1', resolve));
  config.judgeUrl = `http://127.0.0.1:${judgeServer.address().port}/v1/systemone`;
  const judge = createJudge({
    getConfig: () => config,
    logger: { warn() {}, debug() {} },
    resolveKey: async (ref) => (ref === 'MOCK_PROVIDER_KEY' ? 'stub-secret' : ''),
  });
  const browser = new BrowserManager({ getConfig: () => config, logger: { info() {}, warn() {}, debug() {} }, judge });
  const leases = new LeaseStore({ getConfig: () => config });
  const pipeline = new Pipeline({
    getConfig: () => ({ ...config, traceFile: '' }),
    judge, browser, leases, gate: {}, logger: { warn() {}, debug() {} },
  });
  const exec = { agent: { session: { id: 'decisions-smoke' } }, signal: new AbortController().signal };
  const runTool = (name, args, def) => pipeline.run(def || { name, leased: false, run: async () => ({}) }, args, exec);

  try {
    await browser.ensure();
    const page = await browser.newPage({ url: `http://127.0.0.1:${PORT}/` });
    const pageId = page.pageId;

    // Fill read-back: a normal input reports the value, a controlled input that
    // rewrites every keystroke reports valueMatches false instead of silently passing.
    const plainFill = await browser.fill({ pageId, selector: '#name', value: '张三', waitAfter: 'none' });
    check('fill returns the actual value', plainFill.value === '张三' && plainFill.valueMatches === true,
      JSON.stringify({ value: plainFill.value, valueMatches: plainFill.valueMatches }));
    const rolled = await browser.fill({ pageId, selector: '#rollback', value: 'ABC', waitAfter: 'none' });
    check('fill notices a controlled input that rewrites the value',
      rolled.value === 'fixed' && rolled.valueMatches === false,
      JSON.stringify({ value: rolled.value, valueMatches: rolled.valueMatches }));

    // Content signature: a DOM update with no URL/title change still yields pageDiff.content.
    const clickDef = { name: 'bidi_click', leased: false, run: async (ctx, args) => ctx.browser.click(args) };
    const toggled = await runTool('bidi_click', { pageId, selector: '#toggle' }, clickDef);
    check('pageDiff.content sees an in-place DOM text change',
      toggled.pageDiff?.content?.from?.includes('before-spa') && toggled.pageDiff.content.to.includes('after-spa'),
      JSON.stringify(toggled.pageDiff));

    // Handler-based hints: a real DOM modal yields a verification verdict, and
    // web_act's result carries a verification stage for its goal.
    const dialogClick = await runTool('bidi_click', { pageId, selector: '#show-dialog' }, clickDef);
    check('verification wall is reported when a modal opens',
      dialogClick.captcha?.detected === true && dialogClick.captcha.kind === 'slider',
      JSON.stringify(dialogClick.captcha));
    await browser.evaluateOn(pageId, "document.getElementById('captcha').remove()");

    const webAct = compositeTools().find((def) => def.name === 'web_act');
    const acted = await runTool('web_act', {
      pageId, actions: [{ op: 'click', selector: '#toggle' }], goal: '切换文案',
    }, webAct);
    check('web_act result carries a decision-model verification',
      acted.verify?.stage === 'submitted' && acted.verify.reached === true,
      JSON.stringify(acted.verify));

    // matchFields through the real composite tool: model picks fields by index,
    // the caller still performs the typing and sees per-field read-back.
    const fillFields = compositeTools().find((def) => def.name === 'web_fill_fields');
    const filled = await fillFields.run({ browser, judge, config }, {
      pageId,
      values: [
        { key: '姓名', value: '李四' },
        { key: '手机号', value: '13800000000' },
        { key: '受控', value: 'XYZ' },
      ],
    });
    check('web_fill_fields matches and fills in one call',
      filled.filled.length === 3
      && filled.filled[0].value === '李四' && filled.filled[0].valueMatches === true
      && filled.filled[1].value === '13800000000' && filled.filled[1].valueMatches === true
      && filled.filled[2].value === 'fixed' && filled.filled[2].valueMatches === false
      && filled.unmatched.length === 0,
      JSON.stringify(filled.filled));

    // Candidate pruning through web_find: the first "删除" survives, the second is
    // dropped by the stub's confident not-useful score.
    const findDef = compositeTools().find((def) => def.name === 'web_find');
    const found = await findDef.run({ browser, judge }, { pageId, text: '删除', goal: '删除第1行' });
    check('web_find goal prunes a confidently useless candidate',
      found.count === 1 && found.pruned >= 1 && found.matches[0].text.includes('删除'),
      JSON.stringify({ count: found.count, pruned: found.pruned }));

    // Relocation: replace both "删除" buttons with renamed nodes; the page-side
    // heuristics cannot resolve the old uid, the stub picks the second candidate.
    const snap = await browser.snapshot({ pageId });
    const deleteLines = snap.lines.filter((line) => line.includes('button "删除"'));
    check('snapshot exposes the two ambiguous delete buttons', deleteLines.length === 2,
      JSON.stringify(deleteLines));
    const oldUid = /\[(e\d+)\]/.exec(deleteLines[0])[1];
    await browser.evaluateOn(pageId, `(() => {
      const a = document.createElement('button');
      a.className = 'del'; a.textContent = '删除 第1行'; a.addEventListener('click', () => { document.getElementById('deleted').textContent = 'clicked ' + a.textContent; });
      const b = document.createElement('button');
      b.className = 'del'; b.textContent = '删除 第2行'; b.addEventListener('click', () => { document.getElementById('deleted').textContent = 'clicked ' + b.textContent; });
      const oldA = document.getElementById('del-a'); const oldB = document.getElementById('del-b');
      oldA.replaceWith(a); oldB.replaceWith(b);
    })()`);
    const clicked = await browser.click({ pageId, uid: oldUid, waitAfter: 'none' });
    const deleted = await browser.evaluateOn(pageId, "document.getElementById('deleted').textContent");
    const pickedRequest = judgeRequests.find((item) => item.body?.questions?.pick);
    const candidates = pickedRequest?.body?.state?.candidates || [];
    check('relocation asks the model when re-finding is ambiguous',
      clicked.relocated === true && candidates.length >= 2
      && candidates[0].name !== candidates[1].name
      && deleted === `clicked ${candidates[1].name}`,
      JSON.stringify({ relocated: clicked.relocated, deleted, candidates: candidates.map((item) => item.name), locate: browser.status().locate }));

    // A call that fails after navigating must say the page moved, or the model
    // retries against the old document.
    const failing = {
      name: 'bidi_click', leased: false,
      run: async (ctx, args) => {
        await ctx.browser.click({ pageId: args.pageId, selector: '#go' });
        throw new Error('simulated failure after navigation');
      },
    };
    let failure = '';
    try {
      await runTool('bidi_click', { pageId, selector: '#go' }, failing);
    } catch (error) { failure = error.message; }
    check('a failed call still reports the page change',
      failure.includes('simulated failure after navigation') && failure.includes('[the page changed during this call]') && failure.includes('/next'),
      failure.replace(/\n/g, ' | ').slice(0, 200));

    const authOk = judgeRequests.length > 0 && judgeRequests.every((item) => item.auth === 'Bearer stub-secret');
    check('every System One request carried the resolved credential reference',
      authOk, `${judgeRequests.length} requests`);
    const picked = judgeRequests.find((item) => item.body?.questions?.pick);
    check('relocation request used typed questions with candidate criteria',
      Boolean(picked) && picked.body.model === 'SemIf'
      && picked.body.questions.pick.type === 'choice'
      && Object.keys(picked.body.questions.pick.criteria).includes('none')
      && picked.body.state.requested?.name === '删除',
      JSON.stringify(picked?.body?.questions?.pick?.criteria).slice(0, 140));
    check('locate counters record model participation',
      browser.status().locate.judged >= 1 && browser.status().locate.judgedHit >= 1,
      JSON.stringify(browser.status().locate));

    await browser.closePage(pageId);
    await browser.close({ browser: true });
    check('clean shutdown', browser.connected === false);
    console.log(`\nALL ${results.length} CHECKS PASSED`);
  } finally {
    try { await browser.close({ browser: true }); } catch { /* ignore */ }
    pageServer.close();
    judgeServer.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error('\nDECISIONS SMOKE FAILED:', error.message);
  process.exit(1);
});
