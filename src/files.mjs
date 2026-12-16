// files.mjs — the DSH file-policy gate for this plugin's own file effects.
// Firefox and node write outside the harness filesystem sandbox, so uploads,
// downloads and screenshot saves are fenced here against the calling session's
// standing policy before any bytes move. Reads stay unconfined, matching the
// sandbox contract: only modifications are fenced.
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARKER = (mode) => `[sandbox: file access denied under ${mode} mode]`;

function comparable(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function isWithin(child, parent) {
  const target = comparable(child);
  const root = comparable(parent);
  if (target === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target.startsWith(prefix);
}

/** Resolve a path whose tail may not exist, keeping the deepest real parent. */
function canonicalLoose(target) {
  let current = path.resolve(target);
  const suffix = [];
  for (;;) {
    try {
      const resolved = realpathSync(current);
      return suffix.length ? path.join(resolved, ...suffix.reverse()) : resolved;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return path.resolve(target);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Resolves the session's file policy and fences this plugin's writes to it.
 * Without `ctx.fs` / `ctx.sandboxPolicy` (a bare composition) it behaves as
 * before and reports `unconfined`.
 */
export class FileGate {
  constructor({ ctx, logger }) {
    this.ctx = ctx;
    this.logger = logger;
  }

  #services() {
    return {
      fs: typeof this.ctx?.get === 'function' ? this.ctx.get('fs') : null,
      policy: typeof this.ctx?.get === 'function' ? this.ctx.get('sandboxPolicy') : null,
    };
  }

  /**
   * The live Session a tool call runs for.
   * DSH <= 0.2.2 exposed it as `exec.agent.session`; from 0.2.3 the Agent
   * carries only its id and the store serves the Session through `ctx.sessions`.
   */
  sessionFor(exec) {
    const direct = exec?.agent?.session;
    if (direct) return direct;
    const id = exec?.agent?.id;
    if (!id) return undefined;
    try {
      const sessions = typeof this.ctx?.get === 'function' ? this.ctx.get('sessions') : null;
      return typeof sessions?.get === 'function' ? sessions.get(id) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The calling session's working directory, for relative upload and download paths. */
  cwdFor(exec) {
    const session = this.sessionFor(exec);
    return String(session?.header?.cwd || session?.cwd || process.cwd());
  }

  /** The calling session's standing policy, or null when no policy service is mounted. */
  policyFor(exec) {
    const { policy } = this.#services();
    if (typeof policy?.resolve !== 'function') return null;
    try {
      const session = this.sessionFor(exec);
      return session ? policy.resolve({ session }) : policy.resolve();
    } catch (error) {
      this.logger?.debug?.(`[browser-bidi] sandbox policy resolve failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Ensure `dir` exists and may be written under the session policy.
   * @param {string} dir - destination folder.
   * @param {object} [exec] - the tool execution context (agent/signal).
   * @returns {Promise<{path: string, mode: string}>}
   */
  async assertWritableDir(dir, exec) {
    const abs = path.resolve(String(dir || ''));
    const policy = this.policyFor(exec);
    if (!policy || policy.mode === 'danger-full-access') {
      mkdirSync(abs, { recursive: true });
      return { path: abs, mode: policy?.mode ?? 'unconfined' };
    }
    if (policy.mode === 'read-only') {
      throw new Error(`${MARKER('read-only')} cannot save under "${abs}"`);
    }
    const roots = [policy.workspaceRoot, ...(policy.additionalWritableRoots || []), os.tmpdir()]
      .filter((root) => typeof root === 'string' && root.trim());
    const { fs } = this.#services();
    let contained = false;
    if (typeof fs?.resolve === 'function' && typeof fs?.contains === 'function') {
      try {
        const target = await fs.resolve(abs, exec?.signal ? { signal: exec.signal } : {});
        for (const root of roots) {
          try {
            const rootTarget = await fs.resolve(path.resolve(root), exec?.signal ? { signal: exec.signal } : {});
            if (fs.contains(rootTarget, target)) {
              contained = true;
              break;
            }
          } catch { /* root may be absent; try the next one */ }
        }
      } catch (error) {
        this.logger?.debug?.(`[browser-bidi] sandbox containment check failed: ${error.message}`);
      }
    }
    if (!contained) {
      const canonical = canonicalLoose(abs);
      contained = roots.some((root) => isWithin(canonical, canonicalLoose(root)));
    }
    if (!contained) {
      throw new Error(`${MARKER('workspace-write')} cannot save under "${abs}": outside the session workspace`);
    }
    mkdirSync(abs, { recursive: true });
    await this.#probe(fs, abs, policy, exec);
    return { path: abs, mode: policy.mode };
  }

  /** Write a throwaway probe so the enforcing backend, not our mirror, has the last word. */
  async #probe(fs, dir, policy, exec) {
    if (typeof fs?.writeText !== 'function' || typeof fs?.resolve !== 'function') return;
    const probe = path.join(dir, `.dsh-bidi-probe-${process.pid}-${Math.random().toString(16).slice(2, 10)}`);
    const signal = exec?.signal;
    try {
      const target = await fs.resolve(probe, signal ? { signal } : {});
      await fs.writeText(target, '', undefined, signal, policy);
    } catch (error) {
      const denied = error?.code === 'FS_SANDBOX_DENIED' || /denied under .* mode/.test(String(error?.message || ''));
      if (denied) throw new Error(`${MARKER(policy.mode)} cannot save under "${dir}"`);
      throw error;
    } finally {
      try {
        const target = await fs.resolve(probe);
        await fs.deleteFile(target, undefined, undefined, policy);
      } catch { /* probe already gone or never created */ }
    }
  }

  /**
   * Validate upload sources: each must resolve to an existing regular file.
   * Relative paths resolve against the session working directory.
   * @param {string[]} files - local paths supplied to the upload tool.
   * @param {object} [exec] - the tool execution context.
   * @returns {Promise<Array<{path: string, size: number|null}>>}
   */
  async assertUploadFiles(files, exec) {
    if (!Array.isArray(files) || files.length === 0) throw new Error('upload needs at least one file path');
    if (files.length > 20) throw new Error('upload accepts at most 20 files per call');
    const cwd = this.cwdFor(exec);
    const { fs } = this.#services();
    const resolved = [];
    for (const entry of files) {
      const text = String(entry || '').trim();
      if (!text) throw new Error('upload file paths cannot be empty');
      const abs = path.isAbsolute(text) ? text : path.resolve(cwd, text);
      if (typeof fs?.stat === 'function' && typeof fs?.resolve === 'function') {
        const target = await fs.resolve(abs, exec?.signal ? { signal: exec.signal } : {});
        const info = await fs.stat(target, exec?.signal);
        if (!info) throw new Error(`upload file not found: ${abs}`);
        if (info.type !== 'file') throw new Error(`upload target is not a regular file: ${abs}`);
        resolved.push({ path: abs, size: info.size ?? null });
      } else {
        let info;
        try {
          info = statSync(abs);
        } catch (error) {
          if (error.code === 'ENOENT') throw new Error(`upload file not found: ${abs}`);
          throw error;
        }
        if (!info.isFile()) throw new Error(`upload target is not a regular file: ${abs}`);
        resolved.push({ path: abs, size: info.size });
      }
    }
    return resolved;
  }
}

/** Build the gate from the plugin context. */
export function createFileGate({ ctx, logger }) {
  return new FileGate({ ctx, logger });
}
