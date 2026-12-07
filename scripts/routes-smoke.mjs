// routes-smoke.mjs — exercise the settings-page routes without the browser
// cookie: a fake host captures the handlers and a stub connection admits them.
// The install call short-circuits on detection because Firefox is installed.
import { Readable } from 'node:stream';
import { readConfig } from '../config.mjs';
import { BrowserManager } from '../src/browser.mjs';
import { registerRoutes } from '../src/routes.mjs';

const config = readConfig({});
const browser = new BrowserManager({ getConfig: () => config, logger: null });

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
registerRoutes({ ctx, host, browser, getConfig: () => config, logger: null });

class FakeRes {
  constructor() { this.status = 0; this.headers = {}; this.chunks = []; }
  writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers || {}); return this; }
  end(chunk) { if (chunk) this.chunks.push(Buffer.from(chunk)); }
  json() { return JSON.parse(Buffer.concat(this.chunks).toString('utf8')); }
}

async function call(path, { method = 'GET', body } = {}) {
  const handler = handlers.get(path);
  if (!handler) throw new Error(`route not registered: ${path}`);
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  req.method = method;
  req.headers = { 'content-type': 'application/json' };
  const res = new FakeRes();
  await handler(req, res);
  return { status: res.status, body: res.json() };
}

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

check('four routes registered', handlers.size === 4, [...handlers.keys()].join(', '));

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

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
