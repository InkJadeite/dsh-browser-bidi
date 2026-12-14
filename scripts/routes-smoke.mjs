// routes-smoke.mjs — exercise the settings-page routes without the browser
// cookie: a fake host captures the handlers and a stub connection admits them.
// The install call short-circuits on detection because Firefox is installed.
import { Readable } from 'node:stream';
import { readConfig } from '../config.mjs';
import { BrowserManager } from '../src/browser.mjs';
import { registerRoutes } from '../src/routes.mjs';

const config = readConfig({});
const browser = new BrowserManager({ getConfig: () => config, logger: null });
const live = {
  state: async () => ({ ok: true, running: false, pages: [], activePageId: null, headless: true }),
  frame: async () => ({ data: 'aGk=', format: 'jpeg', capturedAt: 1 }),
  action: async (body) => ({ ok: true, action: body.action, result: { echoed: true } }),
};

const handlers = new Map();
const host = {
  effect(run) { return run(); },
  webServer: {
    register(route, label) {
      handlers.set(route.path, route.handler);
      return () => handlers.delete(route.path);
    },
  },
};
const ctx = { get: (name) => (name === 'connection' ? { requestRejection: () => undefined } : undefined) };
registerRoutes({ ctx, host, browser, live, getConfig: () => config, logger: null });

class FakeRes {
  constructor() { this.status = 0; this.headers = {}; this.chunks = []; }
  writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers || {}); return this; }
  end(chunk) { if (chunk) this.chunks.push(Buffer.from(chunk)); }
  json() { return JSON.parse(Buffer.concat(this.chunks).toString('utf8')); }
  bytes() { return Buffer.concat(this.chunks); }
}

async function call(path, { method = 'GET', body } = {}) {
  const handler = handlers.get(path);
  if (!handler) throw new Error(`route not registered: ${path}`);
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  req.method = method;
  req.headers = { 'content-type': 'application/json' };
  const res = new FakeRes();
  await handler(req, res);
  const isJson = String(res.headers['content-type'] || '').includes('json');
  return { status: res.status, headers: res.headers, body: isJson ? res.json() : res.bytes() };
}

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

check('seven routes registered', handlers.size === 7, [...handlers.keys()].join(', '));

const status = await call('/dsh-browser-bidi/status');
check('status route answers', status.status === 200 && status.body.ok === true,
  `running=${status.body.running} detected=${status.body.detectedPath}`);

const install = await call('/dsh-browser-bidi/install', { method: 'POST', body: '{}' });
check('install detects an existing Firefox', install.body.install?.phase === 'done' && install.body.install?.ok === true,
  install.body.install?.path || install.body.install?.message);

const installStatus = await call('/dsh-browser-bidi/install-status');
check('install-status reads the same state', installStatus.status === 200 && installStatus.body.install.ok === true);

const notAllowed = await call('/dsh-browser-bidi/launch', { method: 'GET' });
check('wrong method is refused', notAllowed.status === 405);

const liveState = await call('/dsh-browser-bidi/live/state');
check('live state route answers', liveState.status === 200 && liveState.body.ok === true,
  `running=${liveState.body.running}`);

const liveFrame = await call('/dsh-browser-bidi/live/frame');
check('live frame route streams an image', liveFrame.status === 200
  && liveFrame.headers['content-type'] === 'image/jpeg'
  && liveFrame.headers['cache-control'] === 'no-store, private'
  && liveFrame.body.toString('utf8') === 'hi');

const liveAction = await call('/dsh-browser-bidi/live/action', { method: 'POST', body: '{"action":"click","x":1,"y":2}' });
check('live action route dispatches', liveAction.status === 200
  && liveAction.body.action === 'click' && liveAction.body.result.echoed === true);

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
