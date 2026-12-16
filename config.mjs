// config.mjs — schemastery Config for dsh-browser-bidi.
// Every field is `.volatile()` so the Config form (Settings ↔ Plugins page) can
// edit it live; the plugin reads the current value through `.get()` on each use.
import os from 'node:os';
import path from 'node:path';
import z from '@deepseek-ai/schemastery';

const DEFAULT_FIREFOX = process.platform === 'win32'
  ? 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe'
  : '/usr/bin/firefox';

export const DEFAULT_PROFILE = path.join(os.homedir(), '.dsh', 'browser-bidi-profile');

/** Default folder for files the browser saves; the sandbox still fences it. */
export const DEFAULT_DOWNLOAD_DIR = path.join(os.homedir(), '.dsh', 'browser-bidi-output', 'downloads');

/** Default System One endpoint and model; any dialect-compatible provider can be substituted. */
export const DEFAULT_JUDGE_URL = 'https://api.siliconflow.cn/v1/systemone';
export const DEFAULT_JUDGE_MODEL = 'SemIf';

export const Config = z.object({
  firefoxPath: z.string().default(DEFAULT_FIREFOX).volatile(),
  /** Empty means DEFAULT_PROFILE (~/.dsh/browser-bidi-profile). */
  profilePath: z.string().default('').volatile(),
  headless: z.boolean().default(true).volatile(),
  debugPort: z.number().default(9223).volatile(),
  marionettePort: z.number().default(2845).volatile(),
  autoLaunch: z.boolean().default(true).volatile(),
  /** core | full */
  toolsProfile: z.string().default('core').volatile(),
  /** off | warn | enforce */
  leaseMode: z.string().default('warn').volatile(),
  leaseTtlMs: z.number().default(900000).volatile(),
  allowScript: z.boolean().default(true).volatile(),
  allowCookieWrite: z.boolean().default(true).volatile(),
  maxSnapshotLines: z.number().default(400).volatile(),
  maxTextChars: z.number().default(20000).volatile(),
  /** Empty means DEFAULT_DOWNLOAD_DIR (~/.dsh/browser-bidi-output/downloads). */
  downloadPath: z.string().default('').volatile(),
  allowDownloads: z.boolean().default(true).volatile(),
  /** none | systemone */
  judgeType: z.string().default('none').volatile(),
  /** System One endpoint; any dialect-compatible provider works. */
  judgeUrl: z.string().default(DEFAULT_JUDGE_URL).volatile(),
  judgeModel: z.string().default(DEFAULT_JUDGE_MODEL).volatile(),
  /** Credential reference (not the key) resolved through DSH's credential store; empty sends no Authorization header. */
  judgeApiKeyEnv: z.string().default('SILICONFLOW_API_KEY').volatile(),
  judgeTimeoutMs: z.number().default(800).volatile(),
  /** Confidence a decision needs before the plugin acts on it. */
  judgeMinConfidence: z.number().default(0.8).volatile(),
  /** Optional JSONL trace path; empty disables file tracing. */
  traceFile: z.string().default('').volatile(),
  /** Optional installer URL mirror; empty resolves the official Mozilla URL. */
  installerUrl: z.string().default('').volatile(),
});

/** Read one volatile field, tolerating a plain value when the loader passes one. */
function read(field, fallback) {
  try {
    const value = typeof field?.get === 'function' ? field.get() : field;
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

/** Snapshot the live configuration into plain values. */
export function readConfig(config = {}) {
  const profilePath = String(read(config.profilePath, '') || '').trim();
  const downloadPath = String(read(config.downloadPath, '') || '').trim();
  return {
    firefoxPath: String(read(config.firefoxPath, DEFAULT_FIREFOX) || '').trim() || DEFAULT_FIREFOX,
    profilePath: profilePath || DEFAULT_PROFILE,
    headless: Boolean(read(config.headless, true)),
    debugPort: Number(read(config.debugPort, 9223)) || 9223,
    marionettePort: Number(read(config.marionettePort, 2845)) || 2845,
    autoLaunch: Boolean(read(config.autoLaunch, true)),
    toolsProfile: String(read(config.toolsProfile, 'core')) === 'full' ? 'full' : 'core',
    leaseMode: ['off', 'warn', 'enforce'].includes(String(read(config.leaseMode, 'warn')))
      ? String(read(config.leaseMode, 'warn')) : 'warn',
    leaseTtlMs: Number(read(config.leaseTtlMs, 900000)) || 900000,
    allowScript: Boolean(read(config.allowScript, true)),
    allowCookieWrite: Boolean(read(config.allowCookieWrite, true)),
    maxSnapshotLines: Number(read(config.maxSnapshotLines, 400)) || 400,
    maxTextChars: Number(read(config.maxTextChars, 20000)) || 20000,
    downloadPath: path.resolve(downloadPath || DEFAULT_DOWNLOAD_DIR),
    allowDownloads: Boolean(read(config.allowDownloads, true)),
    judgeType: String(read(config.judgeType, 'none')) === 'systemone' ? 'systemone' : 'none',
    judgeUrl: String(read(config.judgeUrl, DEFAULT_JUDGE_URL) || '').trim(),
    judgeModel: String(read(config.judgeModel, DEFAULT_JUDGE_MODEL) || '').trim() || DEFAULT_JUDGE_MODEL,
    judgeApiKeyEnv: String(read(config.judgeApiKeyEnv, 'SILICONFLOW_API_KEY') || '').trim(),
    judgeTimeoutMs: Number(read(config.judgeTimeoutMs, 800)) || 800,
    judgeMinConfidence: Math.min(0.99, Math.max(0.5, Number(read(config.judgeMinConfidence, 0.8)) || 0.8)),
    traceFile: String(read(config.traceFile, '') || '').trim(),
    installerUrl: String(read(config.installerUrl, '') || '').trim(),
  };
}
