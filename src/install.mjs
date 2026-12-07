// install.mjs — find an installed Firefox, or fetch and run the official
// installer. Used only by the settings-page buttons; the tools never install.
import { execFile, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const OUTPUT_DIR = path.join(os.homedir(), '.dsh', 'browser-bidi-output');
const VERSION_URL = 'https://product-details.mozilla.org/1.0/firefox_versions.json';
const WINGET_TIMEOUT_MS = 15 * 60 * 1000;
const INSTALL_WAIT_MS = 120 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Install locations worth probing, most specific first. */
export function candidatePaths(env = process.env) {
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || '';
    return [
      'C:\\Program Files\\Firefox Developer Edition\\firefox.exe',
      'C:\\Program Files (x86)\\Firefox Developer Edition\\firefox.exe',
      local ? path.join(local, 'Firefox Developer Edition', 'firefox.exe') : '',
      'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
      'C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe',
      local ? path.join(local, 'Mozilla Firefox', 'firefox.exe') : '',
      'C:\\Program Files\\Mozilla Firefox ESR\\firefox.exe',
    ];
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox',
      '/Applications/Firefox.app/Contents/MacOS/firefox',
      path.join(os.homedir(), 'Applications', 'Firefox.app', 'Contents', 'MacOS', 'firefox'),
    ];
  }
  return ['/usr/bin/firefox', '/usr/lib/firefox/firefox', '/opt/firefox/firefox', '/snap/bin/firefox'];
}

/** Probe the configured path plus known locations. `path` is the first hit. */
export function detectFirefox(config = {}) {
  const found = [];
  const seen = new Set();
  const push = (candidate, source) => {
    if (!candidate || seen.has(candidate)) return;
    seen.add(candidate);
    try {
      if (!existsSync(candidate)) return;
    } catch {
      return;
    }
    found.push({ path: candidate, source });
  };
  push(config.firefoxPath, 'configured');
  for (const candidate of candidatePaths()) push(candidate, 'known location');
  return { found, path: found[0]?.path ?? null };
}

function commandExists(name) {
  return new Promise((resolve) => {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const target = process.platform === 'win32' ? `${name}.exe` : name;
    execFile(locator, [target], (error) => resolve(!error));
  });
}

function runCommand(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      done({ ok: false, timedOut: true });
    }, timeoutMs);
    child.on('error', () => done({ ok: false }));
    child.on('exit', (code) => done({ ok: code === 0, code }));
  });
}

/**
 * Resolve the download URL: an explicit mirror wins, then Mozilla's CDN for the
 * current release, then the redirecting stub URL as a last resort.
 */
async function resolveDownloadUrl(config, logger) {
  if (config.installerUrl) return config.installerUrl;
  if (process.platform !== 'win32') return null;
  try {
    const response = await fetch(VERSION_URL, { signal: AbortSignal.timeout(15000) });
    const versions = await response.json();
    const version = versions?.LATEST_FIREFOX_VERSION;
    if (typeof version === 'string' && /^\d+(\.\d+)+$/.test(version)) {
      return `https://download-installer.cdn.mozilla.net/pub/firefox/releases/${version}/win64/zh-CN/Firefox%20Setup%20${version}.exe`;
    }
  } catch (error) {
    logger?.debug?.(`[browser-bidi] Firefox version lookup failed: ${error.message}`);
  }
  return 'https://download.mozilla.org/?product=firefox-latest-ssl&os=win64&lang=zh-CN';
}

/**
 * One background install attempt with a pollable state. `start` is idempotent
 * while an attempt runs: joining is what the settings page's button retry
 * needs, because a second download would race the first.
 */
export function createInstaller({ getConfig, logger }) {
  let state = {
    phase: 'idle', message: '', percent: 0, ok: null, path: null,
    method: null, downloadUrl: null, installerPath: null, startedAt: 0, finishedAt: 0,
  };
  let running = null;

  const snapshot = () => ({ ...state });
  const update = (patch) => { state = { ...state, ...patch }; };
  const finish = (patch) => {
    state = { ...state, ...patch, phase: 'done', finishedAt: Date.now() };
    return snapshot();
  };

  async function download(url, file) {
    update({ phase: 'download', message: '下载安装程序…', percent: 0 });
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const total = Number(response.headers.get('content-length') || 0);
    let received = 0;
    let lastTick = 0;
    const stream = Readable.fromWeb(response.body);
    stream.on('data', (chunk) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastTick < 500) return;
      lastTick = now;
      const mb = (received / 1048576).toFixed(1);
      update({
        percent: total ? Math.min(100, Math.round((received * 100) / total)) : 0,
        message: total
          ? `下载安装程序… ${mb} / ${(total / 1048576).toFixed(1)} MB`
          : `下载安装程序… ${mb} MB`,
      });
    });
    await pipeline(stream, createWriteStream(file));
    return file;
  }

  async function waitInstalled(timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const probe = detectFirefox(getConfig());
      if (probe.path) return probe.path;
      await sleep(2000);
    }
    return null;
  }

  async function run() {
    const config = getConfig();
    update({
      phase: 'detect', message: '查找已安装的 Firefox…', percent: 0, ok: null,
      path: null, method: null, downloadUrl: null, installerPath: null,
      startedAt: Date.now(), finishedAt: 0,
    });
    const first = detectFirefox(config);
    if (first.path) return finish({ ok: true, method: 'existing', path: first.path, message: '已找到已安装的 Firefox' });

    if (process.platform === 'win32' && await commandExists('winget')) {
      update({ phase: 'install', message: '通过 winget 安装 Firefox（可能需要几分钟）…' });
      const result = await runCommand('winget', [
        'install', '--id', 'Mozilla.Firefox', '-e', '--silent',
        '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity',
      ], WINGET_TIMEOUT_MS);
      if (result.ok) {
        const installed = await waitInstalled(60000);
        if (installed) return finish({ ok: true, method: 'winget', path: installed, message: '已通过 winget 安装' });
      }
      logger?.info?.(`[browser-bidi] winget install did not succeed (${result.code ?? 'timeout'})`);
    }

    const url = await resolveDownloadUrl(config, logger);
    if (url) {
      update({ downloadUrl: url });
      mkdirSync(OUTPUT_DIR, { recursive: true });
      const file = path.join(OUTPUT_DIR, 'firefox-setup.exe');
      try {
        await download(url, file);
        update({ phase: 'install', message: '运行安装程序（可能弹出系统授权框，请确认）…', percent: 100, installerPath: file });
        const child = spawn(file, ['/S'], { detached: true, stdio: 'ignore' });
        child.unref();
        const installed = await waitInstalled(INSTALL_WAIT_MS);
        if (installed) return finish({ ok: true, method: 'installer', path: installed, message: '安装完成' });
        return finish({
          ok: false, method: 'installer', path: null,
          message: `安装程序已启动，但 ${INSTALL_WAIT_MS / 1000} 秒内未检测到安装完成；可手动运行已下载的安装包`,
        });
      } catch (error) {
        return finish({ ok: false, method: 'download', message: `下载或运行安装程序失败：${error.message}` });
      }
    }

    return finish({ ok: false, method: 'manual', message: '未能自动安装，请从 Mozilla 官网手动安装 Firefox 后回到这里' });
  }

  return {
    snapshot,
    start() {
      if (!running) running = run().catch((error) => finish({ ok: false, message: String(error?.message || error) })).finally(() => { running = null; });
      return snapshot();
    },
  };
}
