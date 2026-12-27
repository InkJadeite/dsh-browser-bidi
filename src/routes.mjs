// routes.mjs — HTTP entry points behind the settings page's browser buttons.
// Registered on the composition's `webServer` and gated by the `connection`
// service, so only an authenticated DSH page can launch or install anything.
import { existsSync } from 'node:fs';
import { createInstaller, detectFirefox } from './install.mjs';
import { listProviderKeys } from './provider-keys.mjs';

const PREFIX = '/dsh-browser-bidi';
const MAX_BODY_BYTES = 16 * 1024;

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store, private',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function sendImage(res, frame) {
  const buffer = Buffer.from(frame.data, 'base64');
  res.writeHead(200, {
    'content-type': frame.format === 'jpeg' ? 'image/jpeg' : 'image/png',
    'content-length': buffer.length,
    'cache-control': 'no-store, private',
    'x-content-type-options': 'nosniff',
    'x-bidi-captured-at': String(frame.capturedAt),
  });
  res.end(buffer);
}

function requestUrl(req) {
  return new URL(req.url || '/', 'http://localhost');
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Register the settings-page routes. Returns the installer so the caller can
 * keep its state reachable for tests and shutdown.
 *
 * Since DSH 0.2.2-rc.2 `webServer.register` requires authentication by default
 * and Connection's `requestRejection` no longer exists, so the gate is the
 * platform's own route admission.
 */
export function registerRoutes({ ctx, host, browser, live, getConfig, logger }) {
  const installer = createInstaller({ getConfig, logger });

  const route = (path, handler) => host.effect(() => host.webServer.register({
    kind: 'exact',
    path,
    handler: async (req, res) => {
      try {
        await handler(req, res);
      } catch (error) {
        logger?.warn?.(`[browser-bidi] ${path} failed: ${error.message}`);
        sendJson(res, 500, { ok: false, error: String(error?.message || error) });
      }
    },
  }), `browser-bidi: ${path}`);

  route(`${PREFIX}/status`, async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    const config = getConfig();
    const probe = detectFirefox(config);
    let providerKeys = [];
    try {
      providerKeys = await listProviderKeys(ctx, config.judgeApiKeyEnv);
    } catch (error) {
      logger?.debug?.(`[browser-bidi] provider key discovery skipped: ${error.message}`);
    }
    sendJson(res, 200, {
      ok: true,
      ...browser.status(),
      running: await browser.isRunning(),
      firefoxPath: config.firefoxPath,
      firefoxExists: existsSync(config.firefoxPath),
      detectedPath: probe.path,
      found: probe.found,
      installNeeded: probe.path === null,
      install: installer.snapshot(),
      judge: {
        type: config.judgeType,
        model: config.judgeModel,
        providerKeys,
      },
    });
  });

  route(`${PREFIX}/launch`, async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    const body = await readJson(req);
    if (body === null) return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
    const result = await browser.launchMode({
      headless: body.headed !== true,
      restart: body.restart === true,
    });
    sendJson(res, result.ok || result.needsRestart ? 200 : 500, result);
  });

  route(`${PREFIX}/install`, async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    sendJson(res, 200, { ok: true, install: installer.start() });
  });

  route(`${PREFIX}/install-status`, async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    sendJson(res, 200, { ok: true, install: installer.snapshot() });
  });

  route(`${PREFIX}/live/state`, async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    const url = requestUrl(req);
    sendJson(res, 200, await live.state({ pageId: url.searchParams.get('pageId') || undefined }));
  });

  route(`${PREFIX}/live/frame`, async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    const url = requestUrl(req);
    const frame = await live.frame({
      pageId: url.searchParams.get('pageId') || undefined,
      quality: url.searchParams.get('quality') || undefined,
    });
    sendImage(res, frame);
  });

  route(`${PREFIX}/live/action`, async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
    const body = await readJson(req);
    if (body === null) return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
    sendJson(res, 200, await live.action(body));
  });

  return installer;
}
