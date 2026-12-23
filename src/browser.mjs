// browser.mjs — the BiDi operation layer: connection/lifecycle, page registry,
// event buffers, and the primitives every tool and composite calls.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { BiDiClient, clearMarionetteSession } from './bidi-client.mjs';
import { relocate } from './decisions.mjs';
import { downscalePng, pngInfo } from './png.mjs';
import {
  contentSignatureExpression, fileInputExpression, fileInputStateExpression,
  findExpression, focusExpression, locateExpression, scrollExpression, selectExpression,
  setValueExpression, signatureExpression, snapshotExpression, stabilityExpression, stateExpression,
  textExpression, titleExpression, valueExpression, waitExpression,
} from './snapshot.mjs';

const KEY_SPECIAL = {
  ctrl: '\uE009', control: '\uE009', alt: '\uE00A', shift: '\uE008', meta: '\uE03D',
  enter: '\uE007', return: '\uE007', tab: '\uE004', escape: '\uE00C', esc: '\uE00C',
  backspace: '\uE003', delete: '\uE017', space: ' ', arrowup: '\uE013', arrowdown: '\uE015',
  arrowleft: '\uE012', arrowright: '\uE014', home: '\uE011', end: '\uE010',
};
export const OUTPUT_DIR = path.join(os.homedir(), '.dsh', 'browser-bidi-output');
const MANAGED_MARK = '// dsh-browser-bidi managed';
const DOWNLOAD_PREF_MARK = '// dsh-browser-bidi download preferences managed';
const ACTIVITY_LIMIT = 300;
const DOWNLOAD_LIMIT = 50;
const DOWNLOAD_NEVER_ASK = 'application/pdf,application/zip,application/x-zip-compressed,'
  + 'application/octet-stream,application/vnd.ms-excel,'
  + 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,'
  + 'application/vnd.openxmlformats-officedocument.wordprocessingml.document,'
  + 'application/vnd.openxmlformats-officedocument.presentationml.presentation,'
  + 'text/csv,text/plain,image/png,image/jpeg,image/gif,image/webp,image/svg+xml';

/**
 * Point Marionette at its configured port through the profile pref.
 * `--marionette` always binds `marionette.port` (default 2828), which the DSH
 * firefox-mcp instance already owns; a failed bind makes Firefox exit.
 */
function ensureMarionettePref(profilePath, port) {
  const file = path.join(profilePath, 'user.js');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { /* new profile */ }
  const kept = text.split(/\r?\n/)
    .filter((line) => !line.includes(MANAGED_MARK) && !line.includes('marionette.port'))
    .join('\n')
    .trimEnd();
  const block = `${MANAGED_MARK}\nuser_pref("marionette.port", ${Number(port)});`;
  writeFileSync(file, `${kept ? `${kept}\n\n` : ''}${block}\n`, 'utf8');
}

/**
 * Point downloads at the configured folder through the profile prefs. Runtime
 * `browser.setDownloadBehavior` is preferred when the browser supports it; the
 * prefs keep the path right from the first navigation and on old builds.
 */
