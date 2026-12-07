// browser.mjs — the BiDi operation layer: connection/lifecycle, page registry,
// event buffers, and the primitives every tool and composite calls.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { BiDiClient, clearMarionetteSession } from './bidi-client.mjs';
import {
  contentSignatureExpression, fileInputExpression, fileInputStateExpression,
  focusExpression, resolveExpression, setValueExpression, snapshotExpression,
  textExpression, titleExpression, waitExpression,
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

  constructor({ getConfig, logger }) {
    this.getConfig = getConfig;
    this.logger = logger;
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
      childPid: this.#child?.pid ?? null,
    };
  }

  /** True when a BiDi session is live or the configured debug port answers. */
  async isRunning() {
    if (this.connected) return true;
    return isPortOpen(this.getConfig().debugPort);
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
    } else if (method === 'browsingContext.contextCreated') {
      this.#pushActivity({
        kind: 'pageCreated', pageId: params.context, url: params.url ?? '', at: params.timestamp ?? Date.now(),
      });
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
      this.#pushActivity({
        kind: 'pageDestroyed', pageId: params.context,
        at: params.timestamp ?? Date.now(),
      });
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
    for (const id of [...this.#pages.keys()]) if (!seen.has(id)) this.#pages.delete(id);
    await Promise.all([...this.#pages.values()].map(async (page) => {
      try {
        page.title = String(await this.evaluateOn(page.id, titleExpression()) ?? '');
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
    const page = this.#pages.get(pageId);
    if (!page) {
      throw new Error(`unknown page "${pageId}". Call bidi_list_pages and use its id.`);
    }
    return page;
  }

  async evaluateOn(pageId, expression, { awaitPromise = false } = {}) {
    await this.ensure();
    this.page(pageId);
    const result = await this.#client.send('script.evaluate', {
      expression,
      target: { context: pageId },
      awaitPromise,
      resultOwnership: 'none',
    });
    return result?.result?.value;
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
    await sleep(80);
    const page = this.#pages.get(pageId);
    if (page) {
      try { page.title = String(await this.evaluateOn(pageId, titleExpression()) ?? ''); } catch { /* ignore */ }
      try { page.url = String(await this.evaluateOn(pageId, 'location.href') ?? page.url); } catch { /* ignore */ }
    }
    return { pageId, url: page?.url ?? url ?? '', title: page?.title ?? '' };
  }

  async closePage(pageId) {
    await this.ensure();
    this.page(pageId);
    await this.#client.send('browsingContext.close', { context: pageId });
    this.#pages.delete(pageId);
    return { closed: pageId };
  }

  async snapshot({ pageId, maxLines = 400, scope }) {
    const raw = await this.evaluateOn(pageId, snapshotExpression(maxLines, scope || ''), { awaitPromise: false });
    let parsed = { lines: [], count: 0, truncated: false };
    try { parsed = JSON.parse(String(raw)); } catch { /* empty tree */ }
    this.#rememberPage(pageId, parsed);
    return { pageId, ...parsed };
  }

  async text({ pageId, maxChars = 20000 }) {
    const raw = String(await this.evaluateOn(pageId, textExpression(maxChars)) ?? '');
    let parsed = { url: '', title: '', text: raw };
    try { parsed = JSON.parse(raw); } catch { /* pre-JSON payload */ }
    this.#rememberPage(pageId, parsed);
    const value = String(parsed.text ?? '');
    return { pageId, text: value, chars: value.length, url: parsed.url ?? '', title: parsed.title ?? '' };
  }

  /** Keep the page registry's URL/title current from a page read. */
  #rememberPage(pageId, parsed) {
    const page = this.#pages.get(pageId);
    if (!page) return;
    if (typeof parsed.url === 'string' && parsed.url) page.url = parsed.url;
    if (typeof parsed.title === 'string') page.title = parsed.title;
  }

  async find({ pageId, query, role, limit = 10 }) {
    const snap = await this.snapshot({ pageId, maxLines: 2000 });
    const needle = String(query || '').toLowerCase();
    const matches = [];
    for (const line of snap.lines) {
      if (matches.length >= limit) break;
      const ref = /^\[(e\d+)\]/.exec(line.trim());
      if (!ref) continue;
      if (role && !line.includes(`] ${role} `)) continue;
      if (needle && !line.toLowerCase().includes(needle)) continue;
      matches.push({ uid: ref[1], line: line.trim() });
    }
    return { pageId, matches, count: matches.length };
  }

  async resolve(pageId, uid) {
    const raw = await this.evaluateOn(pageId, resolveExpression(uid));
    if (!raw) throw new Error(`stale ref "${uid}". Call bidi_snapshot again before acting.`);
    const rect = JSON.parse(String(raw));
    if (rect.width <= 0 && rect.height <= 0) {
      throw new Error(`ref "${uid}" is not visible (zero size)`);
    }
    return rect;
  }

  async click({ pageId, uid }) {
    const rect = await this.resolve(pageId, uid);
    await this.#client.send('input.performActions', {
      context: pageId,
      actions: [{
        type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', x: rect.x, y: rect.y, origin: 'viewport' },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(60);
    return { clicked: true, pageId, uid, x: rect.x, y: rect.y, tag: rect.tag };
  }

  async fill({ pageId, uid, value }) {
    const text = String(value ?? '');
    await this.resolve(pageId, uid);
    const focused = await this.evaluateOn(pageId, focusExpression(uid));
    if (!focused) throw new Error(`stale ref "${uid}". Call bidi_snapshot again.`);
    if (text.length <= 200) {
      // Select existing content first, so fill replaces instead of appending.
      await this.#client.send('input.performActions', {
        context: pageId,
        actions: [{
          type: 'key', id: 'keyboard',
          actions: [
            { type: 'keyDown', value: KEY_SPECIAL.ctrl },
            { type: 'keyDown', value: 'a' },
            { type: 'keyUp', value: 'a' },
            { type: 'keyUp', value: KEY_SPECIAL.ctrl },
          ],
        }],
      });
      const keys = [];
      for (const char of text) keys.push({ type: 'keyDown', value: char }, { type: 'keyUp', value: char });
      await this.#client.send('input.performActions', {
        context: pageId, actions: [{ type: 'key', id: 'keyboard', actions: keys }],
      });
    } else {
      await this.evaluateOn(pageId, setValueExpression(uid, text));
    }
    await sleep(40);
    return { filled: true, pageId, uid, length: text.length };
  }

  async #keyActions(pageId, downKeys, upKeys) {
    const actions = [
      ...downKeys.map((value) => ({ type: 'keyDown', value })),
      ...upKeys.map((value) => ({ type: 'keyUp', value })),
    ];
    await this.#client.send('input.performActions', {
      context: pageId, actions: [{ type: 'key', id: 'keyboard', actions }],
    });
  }

  async press({ pageId, key, uid }) {
    if (uid) {
      const focused = await this.evaluateOn(pageId, focusExpression(uid));
      if (!focused) throw new Error(`stale ref "${uid}". Call bidi_snapshot again.`);
    }
    const parts = String(key || '').split('+').map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) throw new Error('press needs a key');
    const modifiers = parts.slice(0, -1).map((part) => KEY_SPECIAL[part.toLowerCase()]).filter(Boolean);
    const last = parts[parts.length - 1];
    const value = KEY_SPECIAL[last.toLowerCase()] ?? last;
    await this.#keyActions(pageId, [...modifiers, value], [...modifiers].reverse());
    await sleep(40);
    return { pressed: true, pageId, key: String(key) };
  }

  async hover({ pageId, uid }) {
    const rect = await this.resolve(pageId, uid);
    await this.#client.send('input.performActions', {
      context: pageId,
      actions: [{
        type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerMove', x: rect.x, y: rect.y, origin: 'viewport' }],
      }],
    });
    return { hovered: true, pageId, uid };
  }

  async scroll({ pageId, dx = 0, dy = 0, uid }) {
    if (uid) {
      await this.resolve(pageId, uid);
    }
    const script = uid
      ? `(() => { const s = window.__dshBidiRefs; s.els.get(${JSON.stringify(uid)}).scrollIntoView({ block: 'center' }); return true; })()`
      : `(() => { window.scrollBy(${Number(dx) || 0}, ${Number(dy) || 0}); return true; })()`;
    await this.evaluateOn(pageId, script);
    return { scrolled: true, pageId, dx: Number(dx) || 0, dy: Number(dy) || 0, uid: uid ?? null };
  }

  async evaluate({ pageId, expression, awaitPromise = false }) {
    if (!this.getConfig().allowScript) throw new Error('script execution is disabled (allowScript=false)');
    const value = await this.evaluateOn(pageId, String(expression), { awaitPromise });
    return { pageId, value: value === undefined ? null : value };
  }

  async waitFor({ pageId, text, selector, gone = false, timeoutMs = 5000 }) {
    const started = Date.now();
    const expression = waitExpression({ text, selector, gone });
    while (Date.now() - started < timeoutMs) {
      const ok = await this.evaluateOn(pageId, expression, { awaitPromise: true });
      if (ok === true) return { pageId, matched: true, waitedMs: Date.now() - started };
      await sleep(120);
    }
    throw new Error(`waitFor timed out after ${timeoutMs}ms (${selector || text || 'condition'})`);
  }

  async screenshot({ pageId, fullPage = false, uid, saveTo }) {
    await this.ensure();
    this.page(pageId);
    let clip;
    let restoreViewport = null;
    if (uid) {
      const rect = await this.resolve(pageId, uid);
      clip = { type: 'box', x: Math.max(0, rect.x - 4), y: Math.max(0, rect.y - 4), width: rect.width + 8, height: rect.height + 8 };
    }
    if (fullPage) {
      const size = JSON.parse(String(await this.evaluateOn(pageId,
        'JSON.stringify({w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight})') || '{}'));
      const width = Math.max(320, Math.min(3840, Number(size.w) || 1280));
      const height = Math.max(200, Math.min(12000, Number(size.h) || 800));
      restoreViewport = { width, height };
      await this.#client.send('browsingContext.setViewport', { context: pageId, viewport: { width, height } });
      await sleep(120);
    }
    let data;
    try {
      const params = { context: pageId, format: { type: 'image/png' } };
      if (clip) params.clip = clip;
      ({ data } = await this.#client.send('browsingContext.captureScreenshot', params));
    } finally {
      if (restoreViewport) {
        try { await this.#client.send('browsingContext.setViewport', { context: pageId, viewport: null }); } catch { /* ignore */ }
      }
    }
    if (!data) throw new Error('screenshot returned no data');
    let file = String(saveTo || '').trim();
    if (!file) {
      mkdirSync(OUTPUT_DIR, { recursive: true });
      file = path.join(OUTPUT_DIR, `shot-${Date.now()}.png`);
    } else if (!path.isAbsolute(file)) {
      mkdirSync(OUTPUT_DIR, { recursive: true });
      file = path.join(OUTPUT_DIR, file);
    } else {
      mkdirSync(path.dirname(file), { recursive: true });
    }
    writeFileSync(file, Buffer.from(data, 'base64'));
    return { pageId, path: file, bytes: Buffer.byteLength(data, 'base64'), fullPage };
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