function ensureDownloadPrefs(profilePath, downloadPath) {
  const file = path.join(profilePath, 'user.js');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { /* new profile */ }
  const managed = (line) => line.includes(DOWNLOAD_PREF_MARK)
    || /user_pref\("browser\.download\.(dir|folderList|useDownloadDir|start_downloads_in_tmp_dir|alwaysOpenPanel)"/.test(line)
    || /user_pref\("browser\.helperApps\.neverAsk\.saveToDisk"/.test(line);
  const kept = text.split(/\r?\n/).filter((line) => !managed(line)).join('\n').trimEnd();
  const block = [
    DOWNLOAD_PREF_MARK,
    'user_pref("browser.download.folderList", 2);',
    `user_pref("browser.download.dir", ${JSON.stringify(String(downloadPath))});`,
    'user_pref("browser.download.useDownloadDir", true);',
    'user_pref("browser.download.start_downloads_in_tmp_dir", false);',
    'user_pref("browser.download.alwaysOpenPanel", false);',
    `user_pref("browser.helperApps.neverAsk.saveToDisk", ${JSON.stringify(DOWNLOAD_NEVER_ASK)});`,
  ].join('\n');
  writeFileSync(file, `${kept ? `${kept}\n\n` : ''}${block}\n`, 'utf8');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isPortOpen(port, host = '127.0.0.1', timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** One page's cached metadata and per-context buffers. */
class PageEntry {
  constructor(id) {
    this.id = id;
    this.url = '';
    this.title = '';
    this.registry = null;
    this.stale = false;
  }
}

export class BrowserManager {
  #client = null;
  #child = null;
  #pages = new Map();
  #console = [];
  #network = [];
  #dialogs = [];
  #activity = [];
  #downloads = [];
  #downloadBehavior = null;
  #watches = new Map();
  #launching = null;
  /** Mode of the instance this manager launched; null when attached to an external one. */
  #headless = null;
  /** uid → descriptor (role/name/CSS path/rect) per page, for stale-ref recovery. */
  #refMeta = new Map();
  /** pageId → document token that the cached refs belong to. */
  #refDoc = new Map();
  /** How often target resolution had to recover, and what recovered it. */
  #locateStats = { attempts: 0, hit: 0, relocated: 0, retried: 0, failed: 0, judged: 0, judgedHit: 0 };
  #shotSeq = 0;
  /** The page the model touched last; the sidebar panel follows it by default. */
  lastPageId = null;

  constructor({ getConfig, logger, judge }) {
    this.getConfig = getConfig;
    this.logger = logger;
    this.judge = judge;
  }

  get connected() {
    return this.#client?.connected === true;
  }

  get client() {
    return this.#client;
  }

  status() {
    return {
      connected: this.connected,
      headless: this.#headless,
      debugPort: this.getConfig().debugPort,
      autoLaunch: this.getConfig().autoLaunch,
      pages: this.#pages.size,
      console: this.#console.length,
      network: this.#network.length,
      dialogs: this.#dialogs.length,
      activity: this.#activity.length,
      downloads: this.#downloads.length,
      downloadBehavior: this.#downloadBehavior,
      watches: this.#watches.size,
      locate: { ...this.#locateStats },
      childPid: this.#child?.pid ?? null,
    };
  }

  /** True when a BiDi session is live or the configured debug port answers. */
  async isRunning() {
    if (this.connected) return true;
    return isPortOpen(this.getConfig().debugPort);
  }

  /** Whether a native page dialog is still pending for this page (or any page). */
  hasPendingDialog(pageId) {
    return this.#dialogs.some((item) => !pageId || item.context === pageId);
  }

  /**
   * Launch or reuse Firefox in the requested mode. A running instance in the
   * other mode is replaced only when `restart` is set, because killing a window
   * an agent is driving mid-task would lose the task.
   */
  async launchMode({ headless, restart = false }) {
    const config = this.getConfig();
    const running = await this.isRunning();
    if (running && !restart) {
      if (this.#headless === null) {
        return {
          ok: true, already: true, headless: null,
          message: 'attached to a Firefox this plugin did not launch; its window mode is unknown',
        };
      }
      if (this.#headless === headless) return { ok: true, already: true, headless };
      return {
        ok: false, needsRestart: true, headless: this.#headless,
        message: `Firefox is running ${this.#headless ? 'headless' : 'headed'}; restart it to switch mode`,
      };
    }
    if (running) {
      await this.#quit(config);
      if (await isPortOpen(config.debugPort)) {
        throw new Error(`Firefox (port ${config.debugPort}) did not exit; close the window manually and retry`);
      }
    }
    this.launchProcess({ ...config, headless });
    await this.waitPort(config.debugPort, 20000);
    await this.connect(config);
    await this.refreshPages();
    return { ok: true, already: false, ...this.status() };
  }

  /** Stop the current browser, killing our child or asking an attached one to close. */
  async #quit(config) {
    await this.close({ browser: true });
    const started = Date.now();
    while (Date.now() - started < 8000) {
      if (!(await isPortOpen(config.debugPort))) return;
      await sleep(150);
    }
  }

  /**
   * Launch Firefox if needed, then ensure a live BiDi session.
   * @param {{force?: boolean}} [options] - `force` launches even when
   *   `autoLaunch` is disabled; bidi_launch uses it so the explicit launch
   *   tool never refuses with its own name.
   */
  async ensure({ force = false } = {}) {
    const config = this.getConfig();
    if (this.connected) return this.#client;
    if (this.#launching) return this.#launching;
    this.#launching = (async () => {
      try {
        const open = await isPortOpen(config.debugPort);
        if (!open) {
          if (!config.autoLaunch && !force) {
            throw new Error(`BiDi port ${config.debugPort} is not open and autoLaunch is disabled. `
              + 'Run bidi_launch to start the browser now, or enable autoLaunch in the plugin settings.');
          }
          this.launchProcess(config);
        }
        await this.waitPort(config.debugPort, 20000);
        await this.connect(config);
        await this.refreshPages();
        return this.#client;
      } finally {
        this.#launching = null;
      }
    })();
    return this.#launching;
  }

  /** Spawn the configured Firefox with the BiDi and Marionette side channels. */
  launchProcess(config) {
    if (isNaN(config.debugPort) || config.debugPort <= 0) throw new Error('debugPort must be a positive number');
    if (!existsSync(config.firefoxPath)) {
      throw new Error(`Firefox not found at "${config.firefoxPath}". Set firefoxPath in the plugin settings `
        + 'or use the "Install / locate browser" button.');
    }
    const args = [
      '-profile', config.profilePath,
      '--remote-debugging-port', String(config.debugPort),
      '--marionette',
      '--no-remote',
    ];
    if (config.headless) args.push('-headless');
    this.#headless = Boolean(config.headless);
    mkdirSync(config.profilePath, { recursive: true });
    // Marionette binds the pref, not a CLI flag: without this, Firefox tries
    // 2828 and exits when the DSH firefox-mcp instance already holds it.
    ensureMarionettePref(config.profilePath, config.marionettePort);
    ensureDownloadPrefs(config.profilePath, config.downloadPath);
    mkdirSync(OUTPUT_DIR, { recursive: true });
    const logFd = openSync(path.join(OUTPUT_DIR, 'firefox-launch.log'), 'a');
    this.logger?.info?.(`[browser-bidi] launching ${config.firefoxPath} (debug ${config.debugPort})`);
    this.#child = spawn(config.firefoxPath, args, {
      stdio: ['ignore', logFd, logFd], windowsHide: true, detached: true,
    });
    this.#child.on('error', (error) => this.logger?.warn?.(`[browser-bidi] launch failed: ${error.message}`));
    this.#child.unref?.();
  }

  async waitPort(port, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await isPortOpen(port)) return;
      await sleep(300);
    }
    let tail = '';
    try {
      const log = readFileSync(path.join(OUTPUT_DIR, 'firefox-launch.log'), 'utf8').trimEnd();
      const lines = log.split(/\r?\n/);
      tail = lines.slice(-6).join('\n');
    } catch { /* no launch log yet */ }
    throw new Error(`Firefox did not open the BiDi port ${port} within ${timeoutMs}ms. `
      + 'Check firefoxPath and profilePath.'
      + (tail ? `\nRecent launch log:\n${tail}` : ''));
  }

  async connect(config) {
    const client = new BiDiClient({ url: `ws://127.0.0.1:${config.debugPort}/session`, timeoutMs: 20000 });
    client.on('event', (event) => this.#onEvent(event));
    try {
      await client.open();
    } catch (error) {
      const orphan = /session not created|already (active|exists)/i.test(String(error.message));
      if (orphan) {
        const cleared = await clearMarionetteSession(config.marionettePort);
        if (cleared) {
          await sleep(500);
          await client.open();
        } else {
          throw new Error(`Firefox holds an orphaned BiDi session on port ${config.debugPort}. ` +
            `Marionette cleanup on ${config.marionettePort} did not work; restart Firefox to free it.`);
        }
      } else {
        throw error;
      }
    }
    this.#client = client;
    await this.#applyDownloadConfig(config);
    return client;
  }

  /** Reassert the configured download folder after every new session. */
  async #applyDownloadConfig(config) {
    if (!this.#client?.connected) return;
    try {
      if (config.allowDownloads) {
        // The configured folder is user-chosen, not model-chosen: make sure it
        // exists so the very first save has somewhere to land.
        try { mkdirSync(config.downloadPath, { recursive: true }); } catch (error) {
          this.logger?.warn?.(`[browser-bidi] cannot create download folder ${config.downloadPath}: ${error.message}`);
        }
      }
      const behavior = config.allowDownloads
        ? { type: 'allowed', destinationFolder: config.downloadPath }
        : { type: 'denied' };
      await this.#client.send('browser.setDownloadBehavior', { downloadBehavior: behavior });
      this.#downloadBehavior = { ...behavior, at: Date.now() };
    } catch (error) {
      // Older Firefox builds lack the command; the profile prefs still apply.
      this.logger?.warn?.(`[browser-bidi] download behavior unavailable: ${error.message}`);
    }
  }

  /** Close the session (and optionally the browser process). */
  async close({ browser = false } = {}) {
    if (browser && this.#client?.connected) {
      // An attached instance has no child process to kill; BiDi closes it.
      try { await this.#client.send('browser.close', {}); } catch { /* already gone */ }
    }
    try { await this.#client?.close(); } catch { /* ignore */ }
    this.#client = null;
    if (browser) {
      try { this.#child?.kill(); } catch { /* ignore */ }
      this.#child = null;
      this.#headless = null;
    }
    this.#pages.clear();
    this.#refMeta.clear();
    this.#refDoc.clear();
    return { ok: true, browserClosed: browser };
  }

  #pushActivity(entry) {
    this.#activity.push(entry);
    if (this.#activity.length > ACTIVITY_LIMIT) this.#activity.splice(0, this.#activity.length - ACTIVITY_LIMIT);
  }

  #onEvent({ method, params }) {
    if (method === 'log.entryAdded') {
      const entry = {
        level: params.type === 'console' ? (params.level || 'info') : params.type,
        text: typeof params.text === 'string' ? params.text : JSON.stringify(params.text ?? ''),
        timestamp: params.timestamp ?? Date.now(),
      };
      this.#console.push(entry);
      if (this.#console.length > 500) this.#console.splice(0, this.#console.length - 500);
    } else if (method === 'network.beforeRequestSent') {
      this.#network.push({
        kind: 'request', url: params.request?.url ?? '', method: params.request?.method ?? '',
        context: params.context ?? null, timestamp: params.timestamp ?? Date.now(),
      });
      if (this.#network.length > 800) this.#network.splice(0, this.#network.length - 800);
    } else if (method === 'network.responseCompleted') {
      this.#network.push({
        kind: 'response', url: params.response?.url ?? '', status: params.response?.status ?? null,
        context: params.context ?? null, timestamp: params.timestamp ?? Date.now(),
      });
      if (this.#network.length > 800) this.#network.splice(0, this.#network.length - 800);
    } else if (method === 'browsingContext.userPromptOpened') {
      this.#dialogs.push({
        context: params.context, type: params.type, message: params.message ?? '',
        defaultValue: params.defaultValue ?? '', openedAt: Date.now(),
      });
      if (this.#dialogs.length > 20) this.#dialogs.splice(0, this.#dialogs.length - 20);
      this.#pushActivity({
        kind: 'dialog', pageId: params.context, type: params.type,
        text: params.message ?? '', at: params.timestamp ?? Date.now(),
      });
    } else if (method === 'browsingContext.userPromptClosed') {
      this.#dialogs = this.#dialogs.filter((item) => item.context !== params.context);
      this.#pushActivity({
        kind: 'dialogClosed', pageId: params.context, accepted: Boolean(params.accepted),
        at: params.timestamp ?? Date.now(),
      });
    } else if (method === 'browsingContext.contextCreated') {
      // Child frames also emit contextCreated; only top-level pages are tabs.
      if (!params.parent) {
        this.#pushActivity({
          kind: 'pageCreated', pageId: params.context, url: params.url ?? '', at: params.timestamp ?? Date.now(),
        });
      }
    } else if (method === 'browsingContext.navigationStarted') {
      // Do not update the registry URL here: a download link also starts a
      // navigation, and treating that as a page change would misreport it.
      this.#pushActivity({
        kind: 'navigation', pageId: params.context, url: params.url ?? '',
        at: params.timestamp ?? Date.now(),
      });
    } else if (method === 'browsingContext.load') {
      const page = this.#pages.get(params.context);
      if (page && params.url) page.url = params.url;
      this.#pushActivity({
        kind: 'load', pageId: params.context, url: params.url ?? '',
        at: params.timestamp ?? Date.now(),
      });
    } else if (method === 'browsingContext.downloadWillBegin') {
      const at = params.timestamp ?? Date.now();
      const entry = {
        id: params.download || params.navigation || `download-${at}`,
        pageId: params.context ?? null,
        filename: params.suggestedFilename ?? '',
        url: params.url ?? '',
        status: 'downloading',
        path: null,
        startedAt: at,
        endedAt: 0,
      };
      this.#downloads.push(entry);
      if (this.#downloads.length > DOWNLOAD_LIMIT) this.#downloads.splice(0, this.#downloads.length - DOWNLOAD_LIMIT);
      this.#pushActivity({
        kind: 'downloadStarted', pageId: entry.pageId, url: entry.url,
        text: entry.filename, at,
      });
    } else if (method === 'browsingContext.downloadEnd') {
      const at = params.timestamp ?? Date.now();
      const id = params.download || params.navigation;
      const done = params.status === 'complete' ? 'complete' : 'canceled';
      const entry = this.#downloads.find((item) => item.id === id);
      if (entry) {
        entry.status = done;
        entry.path = params.filepath ?? null;
        entry.endedAt = at;
      } else {
        this.#downloads.push({
          id: id || `download-${at}`, pageId: params.context ?? null, filename: '',
          url: params.url ?? '', status: done, path: params.filepath ?? null,
          startedAt: at, endedAt: at,
        });
        if (this.#downloads.length > DOWNLOAD_LIMIT) this.#downloads.splice(0, this.#downloads.length - DOWNLOAD_LIMIT);
      }
      this.#pushActivity({
        kind: 'downloadFinished', pageId: params.context ?? null,
        url: params.url ?? '', text: params.filepath ?? done, at, status: done,
      });
    } else if (method === 'browsingContext.contextDestroyed') {
      this.#pages.delete(params.context);
      this.#watches.delete(params.context);
      this.#refMeta.delete(params.context);
      this.#refDoc.delete(params.context);
      if (!params.parent) {
        this.#pushActivity({
          kind: 'pageDestroyed', pageId: params.context,
          at: params.timestamp ?? Date.now(),
        });
      }
    }
  }

  /** Refresh the top-level page registry from browsingContext.getTree. */
  async refreshPages() {
    // Without a live session there is nothing to ask; report the empty registry
    // instead of throwing from a null client (autoLaunch may be off).
    if (!this.#client?.connected) return this.listPages();
    const { contexts } = await this.#client.send('browsingContext.getTree', { maxDepth: 0 });
    const seen = new Set();
    for (const context of contexts || []) {
      seen.add(context.context);
      const page = this.#pages.get(context.context) || new PageEntry(context.context);
      page.registry = context;
      if (context.url) page.url = context.url;
      this.#pages.set(context.context, page);
    }
    for (const id of [...this.#pages.keys()]) {
      if (seen.has(id)) continue;
      this.#pages.delete(id);
      this.#refMeta.delete(id);
      this.#refDoc.delete(id);
    }
    await Promise.all([...this.#pages.values()].map(async (page) => {
      if (this.hasPendingDialog(page.id)) return;
      try {
        const raw = await this.evaluateOn(page.id,
          'JSON.stringify({ title: document.title, href: location.href })',
          { awaitPromise: false, track: false });
        const info = JSON.parse(String(raw || '{}'));
        if (typeof info.title === 'string') page.title = info.title;
        if (typeof info.href === 'string' && info.href) page.url = info.href;
      } catch { /* page may be racing navigation */ }
    }));
    return this.listPages();
  }

  listPages() {
    return {
      pages: [...this.#pages.values()].map((page) => ({
        id: page.id, url: page.url, title: page.title,
      })),
      count: this.#pages.size,
    };
  }

  page(pageId) {
    const page = this.peek(pageId);
    this.lastPageId = pageId;
    return page;
  }

  /** Validate a page without marking it as the model's last-touched page. */
  peek(pageId) {
    const page = this.#pages.get(pageId);
    if (!page) {
      throw new Error(`unknown page "${pageId}". Call bidi_list_pages and use its id.`);
    }
    return page;
  }

  async evaluateOn(pageId, expression, { awaitPromise = false, track = true } = {}) {
    await this.ensure();
    if (track) this.page(pageId);
    else this.peek(pageId);
    const payload = await this.#client.send('script.evaluate', {
      expression,
      target: { context: pageId },
      awaitPromise,
      resultOwnership: 'none',
    });
    return this.#remoteValue(payload, expression);
  }

  /**
   * Unwrap a `script.evaluate` result. WebDriver BiDi reports a thrown script
   * (sync or inside an awaited promise) as `{type: "exception"}`; the old code
   * read `.result.value` and silently turned that into null, which hid real
   * errors from the model. Legacy Firefox responses without `type` still work.
   */
  #remoteValue(payload, expression) {
    if (payload?.type === 'exception') {
      const details = payload.exceptionDetails || {};
      const raw = details.exception || {};
      const text = details.text
        || raw.value?.message
        || raw.description
        || 'script threw an exception';
      const frames = details.stackTrace?.callFrames || [];
      const stack = frames
        .map((frame) => `  at ${frame.functionName || '<anonymous>'} `
          + `(${frame.url || '<page>'}:${Number(frame.lineNumber) + 1}:${Number(frame.columnNumber) + 1})`)
        .join('\n');
      const snippet = String(expression || '').replace(/\s+/g, ' ').slice(0, 160);
      throw new Error(`script exception: ${text}`
        + (stack ? `\n${stack}` : '')
        + `\n  expression: ${snippet}${String(expression || '').length > 160 ? '…' : ''}`);
    }
    const result = payload?.result;
    // `awaitPromise: false` on a promise expression yields {type: "promise"}:
    // there is no value to return, and its later rejection cannot be observed.
    // The eval tool awaits by default, so this only affects explicit opt-out.
    if (result?.type === 'promise') return undefined;
    return result?.value;
  }

  async newPage({ url, newWindow = false, wait = 'complete' }) {
    await this.ensure();
    let context;
    if (newWindow) {
      try {
        ({ context } = await this.#client.send('browsingContext.create', { type: 'window' }));
      } catch {
        ({ context } = await this.#client.send('browsingContext.create', { type: 'tab' }));
      }
    } else {
      ({ context } = await this.#client.send('browsingContext.create', { type: 'tab' }));
    }
    this.#pages.set(context, new PageEntry(context));
    if (url) await this.navigate(context, { url, wait });
    else await this.refreshPages();
    return { pageId: context, ...this.listPages().pages.find((page) => page.id === context) };
  }

  async navigate(pageId, { url, direction, wait = 'complete' }) {
    await this.ensure();
    this.page(pageId);
    if (direction) {
      await this.#client.send('browsingContext.traverseHistory', { context: pageId, delta: direction === 'back' ? -1 : 1 });
    } else {
      if (!url) throw new Error('navigate needs url or direction');
      await this.#client.send('browsingContext.navigate', { context: pageId, url, wait });
    }
    // Navigating (or traversing history) replaces the document; refs and their
    // descriptors refer to the previous one.
    this.#refMeta.delete(pageId);
    this.#refDoc.delete(pageId);
    await sleep(80);
    const page = this.#pages.get(pageId);
    if (page) {
      try { page.title = String(await this.evaluateOn(pageId, titleExpression()) ?? ''); } catch { /* ignore */ }
      try { page.url = String(await this.evaluateOn(pageId, 'location.href') ?? page.url); } catch { /* ignore */ }
    }
    return { pageId, url: page?.url ?? url ?? '', title: page?.title ?? '' };
  }

  async reload(pageId, { wait = 'complete', ignoreCache = false } = {}) {
    await this.ensure();
    this.page(pageId);
    try {
      await this.#client.send('browsingContext.reload', { context: pageId, wait, ignoreCache });
    } catch {
      // Older BiDi builds lack browsingContext.reload; location.reload works
      // everywhere but cannot wait for the load here.
      await this.evaluateOn(pageId, 'location.reload()');
    }
    this.#refMeta.delete(pageId);
    this.#refDoc.delete(pageId);
    await sleep(80);
    const page = this.#pages.get(pageId);
    if (page) {
      try { page.title = String(await this.evaluateOn(pageId, titleExpression()) ?? ''); } catch { /* ignore */ }
      try { page.url = String(await this.evaluateOn(pageId, 'location.href') ?? page.url); } catch { /* ignore */ }
    }
    return { pageId, url: page?.url ?? '', title: page?.title ?? '', reloaded: true };
  }

  async closePage(pageId) {
    await this.ensure();
    this.page(pageId);
    await this.#client.send('browsingContext.close', { context: pageId });
    this.#pages.delete(pageId);
    this.#refMeta.delete(pageId);
    this.#refDoc.delete(pageId);
    return { closed: pageId };
  }

  async snapshot({ pageId, maxLines = 400, scope }) {
    const raw = await this.evaluateOn(pageId, snapshotExpression(maxLines, scope || ''), { awaitPromise: false });
    let parsed = { lines: [], count: 0, truncated: false };
    try { parsed = JSON.parse(String(raw)); } catch { /* empty tree */ }
    this.#rememberPage(pageId, parsed);
    const { refs, doc, ...rest } = parsed;
    this.#rememberRefs(pageId, doc, refs);
    return { pageId, ...rest };
  }

  async text({ pageId, maxChars = 20000, includeHidden = false, format = 'markdown' }) {
    const selected = format === 'text' ? 'text' : 'markdown';
    const raw = String(await this.evaluateOn(pageId, textExpression(maxChars, { includeHidden, format: selected })) ?? '');
    let parsed = { url: '', title: '', text: raw };
    try { parsed = JSON.parse(raw); } catch { /* pre-JSON payload */ }
    this.#rememberPage(pageId, parsed);
    const value = String(parsed.text ?? '');
    const totalChars = Number.isFinite(Number(parsed.totalChars)) ? Number(parsed.totalChars) : value.length;
    return {
      pageId, text: value, chars: value.length, url: parsed.url ?? '', title: parsed.title ?? '',
      source: parsed.source ?? (selected === 'markdown' ? 'markdown' : 'innerText'),
      format: parsed.format ?? selected,
      includeHidden: Boolean(includeHidden),
      ...(parsed.truncated || totalChars > value.length ? { totalChars, truncated: true } : {}),
    };
  }

  /** Keep the page registry's URL/title current from a page read. */
  #rememberPage(pageId, parsed) {
    const page = this.#pages.get(pageId);
    if (!page) return;
    if (typeof parsed.url === 'string' && parsed.url) page.url = parsed.url;
    if (typeof parsed.title === 'string') page.title = parsed.title;
  }

  /** Cache ref descriptors so a uid can be re-found after a later snapshot. */
  #rememberRefs(pageId, doc, entries) {
    if (doc) this.#refDoc.set(pageId, String(doc));
    if (!entries) return;
    let map = this.#refMeta.get(pageId);
    if (!map) {
      map = new Map();
      this.#refMeta.set(pageId, map);
    }
    for (const [uid, meta] of Object.entries(entries)) {
      if (!meta) continue;
      map.set(uid, {
        role: meta.role || '',
        name: meta.name || '',
        tag: meta.tag || '',
        selector: meta.selector || '',
        rect: meta.rect || null,
        doc: String(doc || meta.doc || ''),
      });
    }
    // Old uids stay valid for re-finding; cap the cache so long sessions do
    // not grow it without bound.
    if (map.size > 4000) {
      const drop = map.size - 4000;
      let index = 0;
      for (const key of map.keys()) {
        if (index >= drop) break;
        map.delete(key);
        index += 1;
      }
    }
  }

  #docFor(pageId, uid) {
    const meta = uid ? this.#refMeta.get(pageId)?.get(uid) : null;
    return String(meta?.doc || this.#refDoc.get(pageId) || '');
  }

  async find({ pageId, query, text, role, selector, limit = 10 }) {
    const needle = String(text || query || '');
    if (!needle && !selector && !role) {
      throw new Error('find needs text (or query), a CSS selector, or a role');
    }
    const raw = await this.evaluateOn(pageId, findExpression({ text: needle, role, selector, limit }));
    let parsed;
    try { parsed = JSON.parse(String(raw)); } catch { parsed = { matches: [] }; }
    if (parsed.error) throw new Error(`find failed: ${parsed.error}`);
    const roundRect = (rect) => rect ? {
      x: Math.round(Number(rect.x) || 0), y: Math.round(Number(rect.y) || 0),
      width: Math.round(Number(rect.width) || 0), height: Math.round(Number(rect.height) || 0),
    } : rect;
    const matches = (Array.isArray(parsed.matches) ? parsed.matches : []).map((match) => ({
      uid: match.uid, role: match.role, name: match.name, tag: match.tag,
      selector: match.selector, rect: roundRect(match.rect), text: match.text,
    }));
    const entries = {};
    for (const match of matches) {
      entries[match.uid] = {
        role: match.role, name: match.name, tag: match.tag, selector: match.selector, rect: match.rect,
      };
    }
    this.#rememberRefs(pageId, parsed.doc, entries);
    return { pageId, matches, count: matches.length };
  }

  /**
   * Resolve an action target from a uid, a CSS selector or visible text.
   * A detached ref is relocated in the page; a uid whose page-side ref is gone
   * (a later snapshot replaced the store) is re-found from the host-side
   * descriptor cache. `document-changed` is never re-found: that is a different
   * document, not a re-render.
   */
  async locate({
    pageId, uid, selector, text, role, index = 0, needVisible = true,
    expectName = '', expectRole = '',
  }) {
    this.#locateStats.attempts += 1;
    const doc = this.#docFor(pageId, uid);
    const raw = await this.evaluateOn(pageId, locateExpression({
      uid, selector, text, role, index, needVisible, doc, expectName, expectRole,
    }));
    let result;
    try { result = JSON.parse(String(raw)); } catch { result = null; }
    if (result?.ok) {
      this.#locateStats[result.via === 'relocated' ? 'relocated' : 'hit'] += 1;
      const previous = uid ? this.#refMeta.get(pageId)?.get(uid) : null;
      this.#rememberRefs(pageId, result.doc, {
        [result.uid]: {
          role: result.role, name: result.name, tag: result.tag,
          selector: previous?.selector || '', rect: result.rect,
        },
      });
      return {
        ...result,
        relocated: result.via === 'relocated',
        requestedUid: uid || null,
      };
    }

    if (uid && result?.reason !== 'document-changed' && result?.reason !== 'expect-mismatch') {
      const meta = this.#refMeta.get(pageId)?.get(uid);
      if (meta) {
        const recovered = await this.#recoverRef(pageId, meta, { index, needVisible, expectName, expectRole });
        if (recovered) return { ...recovered, requestedUid: uid, relocated: true };
      }
    }
    this.#locateStats.failed += 1;
    throw this.#locateError({ uid, selector, text, role }, result);
  }

  /**
   * Re-find a uid the page no longer holds. The descriptor retries stay the
   * default; when several elements match the descriptor, a decision model may
   * pick one. A `document-changed` ref never reaches here: that is another
   * document, not a re-render, and guessing would click an unrelated element.
   */
  async #recoverRef(pageId, meta, { index, needVisible, expectName, expectRole }) {
    const attempts = [];
    if (meta.name) attempts.push({ text: meta.name, role: meta.role || '' });
    if (meta.selector) attempts.push({ selector: meta.selector });
    const canJudge = this.judge?.enabled?.() === true;
    for (const attempt of attempts) {
      this.#locateStats.retried += 1;
      if (canJudge) {
        let candidates = [];
        try { candidates = (await this.find({ pageId, ...attempt, limit: 8 })).matches; } catch { candidates = []; }
        if (candidates.length > 1) {
          const picked = await relocate(this.judge, { target: meta, candidates });
          if (picked) {
            this.#locateStats.judged += 1;
            const judgedRaw = await this.evaluateOn(pageId, locateExpression({
              uid: picked.uid, needVisible, doc: this.#docFor(pageId, picked.uid),
              expectName, expectRole,
            }));
            let judged;
            try { judged = JSON.parse(String(judgedRaw)); } catch { judged = null; }
            if (judged?.ok) {
              this.#locateStats.judgedHit += 1;
              this.#rememberRefs(pageId, judged.doc, {
                [judged.uid]: {
                  role: judged.role, name: judged.name, tag: judged.tag,
                  selector: meta.selector || '', rect: judged.rect,
                },
              });
              return judged;
            }
          }
        }
      }
      const retryRaw = await this.evaluateOn(pageId, locateExpression({
        ...attempt, index, needVisible, doc: this.#refDoc.get(pageId) || '',
        expectName, expectRole,
      }));
      let retried;
      try { retried = JSON.parse(String(retryRaw)); } catch { retried = null; }
      if (retried?.ok) {
        this.#rememberRefs(pageId, retried.doc, {
          [retried.uid]: {
            role: retried.role, name: retried.name, tag: retried.tag,
            selector: meta.selector || '', rect: retried.rect,
          },
        });
        return retried;
      }
    }
    return null;
  }

  #locateError(request, result) {
    const reason = result?.reason || 'not-found';
    const meta = result?.meta || null;
    const label = request.uid ? `ref "${request.uid}"`
      : request.selector ? `selector "${request.selector}"`
        : `text "${request.text || ''}"`;
    let message;
    if (reason === 'document-changed') {
      message = `${label} belongs to a previous page document (navigation or reload); `
        + 'the page changed, so run bidi_snapshot and use the new refs.';
    } else if (reason === 'ref-detached') {
      message = `stale ref "${request.uid}": the element was replaced by a re-render `
        + 'and no equivalent element was found. Pass selector/text, or run bidi_snapshot again.';
    } else if (reason === 'ref-unknown') {
      message = `stale ref "${request.uid}": it is not in the current snapshot store. `
        + 'Run bidi_snapshot again, or pass selector/text.';
    } else if (reason === 'not-visible') {
      const diag = result.diagnostics || {};
      const covered = diag.covered
        ? `; covered by <${String(diag.covered.tag || '').toLowerCase()}> "${diag.covered.name || ''}"`
        : '';
      message = `${label} is not visible (display: ${diag.display}; visibility: ${diag.visibility}; `
        + `opacity: ${diag.opacity}${covered}). Scroll it into view or expand its container, then retry.`;
    } else if (reason === 'bad-selector') {
      message = `invalid CSS selector "${request.selector}": ${result.message || 'querySelector threw'}`;
    } else if (reason === 'expect-mismatch') {
      const expected = result.expected || {};
      const actual = result.actual || {};
      message = `target mismatch: expected ${expected.role ? `role "${expected.role}" ` : ''}`
        + `${expected.name ? `name containing "${expected.name}"` : ''}, `
        + `got ${actual.role || 'element'} "${actual.name || ''}". Refusing to act.`;
    } else {
      message = `no element matched ${label}${request.role ? ` with role "${request.role}"` : ''}. `
        + 'Use bidi_find to inspect candidates, or bidi_snapshot for the current refs.';
    }
    if (meta?.name && reason !== 'not-visible') {
      message += ` Known target: ${meta.role || 'element'} "${meta.name}".`;
    }
    return new Error(message);
  }

  /** Backwards-compatible alias for callers that only pass a uid. */
  async resolve(pageId, uid) {
    return this.locate({ pageId, uid });
  }

  /** Give a freshly created tab or window time to commit and become evaluable. */
  async #settleNewPage(pageId, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    let page = null;
    for (;;) {
      await this.refreshPages().catch(() => {});
      page = this.#pages.get(pageId) || null;
      try {
        const raw = await this.evaluateOn(pageId,
          'JSON.stringify({ ready: document.readyState, href: location.href, title: document.title, '
          + 'hasContent: Boolean(document.body && document.body.childNodes.length > 0) })',
          { awaitPromise: false, track: false });
        const info = JSON.parse(String(raw || '{}'));
        if (page) {
          if (typeof info.href === 'string' && info.href) page.url = info.href;
          if (typeof info.title === 'string') page.title = info.title;
          const ready = info.ready === 'complete' || info.ready === 'interactive';
          const navigatedOrFilled = (page.url && page.url !== 'about:blank')
            || info.href !== 'about:blank' || Boolean(info.title) || Boolean(info.hasContent);
          if (ready && navigatedOrFilled) {
            try { await this.waitStable({ pageId, quietMs: 100, timeoutMs: 400 }); } catch { /* best effort */ }
            return page;
          }
        }
      } catch { /* the new window may still be initializing */ }
      if (Date.now() >= deadline) return page;
      await sleep(80);
    }
  }

  /**
   * Wait briefly after an action for a same-page navigation or a new top-level
   * page. A navigation is a blocking change: callers must not keep acting on
   * the old document. A dialog is returned immediately because the page is
   * paused and further script evaluation would hang.
   */
  async waitForNavigation({ pageId, since = Date.now(), minWaitMs = 120, timeoutMs = 900 } = {}) {
    const started = Date.now();
    const initialUrl = this.#pages.get(pageId)?.url || '';
    let navigationSeen = false;
    let lastError = null;
    for (;;) {
      const elapsed = Date.now() - started;
      const events = this.#activity.filter((item) => item.at > since);
      const dialog = events.find((item) => item.kind === 'dialog'
        && (!item.pageId || item.pageId === pageId));
      if (dialog) {
        return {
          navigated: false, dialog: { type: dialog.type, text: dialog.text || '' },
          waitedMs: Date.now() - started,
        };
      }
      const created = events.find((item) => item.kind === 'pageCreated');
      if (created) {
        const page = await this.#settleNewPage(created.pageId);
        return {
          navigated: true, newPageId: created.pageId, samePage: false,
          url: page?.url ?? created.url ?? '', title: page?.title ?? '',
          waitedMs: Date.now() - started,
        };
      }
      if (events.some((item) => item.kind === 'navigation' && item.pageId === pageId)) navigationSeen = true;
      // Cheap path: no navigation event yet. Only probe location.href once the
      // minimum wait has elapsed, instead of a round-trip on every loop.
      if (!navigationSeen && elapsed < minWaitMs) {
        await sleep(40);
        continue;
      }
      let currentUrl = initialUrl;
      // A script.evaluate can hang behind a modal; race it with a short probe.
      const probe = await Promise.race([
        this.evaluateOn(pageId, 'location.href').catch((error) => {
          lastError = String(error.message || error);
          return null;
        }),
        sleep(200).then(() => null),
      ]);
      if (probe !== null) currentUrl = String(probe || initialUrl);
      if (currentUrl && currentUrl !== initialUrl) {
        await this.refreshPages().catch(() => {});
        const page = this.#pages.get(pageId);
        return {
          navigated: true, samePage: true, pageId,
          url: page?.url ?? currentUrl, title: page?.title ?? '',
          waitedMs: Date.now() - started,
        };
      }
      if (!navigationSeen && elapsed >= minWaitMs) {
        return { navigated: false, waitedMs: Date.now() - started };
      }
      if (elapsed >= timeoutMs) {
        if (!navigationSeen) return { navigated: false, waitedMs: elapsed };
        await this.refreshPages().catch(() => {});
        const page = this.#pages.get(pageId);
        return {
          navigated: true, samePage: true, pageId,
          url: page?.url ?? initialUrl, title: page?.title ?? '',
          waitedMs: elapsed, timedOut: true, error: lastError,
        };
      }
      await sleep(40);
    }
  }

  /**
   * Send an input action batch but return as soon as it opens a native dialog.
   * The pending input command settles once the dialog is handled; waiting for
   * it here would time out while the prompt is still open.
   */
  async #sendInput(pageId, actions) {
    let listener;
    const client = this.#client;
    const opened = new Promise((resolve) => {
      listener = (event) => {
        if (event?.method === 'browsingContext.userPromptOpened'
          && event.params?.context === pageId) resolve(event.params);
      };
      client.on('event', listener);
    });
    const request = client.send('input.performActions', { context: pageId, actions });
    request.catch(() => {});
    try {
      return await Promise.race([
        request.then((value) => ({ done: true, value })),
        opened.then((params) => ({ done: false, dialog: params })),
      ]);
    } finally {
      client.off('event', listener);
    }
  }

  async click({
    pageId, uid, selector, text, role, index = 0, x, y,
    button = 'left', clickCount = 1, delayMs = 40, pointer = 'mouse',
    waitAfter = 'none', quietMs = 200,
    waitForNavigation = true, navigationTimeoutMs = 900,
    expectName = '', expectRole = '',
  } = {}) {
    const usePoint = Number.isFinite(Number(x)) && Number.isFinite(Number(y));
    let target = null;
    let px;
    let py;
    if (usePoint) {
      px = Number(x);
      py = Number(y);
    } else {
      if (!uid && !selector && !text && !role) {
        throw new Error('click needs uid, selector, text/role, or x/y coordinates');
      }
      target = await this.locate({
        pageId, uid, selector, text, role, index, expectName, expectRole,
      });
      px = target.rect.x + target.rect.width / 2;
      py = target.rect.y + target.rect.height / 2;
    }
    const pointerType = pointer === 'touch' ? 'touch' : 'mouse';
    const buttonCode = button === 'right' ? 2 : button === 'middle' ? 1 : 0;
    const count = Math.max(1, Math.min(3, Number(clickCount) || 1));
    const delay = Math.max(0, Math.min(1000, Number(delayMs) || 0));
    const actions = [
      { type: 'pointerMove', x: px, y: py, origin: 'viewport', duration: 0 },
      { type: 'pause', duration: 20 },
    ];
    for (let indexStep = 0; indexStep < count; indexStep += 1) {
      actions.push({ type: 'pointerDown', button: buttonCode });
      actions.push({ type: 'pause', duration: delay });
      actions.push({ type: 'pointerUp', button: buttonCode });
      if (indexStep < count - 1) actions.push({ type: 'pause', duration: 30 });
    }
    const navigationSince = Date.now();
    await this.#sendInput(pageId, [{
      type: 'pointer',
      id: pointerType === 'touch' ? 'touch' : 'mouse',
      parameters: { pointerType },
      actions,
    }]);
    await sleep(40);
    const navigation = waitForNavigation !== false
      ? await this.waitForNavigation({ pageId, since: navigationSince, timeoutMs: navigationTimeoutMs })
      : null;
    if (!navigation?.navigated && (waitAfter === 'stable' || waitAfter === true)) {
      await this.waitStable({ pageId, quietMs, timeoutMs: 1200 });
    }
    return {
      clicked: true, pageId, uid: target?.uid ?? null, x: px, y: py,
      tag: target?.tag ?? null, pointer: pointerType,
      relocated: Boolean(target?.relocated), via: usePoint ? 'coords' : (target?.via ?? 'unknown'),
      ...(navigation ? { navigation } : {}),
    };
  }

  async fill({
    pageId, uid, selector, text, role, index = 0, value,
    waitAfter = 'none', quietMs = 200,
    expectName = '', expectRole = '',
  } = {}) {
    const content = String(value ?? '');
    if (!uid && !selector && !text && !role) {
      throw new Error('fill needs uid, selector or text to identify the field');
    }
    const target = await this.locate({
      pageId, uid, selector, text, role, index, expectName, expectRole,
    });
    const doc = this.#refDoc.get(pageId) || '';
    const focusedRaw = await this.evaluateOn(pageId, focusExpression(target.uid, doc));
    let focused;
    try { focused = JSON.parse(String(focusedRaw)); } catch { focused = null; }
    if (!focused?.ok) {
      throw new Error(`could not focus ref "${target.uid}" (${focused?.reason || 'focus failed'})`);
    }
    if (content.length <= 200) {
      // Select existing content first, so fill replaces instead of appending.
      await this.#sendInput(pageId, [{
        type: 'key', id: 'keyboard',
        actions: [
          { type: 'keyDown', value: KEY_SPECIAL.ctrl },
          { type: 'keyDown', value: 'a' },
          { type: 'keyUp', value: 'a' },
          { type: 'keyUp', value: KEY_SPECIAL.ctrl },
        ],
      }]);
      const keys = [];
      for (const char of content) keys.push({ type: 'keyDown', value: char }, { type: 'keyUp', value: char });
      await this.#sendInput(pageId, [{ type: 'key', id: 'keyboard', actions: keys }]);
    } else {
      const setRaw = await this.evaluateOn(pageId, setValueExpression(target.uid, content, doc));
      let setResult;
      try { setResult = JSON.parse(String(setRaw)); } catch { setResult = null; }
      if (!setResult?.ok) throw new Error(`could not set the value of ref "${target.uid}"`);
    }
    await sleep(40);
    if (waitAfter === 'stable' || waitAfter === true) {
      await this.waitStable({ pageId, quietMs, timeoutMs: 1200 });
    }
    // Typing can silently fail: a masked field reformats the text, a controlled
    // component resets it, a readonly field ignores the keys. Read the field
    // back so the caller sees what actually landed instead of assuming it did.
    const readBack = await this.#readValue(pageId, target.uid);
    return {
      filled: true, pageId, uid: target.uid, length: content.length,
      relocated: Boolean(target.relocated), contentEditable: Boolean(focused.contentEditable),
      ...(readBack === null ? {} : { value: readBack, valueMatches: readBack === content }),
    };
  }

  /** What a ref actually holds; null when the ref is gone. */
  async #readValue(pageId, uid) {
    try {
      const raw = await this.evaluateOn(pageId, valueExpression(uid), { track: false });
      const parsed = JSON.parse(String(raw || 'null'));
      return parsed?.ok ? String(parsed.value ?? '') : null;
    } catch {
      return null;
    }
  }

  async #keyActions(pageId, downKeys, upKeys) {
    const actions = [
      ...downKeys.map((value) => ({ type: 'keyDown', value })),
      ...upKeys.map((value) => ({ type: 'keyUp', value })),
    ];
    await this.#sendInput(pageId, [{ type: 'key', id: 'keyboard', actions }]);
  }

  async press({ pageId, key, uid, selector, text, role, index = 0, expectName = '', expectRole = '' }) {
    let target = null;
    if (uid || selector || text || role) {
      target = await this.locate({
        pageId, uid, selector, text, role, index, expectName, expectRole,
      });
      const raw = await this.evaluateOn(pageId, focusExpression(target.uid, this.#refDoc.get(pageId) || ''));
      let focused;
      try { focused = JSON.parse(String(raw)); } catch { focused = null; }
      if (!focused?.ok) throw new Error(`could not focus ref "${target.uid}" (${focused?.reason || 'focus failed'})`);
    }
    const parts = String(key || '').split('+').map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) throw new Error('press needs a key');
    const modifiers = parts.slice(0, -1).map((part) => KEY_SPECIAL[part.toLowerCase()]).filter(Boolean);
    const last = parts[parts.length - 1];
    const value = KEY_SPECIAL[last.toLowerCase()] ?? last;
    await this.#keyActions(pageId, [...modifiers, value], [...modifiers].reverse());
    await sleep(40);
    return {
      pressed: true, pageId, key: String(key),
      uid: target?.uid ?? null, relocated: Boolean(target?.relocated),
    };
  }

  async hover({
    pageId, uid, selector, text, role, index = 0, x, y,
    expectName = '', expectRole = '',
  }) {
    const usePoint = Number.isFinite(Number(x)) && Number.isFinite(Number(y));
    let target = null;
    let px;
    let py;
    if (usePoint) {
      px = Number(x);
      py = Number(y);
    } else {
      if (!uid && !selector && !text && !role) {
        throw new Error('hover needs uid, selector, text/role, or x/y coordinates');
      }
      target = await this.locate({
        pageId, uid, selector, text, role, index, expectName, expectRole,
      });
      px = target.rect.x + target.rect.width / 2;
      py = target.rect.y + target.rect.height / 2;
    }
    await this.#sendInput(pageId, [{
      type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerMove', x: px, y: py, origin: 'viewport' }],
    }]);
    return {
      hovered: true, pageId, uid: target?.uid ?? null, x: px, y: py,
      relocated: Boolean(target?.relocated),
    };
  }

  async scroll({ pageId, dx = 0, dy = 0, pages = 0, uid, selector, text, role } = {}) {
    const raw = await this.evaluateOn(pageId, scrollExpression({ uid, selector, text, role, dx, dy, pages }));
    let parsed;
    try { parsed = JSON.parse(String(raw)); } catch { parsed = { scrolled: true }; }
    if (parsed.error) {
      throw new Error(parsed.error === 'bad-selector'
        ? `invalid CSS selector "${selector}": ${parsed.message || 'querySelector threw'}`
        : `stale ref "${uid}": not in the current snapshot store; pass selector/text or run bidi_snapshot.`);
    }
    if (parsed.uid) {
      // Keep the descriptor captured by the snapshot/locate call; scrolling
      // only needs to refresh the document association.
      if (parsed.doc) this.#refDoc.set(pageId, parsed.doc);
      if (!this.#refMeta.get(pageId)?.has(parsed.uid)) {
        this.#rememberRefs(pageId, parsed.doc, {
          [parsed.uid]: { role: '', name: '', tag: '', selector: '', rect: null },
        });
      }
    } else if (parsed.doc) {
      this.#refDoc.set(pageId, parsed.doc);
    }
    return {
      pageId, dx: Number(dx) || 0, dy: Number(dy) || 0, pages: Number(pages) || 0,
      ...parsed,
    };
  }

  /** Wheel scroll at a viewport point (the sidebar panel's takeover path). */
  async wheel({ pageId, x = 0, y = 0, dx = 0, dy = 0 } = {}) {
    await this.ensure();
    this.page(pageId);
    const px = Math.max(0, Number(x) || 0);
    const py = Math.max(0, Number(y) || 0);
    await this.#sendInput(pageId, [{
      type: 'wheel', id: 'wheel',
      actions: [{
        type: 'scroll', x: px, y: py, origin: 'viewport',
        deltaX: Number(dx) || 0, deltaY: Number(dy) || 0,
      }],
    }]);
    return { wheeled: true, pageId, x: px, y: py, dx: Number(dx) || 0, dy: Number(dy) || 0 };
  }

  /** Type text into whatever currently has focus (human takeover typing). */
  async typeText({ pageId, text } = {}) {
    await this.ensure();
    this.page(pageId);
    const value = String(text ?? '');
    if (!value) return { typed: 0, pageId };
    const actions = [];
    for (const char of value) {
      if (char === '\n') {
        actions.push({ type: 'keyDown', value: '\uE007' }, { type: 'keyUp', value: '\uE007' });
      } else if (char === '\t') {
        actions.push({ type: 'keyDown', value: '\uE004' }, { type: 'keyUp', value: '\uE004' });
      } else {
        actions.push({ type: 'keyDown', value: char }, { type: 'keyUp', value: char });
      }
    }
    await this.#sendInput(pageId, [{ type: 'key', id: 'keyboard', actions }]);
    return { typed: value.length, pageId };
  }

  async evaluate({ pageId, expression, awaitPromise = true }) {
    if (!this.getConfig().allowScript) throw new Error('script execution is disabled (allowScript=false)');
    const value = await this.evaluateOn(pageId, String(expression), { awaitPromise });
    return { pageId, value: value === undefined ? null : value };
  }

  async waitFor({ pageId, text, selector, gone = false, timeoutMs = 5000, ms, stable, quietMs = 200, signal } = {}) {
    if (ms !== undefined && ms !== null) {
      const delay = Math.max(0, Math.min(60000, Number(ms) || 0));
      signal?.throwIfAborted?.();
      await sleep(delay);
      return { pageId, delayed: true, waitedMs: delay };
    }
    if (stable) return this.waitStable({ pageId, quietMs, timeoutMs, selector });
    if (text === undefined && selector === undefined) {
      throw new Error('wait needs text, selector, ms (a plain delay) or stable (DOM quiet)');
    }
    const started = Date.now();
    const expression = waitExpression({ text, selector, gone });
    while (Date.now() - started < timeoutMs) {
      signal?.throwIfAborted?.();
      const ok = await this.evaluateOn(pageId, expression, { awaitPromise: true });
      if (ok === true) return { pageId, matched: true, waitedMs: Date.now() - started };
      await sleep(120);
    }
    throw new Error(`waitFor timed out after ${timeoutMs}ms (${selector || text || 'condition'})`);
  }

  /** Wait until the DOM has been quiet for `quietMs` (MutationObserver). */
  async waitStable({ pageId, quietMs = 200, timeoutMs = 3000, selector } = {}) {
    const started = Date.now();
    const raw = await this.evaluateOn(
      pageId,
      stabilityExpression({ quietMs, timeoutMs, selector }),
      { awaitPromise: true },
    );
    let parsed;
    try { parsed = JSON.parse(String(raw)); } catch { parsed = { stable: false }; }
    return { pageId, ...parsed, waitedMs: parsed.waitedMs ?? Date.now() - started };
  }

  /** Evaluate one text/selector condition immediately (used by web_act assert). */
  async checkCondition({ pageId, text, selector, gone = false, urlContains } = {}) {
    if (urlContains) {
      const url = String(await this.evaluateOn(pageId, 'location.href') ?? '');
      return { ok: url.includes(String(urlContains)), url, contains: String(urlContains) };
    }
    const ok = await this.evaluateOn(pageId, waitExpression({ text, selector, gone }), { awaitPromise: true });
    return { ok: ok === true, text, selector, gone };
  }

  async select({
    pageId, uid, selector, text, role, index = 0, value, label, optionIndex,
    expectName = '', expectRole = '',
  } = {}) {
    const target = await this.locate({
      pageId, uid, selector, text, role, index, expectName, expectRole,
    });
    const raw = await this.evaluateOn(pageId, selectExpression(target.uid, { value, label, index: optionIndex }));
    let parsed;
    try { parsed = JSON.parse(String(raw)); } catch { parsed = null; }
    if (!parsed?.ok) {
      const options = parsed?.options?.map((item) => `${item.value}=${item.text}`).join(', ') || '';
      throw new Error(`select failed on ref "${target.uid}": ${parsed?.reason || 'unknown'}${
        options ? `; options: ${options}` : ''}`);
    }
    return { pageId, uid: target.uid, value: parsed.value, text: parsed.text };
  }

  async check({
    pageId, uid, selector, text, role, index = 0, checked = true,
    expectName = '', expectRole = '',
  } = {}) {
    const target = await this.locate({
      pageId, uid, selector, text, role, index, expectName, expectRole,
    });
    const current = await this.evaluateOn(
      pageId,
      `(() => { const s = window.__dshBidiRefs; const el = s && s.els.get(${JSON.stringify(target.uid)}); return el ? Boolean(el.checked) : null; })()`,
    );
    if (current === null || current === undefined) {
      throw new Error(`ref "${target.uid}" has no checked state`);
    }
    const changed = Boolean(current) !== Boolean(checked);
    if (changed) await this.click({ pageId, uid: target.uid, waitAfter: 'stable' });
    return { pageId, uid: target.uid, checked: Boolean(checked), previous: Boolean(current), changed };
  }

  /** Compact page state: focus, dialogs, loading, overlays, scroll, readiness. */
  async state({ pageId } = {}) {
    const raw = await this.evaluateOn(pageId, stateExpression());
    let parsed;
    try { parsed = JSON.parse(String(raw)); } catch { parsed = {}; }
    this.#rememberPage(pageId, parsed);
    const roundRect = (rect) => rect ? {
      x: Math.round(Number(rect.x) || 0), y: Math.round(Number(rect.y) || 0),
      width: Math.round(Number(rect.width) || 0), height: Math.round(Number(rect.height) || 0),
    } : rect;
    if (parsed.focus?.rect) parsed.focus.rect = roundRect(parsed.focus.rect);
    if (parsed.topElement?.rect) parsed.topElement.rect = roundRect(parsed.topElement.rect);
    return { pageId, ...parsed };
  }

  /**
   * Self-check: port, session, a live round-trip per page, pending dialogs and
   * download state, with hints for whatever is wrong.
   */
  async doctor() {
    const config = this.getConfig();
    const checks = [];
    const add = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail });
    add('debug port', await isPortOpen(config.debugPort), `127.0.0.1:${config.debugPort}`);
    add('BiDi session', this.connected);
    let pages = [];
    if (this.connected) {
      try {
        pages = (await this.refreshPages()).pages;
        add('page tree', true, `${pages.length} top-level page(s)`);
      } catch (error) {
        add('page tree', false, error.message);
      }
      for (const page of pages.slice(0, 3)) {
        if (this.hasPendingDialog(page.id)) {
          add(`page ${page.id}`, true, 'pending dialog; skipped round-trip');
          continue;
        }
        if (/^(about|chrome|resource):/i.test(String(page.url || ''))) {
          add(`page ${page.id}`, true, `skipped browser-internal page · ${page.url}`);
          continue;
        }
        const started = Date.now();
        try {
          const value = await this.evaluateOn(page.id, '1+1');
          add(`page ${page.id}`, value === 2, `${Date.now() - started}ms · ${page.url || 'about:blank'}`);
        } catch (error) {
          const message = String(error.message || error);
          // Privileged browser pages reject script.evaluate; that is not a
          // fault in the page the agent is driving.
          add(`page ${page.id}`, /unsupported operation/i.test(message), `${message} · ${page.url || ''}`);
        }
      }
    }
    add('dialogs', this.#dialogs.length === 0, this.#dialogs.length
      ? `${this.#dialogs.length} pending; run bidi_dialog` : 'none pending');
    add('downloads', true, this.#downloadBehavior
      ? (this.#downloadBehavior.type === 'allowed' ? `allowed → ${this.#downloadBehavior.destinationFolder}` : 'denied')
      : 'browser default');
    const hints = [];
    if (!this.connected) hints.push('Run bidi_launch to start Firefox (or check firefoxPath / debugPort).');
    else if (pages.length === 0) hints.push('No page is open; call bidi_open_page.');
    if (this.#dialogs.length) hints.push('A dialog is blocking the page: bidi_dialog accept=true.');
    const failed = checks.filter((check) => !check.ok);
    if (failed.length) hints.push(`Failed checks: ${failed.map((check) => check.name).join(', ')}.`);
    return {
      ok: failed.length === 0, checks, hints,
      status: this.status(),
      config: {
        firefoxPath: config.firefoxPath, profilePath: config.profilePath,
        headless: config.headless, autoLaunch: config.autoLaunch,
      },
    };
  }

  async screenshot({
    pageId, fullPage = false, uid, selector, text, role, index = 0, saveTo,
    format = 'png', quality, scale, waitStable: waitForStable = true, quietMs = 120,
    clip, clipX, clipY, clipWidth, clipHeight, force = false, maxWidth, maxHeight,
    expectName = '', expectRole = '',
  } = {}) {
    await this.ensure();
    this.page(pageId);
    if (waitForStable) await this.waitStable({ pageId, quietMs, timeoutMs: 1200 });
    let clipBox = null;
    let restoreViewport = null;
    if (uid || selector || text) {
      const target = await this.locate({
        pageId, uid, selector, text, role, index, expectName, expectRole,
      });
      clipBox = {
        type: 'box',
        x: Math.max(0, target.rect.x - 4),
        y: Math.max(0, target.rect.y - 4),
        width: Math.max(1, target.rect.width + 8),
        height: Math.max(1, target.rect.height + 8),
      };
    } else if (clip || (Number(clipWidth) > 0 && Number(clipHeight) > 0)) {
      const box = clip || { x: clipX, y: clipY, width: clipWidth, height: clipHeight };
      clipBox = {
        type: 'box',
        x: Math.max(0, Number(box.x) || 0),
        y: Math.max(0, Number(box.y) || 0),
        width: Math.max(1, Number(box.width) || 1),
        height: Math.max(1, Number(box.height) || 1),
      };
    }
    const wantsDownscale = (Number(scale) > 0 && Number(scale) < 1)
      || Number(maxWidth) > 0 || Number(maxHeight) > 0;
    let pageSize = null;
    if (fullPage || wantsDownscale) {
      pageSize = JSON.parse(String(await this.evaluateOn(pageId,
        'JSON.stringify({w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, '
        + 'iw: window.innerWidth, ih: window.innerHeight})') || '{}'));
    }
    if (fullPage) {
      const width = Math.max(320, Math.min(3840, Number(pageSize?.w) || 1280));
      const height = Math.max(200, Math.min(12000, Number(pageSize?.h) || 800));
      restoreViewport = true;
      await this.#client.send('browsingContext.setViewport', { context: pageId, viewport: { width, height } });
      await sleep(120);
      if (waitForStable) await this.waitStable({ pageId, quietMs, timeoutMs: 1200 });
    }
    let effectiveScale = Number(scale) > 0 && Number(scale) < 1 ? Number(scale) : 1;
    const baseWidth = fullPage ? Number(pageSize?.w) : Number(pageSize?.iw);
    const baseHeight = fullPage ? Number(pageSize?.h) : Number(pageSize?.ih);
    if (Number(maxWidth) > 0 && baseWidth > 0) effectiveScale = Math.min(effectiveScale, Number(maxWidth) / baseWidth);
    if (Number(maxHeight) > 0 && baseHeight > 0) effectiveScale = Math.min(effectiveScale, Number(maxHeight) / baseHeight);
    effectiveScale = Math.max(0.05, Math.min(1, effectiveScale));
    const downscale = effectiveScale < 0.999;
    const requestedJpeg = /^jpe?g$/i.test(String(format));
    // A scaled JPEG would need a JPEG decoder; capture PNG and downscale it.
    const captureJpeg = requestedJpeg && !downscale;
    if (force) {
      // Wait for two animation frames so the capture is taken after a fresh
      // paint, not from a frame that was already on screen.
      try {
        await this.evaluateOn(pageId,
          'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
          { awaitPromise: true });
      } catch { /* page may reject rAF while hidden; capture anyway */ }
    }
    let data;
    try {
      const imageType = captureJpeg ? 'image/jpeg' : 'image/png';
      const imageFormat = { type: imageType };
      if (imageType === 'image/jpeg' && quality !== undefined) {
        imageFormat.quality = Math.max(0, Math.min(1, Number(quality) || 0.7));
      }
      const params = { context: pageId, format: imageFormat };
      if (clipBox) params.clip = clipBox;
      ({ data } = await this.#client.send('browsingContext.captureScreenshot', params));
    } finally {
      if (restoreViewport) {
        try { await this.#client.send('browsingContext.setViewport', { context: pageId, viewport: null }); } catch { /* ignore */ }
      }
    }
    if (!data) throw new Error('screenshot returned no data');
    let output = Buffer.from(data, 'base64');
    let outputWidth = null;
    let outputHeight = null;
    let note = null;
    let finalFormat = captureJpeg ? 'jpg' : 'png';
    if (downscale) {
      try {
        const scaled = downscalePng(output, effectiveScale);
        output = scaled.buffer;
        outputWidth = scaled.width;
        outputHeight = scaled.height;
      } catch (error) {
        note = `downscale failed (${error.message}); returned the unscaled PNG`;
        effectiveScale = 1;
      }
    } else if (!captureJpeg) {
      try {
        const info = pngInfo(output);
        outputWidth = info.width;
        outputHeight = info.height;
      } catch { /* dimensions stay unknown */ }
    }
    if (requestedJpeg && !captureJpeg && !note) {
      note = 'scale/maxWidth/maxHeight requested, so the image is PNG (JPEG cannot be downscaled here)';
    }
    const frameId = `frame-${++this.#shotSeq}`;
    const extension = finalFormat;
    let file = String(saveTo || '').trim();
    if (!file) {
      mkdirSync(OUTPUT_DIR, { recursive: true });
      file = path.join(OUTPUT_DIR, `shot-${Date.now()}-${frameId}.${extension}`);
    } else if (!path.isAbsolute(file)) {
      mkdirSync(OUTPUT_DIR, { recursive: true });
      file = path.join(OUTPUT_DIR, file);
    } else {
      mkdirSync(path.dirname(file), { recursive: true });
    }
    // Requesting JPEG together with a downscale yields PNG; keep the suffix honest.
    if (finalFormat === 'png' && /\.jpe?g$/i.test(file)) file = file.replace(/\.jpe?g$/i, '.png');
    writeFileSync(file, output);
    return {
      pageId, path: file, bytes: output.length, fullPage,
      frameId, capturedAt: Date.now(), format: finalFormat,
      requestedFormat: requestedJpeg ? 'jpeg' : 'png',
      scale: effectiveScale, width: outputWidth, height: outputHeight,
      forced: Boolean(force), clip: clipBox, note,
    };
  }

  /**
   * Capture one viewport frame without touching disk. This is the sidebar's
   * live-view primitive: it skips the settle wait and the downscale path so a
   * poll costs one BiDi round-trip.
   */
  async captureFrame({ pageId, format = 'jpeg', quality = 0.6 } = {}) {
    await this.ensure();
    this.peek(pageId);
    const jpeg = /^jpe?g$/i.test(String(format));
    const imageFormat = { type: jpeg ? 'image/jpeg' : 'image/png' };
    if (jpeg) imageFormat.quality = Math.max(0, Math.min(1, Number(quality) || 0.6));
    const { data } = await this.#client.send('browsingContext.captureScreenshot', {
      context: pageId, format: imageFormat,
    });
    if (!data) throw new Error('screenshot returned no data');
    return {
      data,
      format: jpeg ? 'jpeg' : 'png',
      bytes: Math.floor((String(data).length * 3) / 4),
      capturedAt: Date.now(),
    };
  }

  /**
   * Cheap URL/title/visible-dialog signature for a before/after delta. It does
   * not mark the page as model-touched; frame polling must not steal that.
   */
  async pageSignature(pageId) {
    const id = pageId || this.lastPageId;
    if (!id) return null;
    try {
      const raw = await this.evaluateOn(id, signatureExpression(), { awaitPromise: false, track: false });
      return JSON.parse(String(raw || '{}'));
    } catch {
      return null;
    }
  }

  async cookies({ pageId, action = 'list', cookie }) {
    const page = this.page(pageId);
    if (action === 'list') {
      const { cookies } = await this.#client.send('storage.getCookies', {});
      const host = (() => { try { return new URL(page.url).hostname; } catch { return ''; } })();
      const filtered = host ? cookies.filter((item) => !item.domain || host.endsWith(String(item.domain).replace(/^\./, ''))) : cookies;
      return { pageId, cookies: filtered.slice(0, 200), count: filtered.length };
    }
    if (!this.getConfig().allowCookieWrite) throw new Error('cookie writes are disabled (allowCookieWrite=false)');
    if (action === 'set') {
      if (!cookie?.name) throw new Error('set needs cookie.name');
      const domain = cookie.domain || (() => { try { return new URL(page.url).hostname; } catch { return ''; } })();
      if (!domain) throw new Error('cannot derive cookie domain; pass cookie.domain');
      const payload = {
        name: String(cookie.name),
        value: { type: 'string', value: String(cookie.value ?? '') },
        domain, path: cookie.path || '/',
        httpOnly: Boolean(cookie.httpOnly), secure: Boolean(cookie.secure),
        sameSite: cookie.sameSite || 'lax',
      };
      if (cookie.expiry !== undefined) payload.expiry = Number(cookie.expiry);
      await this.#client.send('storage.setCookie', { cookie: payload });
      return { pageId, set: true, name: payload.name, domain };
    }
    if (action === 'delete') {
      await this.#client.send('storage.deleteCookies', {
        filter: { name: cookie?.name ? String(cookie.name) : undefined, domain: cookie?.domain },
      });
      return { pageId, deleted: true };
    }
    throw new Error(`unknown cookie action "${action}"`);
  }

  async networkRequests({ pageId, urlContains, limit = 50 } = {}) {
    const items = this.#network.filter((item) => (pageId ? item.context === pageId : true)
      && (urlContains ? item.url.includes(String(urlContains)) : true));
    return { requests: items.slice(-Math.max(1, Number(limit) || 50)), count: items.length };
  }

  async consoleMessages({ level, limit = 50 } = {}) {
    const items = level ? this.#console.filter((item) => item.level === level) : this.#console;
    return { messages: items.slice(-Math.max(1, Number(limit) || 50)), count: items.length };
  }

  async dialog({ pageId, accept = true, text = '' }) {
    const pending = this.#dialogs.filter((item) => !pageId || item.context === pageId);
    if (pending.length === 0) throw new Error('no open dialog on this page');
    const target = pending[pending.length - 1];
    await this.#client.send('browsingContext.handleUserPrompt', {
      context: target.context, accept: Boolean(accept), userText: text ? String(text) : undefined,
    });
    this.#dialogs = this.#dialogs.filter((item) => item !== target);
    return { pageId: target.context, accepted: Boolean(accept), message: target.message };
  }

  async viewport({ pageId, width, height }) {
    this.page(pageId);
    await this.#client.send('browsingContext.setViewport', {
      context: pageId, viewport: { width: Number(width), height: Number(height) },
    });
    return { pageId, width: Number(width), height: Number(height) };
  }

  /** Recent page activity: navigations, loads, dialogs, downloads and pages. */
  activity({ pageId, kind, since = 0, limit = 100 } = {}) {
    const events = this.#activity.filter((item) => (!pageId || item.pageId === pageId)
      && (!kind || item.kind === kind)
      && (!since || item.at > Number(since)));
    return {
      events: events.slice(-Math.max(1, Number(limit) || 100)).reverse(),
      count: events.length,
    };
  }

  clearActivity() {
    this.#activity = [];
    return { cleared: true };
  }

  /** Current download behavior and the recent download ledger. */
  downloads({ limit = 20 } = {}) {
    const items = [...this.#downloads]
      .sort((left, right) => left.startedAt - right.startedAt)
      .slice(-Math.max(1, Number(limit) || 20));
    return {
      behavior: this.#downloadBehavior,
      downloads: items,
      count: this.#downloads.length,
    };
  }

  /** Allow downloads to a folder, deny them, or reset to the browser default. */
  async setDownloadBehavior({ action = 'allow', path: folder } = {}) {
    await this.ensure();
    if (action === 'reset') {
      await this.#client.send('browser.setDownloadBehavior', { downloadBehavior: null });
      this.#downloadBehavior = null;
      return { behavior: null, downloads: this.downloads().downloads };
    }
    const behavior = action === 'deny'
      ? { type: 'denied' }
      : { type: 'allowed', destinationFolder: String(folder) };
    if (behavior.type === 'allowed' && !path.isAbsolute(behavior.destinationFolder)) {
      throw new Error('download path must be absolute');
    }
    await this.#client.send('browser.setDownloadBehavior', { downloadBehavior: behavior });
    this.#downloadBehavior = { ...behavior, at: Date.now() };
    return { behavior: this.#downloadBehavior, downloads: this.downloads().downloads };
  }

  /** Wait for a download that ends after `since` (epoch ms). */
  async waitForDownload({ timeoutMs = 30000, since = Date.now(), pageId, signal } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      signal?.throwIfAborted?.();
      const match = [...this.#downloads].reverse().find((item) => item.endedAt > since
        && (!pageId || item.pageId === pageId));
      if (match) return { download: match, waitedMs: Date.now() - started };
      await sleep(150);
    }
    throw new Error(`no download finished within ${timeoutMs}ms`);
  }

  /** Set files on a file input (upload), resolving the input by uid/selector/text. */
  async upload({ pageId, uid, selector, text, files }) {
    await this.ensure();
    this.page(pageId);
    const paths = (Array.isArray(files) ? files : [files]).map((file) => String(file || '').trim()).filter(Boolean);
    if (paths.length === 0) throw new Error('upload needs at least one file path');
    const expression = fileInputExpression({ uid, selector, text });
    const shared = await this.#client.send('script.evaluate', {
      expression,
      target: { context: pageId },
      awaitPromise: false,
      resultOwnership: 'root',
    });
    const sharedId = shared?.result?.sharedId;
    if (!sharedId) {
      throw new Error('no file input found (pass uid, selector or the visible text of its button/label)');
    }
    await this.#client.send('input.setFiles', {
      context: pageId,
      element: { sharedId },
      files: paths,
    });
    await sleep(80);
    let state = null;
    try {
      state = JSON.parse(String(await this.evaluateOn(pageId, fileInputStateExpression(expression)) ?? 'null'));
    } catch { /* page replaced the input during the change handler */ }
    return {
      pageId,
      uploaded: paths.length,
      files: state?.files ?? paths.map((file) => ({ path: file })),
      input: state ? { name: state.name, accept: state.accept, multiple: state.multiple } : null,
    };
  }

  async #signature(pageId, selector) {
    const raw = await this.evaluateOn(pageId, contentSignatureExpression(selector));
    try { return JSON.parse(String(raw)); } catch { return null; }
  }

  #watchView(watch) {
    return {
      pageId: watch.pageId,
      selector: watch.selector || '(body)',
      url: watch.signature?.url ?? '',
      title: watch.signature?.title ?? '',
      changes: watch.changes,
      ageMs: Date.now() - watch.startedAt,
      idleMs: Date.now() - watch.checkedAt,
      text: watch.signature?.text ?? '',
    };
  }

  /** Start watching a page's rendered content (title, URL and text hash). */
  async watchAdd({ pageId, selector }) {
    await this.ensure();
    this.page(pageId);
    const signature = await this.#signature(pageId, selector);
    if (!signature) throw new Error('could not read the page content to watch');
    const watch = {
      pageId, selector: String(selector || ''),
      signature, startedAt: Date.now(), checkedAt: Date.now(), changedAt: 0, changes: 0,
    };
    this.#watches.set(pageId, watch);
    return { watching: true, ...this.#watchView(watch) };
  }

  /** Compare the page with the watch baseline and advance it on change. */
  async watchCheck({ pageId, selector }) {
    await this.ensure();
    this.page(pageId);
    let watch = this.#watches.get(pageId);
    if (!watch || (selector && String(selector) !== watch.selector)) {
      const added = await this.watchAdd({ pageId, selector: selector ?? watch?.selector });
      return { changed: false, initialized: true, ...added };
    }
    watch.checkedAt = Date.now();
    const signature = await this.#signature(pageId, watch.selector);
    if (!signature) throw new Error('could not read the page content to compare');
    const changed = signature.hash !== watch.signature?.hash
      || signature.url !== watch.signature?.url
      || signature.title !== watch.signature?.title;
    if (!changed) return { changed: false, ...this.#watchView(watch) };
    const before = watch.signature;
    watch.signature = signature;
    watch.changedAt = Date.now();
    watch.changes += 1;
    return {
      changed: true,
      changes: watch.changes,
      before: { url: before?.url ?? '', title: before?.title ?? '', text: before?.text ?? '' },
      after: { url: signature.url, title: signature.title, text: signature.text },
      ...this.#watchView(watch),
    };
  }

  watchList() {
    return { mode: 'poll', watches: [...this.#watches.values()].map((watch) => this.#watchView(watch)) };
  }

  watchRemove({ pageId }) {
    const removed = this.#watches.delete(pageId);
    return { pageId, removed };
  }

  watchClear() {
    this.#watches.clear();
    return { cleared: true };
  }

  /** Block until the watched content changes, or time out. */
  async waitForChange({ pageId, selector, timeoutMs = 30000, signal } = {}) {
    await this.ensure();
    const started = Date.now();
    if (!this.#watches.has(pageId) || (selector && this.#watches.get(pageId)?.selector !== selector)) {
      await this.watchAdd({ pageId, selector });
    }
    while (Date.now() - started < timeoutMs) {
      signal?.throwIfAborted?.();
      const result = await this.watchCheck({ pageId });
      if (result.changed) return { ...result, waitedMs: Date.now() - started };
      await sleep(200);
    }
    throw new Error(`page content did not change within ${timeoutMs}ms`);
  }
}
