// pipeline.mjs — the middleware every tool call crosses:
//   lease check → judge (optional) → dispatch → cache/trace
// The judge can skip (read tools with a fresh cache), rewrite (whitelisted
// tools) or execute. Any judge failure falls back to execute.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const CACHE_TTL_MS = 5000;

/** Stable owner key for leases and recent-call history. */
export function ownerOf(exec) {
  const agent = exec?.agent;
  const id = agent?.session?.id || agent?.id || agent?.name || 'root';
  return String(id);
}

function stableJson(value) {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return '{}';
  }
}

export class Pipeline {
  #cache = new Map();
  #recent = new Map();
  #trace = [];
  #stats = { calls: 0, skipped: 0, rewritten: 0, failed: 0 };

  constructor({ getConfig, judge, browser, leases, gate, logger }) {
    this.getConfig = getConfig;
    this.judge = judge;
    this.browser = browser;
    this.leases = leases;
    this.gate = gate;
    this.logger = logger;
  }

  stats() {
    return { ...this.#stats, recent: this.#trace.slice(-20) };
  }

  #pageInfo(pageId) {
    if (!pageId) return null;
    try {
      const page = this.browser.listPages().pages.find((item) => item.id === pageId);
      return page ? { id: page.id, url: page.url, title: page.title } : { id: pageId };
    } catch {
      return { id: pageId };
    }
  }

  #recentOf(owner) {
    return (this.#recent.get(owner) || []).slice(-5);
  }

  #record(owner, entry) {
    const list = this.#recent.get(owner) || [];
    list.push(entry);
    if (list.length > 10) list.splice(0, list.length - 10);
    this.#recent.set(owner, list);
  }

  #traceOf(entry) {
    this.#trace.push(entry);
    if (this.#trace.length > 200) this.#trace.splice(0, this.#trace.length - 200);
    const file = this.getConfig().traceFile;
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify(entry)}\n`);
    } catch (error) {
      this.logger?.debug?.(`[browser-bidi] trace write failed: ${error.message}`);
    }
  }

  async run(def, args, exec) {
    const config = this.getConfig();
    const owner = ownerOf(exec);
    const pageId = typeof args?.pageId === 'string' ? args.pageId : null;
    const before = this.#pageInfo(pageId);
    const started = Date.now();
    this.#stats.calls += 1;

    let warning = null;
    if (pageId && def.leased !== false) {
      try {
        warning = this.leases.check(pageId, owner);
      } catch (error) {
        throw error;
      }
    }

    const request = {
      tool: def.name,
      args,
      page: this.#pageInfo(pageId),
      agent: { id: owner, kind: exec?.agent?.session?.header?.origin === 'subagent' ? 'subagent' : 'root' },
      budget: { maxMs: 5000 },
      recent: this.#recentOf(owner),
    };
    const decision = await this.judge.decide(request, exec?.signal);
    let finalArgs = args;
    if (decision.decision === 'rewrite' && decision.args) {
      finalArgs = { ...args, ...decision.args };
      this.#stats.rewritten += 1;
    }

    let value;
    if (decision.decision === 'skip') {
      const key = `${def.name}:${pageId || ''}:${stableJson(finalArgs)}`;
      const cached = this.#cache.get(key);
      if (cached && Date.now() - cached.at <= CACHE_TTL_MS) {
        value = cached.value;
        this.#stats.skipped += 1;
        this.#record(owner, { tool: def.name, ok: true, ms: Date.now() - started, cached: true });
        this.#traceOf({
          ts: Date.now(), tool: def.name, owner, pageId, decision: 'skip',
          judgeMs: decision.ms ?? 0, ms: Date.now() - started, ok: true, cached: true,
        });
        return value;
      }
      this.logger?.debug?.(`[browser-bidi] judge skip without cache for ${def.name}; executing`);
    }

    try {
      value = await def.run({
        browser: this.browser, config, exec, owner, leases: this.leases,
        gate: this.gate, stats: () => this.stats(),
      }, finalArgs);
    } catch (error) {
      this.#stats.failed += 1;
      this.#record(owner, { tool: def.name, ok: false, ms: Date.now() - started });
      this.#traceOf({
        ts: Date.now(), tool: def.name, owner, pageId,
        decision: decision.decision, judgeMs: decision.ms ?? 0,
        ms: Date.now() - started, ok: false, error: String(error.message || error),
      });
      throw error;
    }

    if (def.cacheable) {
      const key = `${def.name}:${pageId || ''}:${stableJson(finalArgs)}`;
      this.#cache.set(key, { value, at: Date.now() });
      if (this.#cache.size > 100) this.#cache.delete(this.#cache.keys().next().value);
    }
    let output = warning ? { ...value, warnings: [...(value?.warnings || []), warning] } : value;
    // A redirect or a client-side title change is easy to miss when the tool
    // result only carries page content; surface it next to that result.
    const after = this.#pageInfo(pageId);
    if (pageId && before && after && before.url && after.url
      && (before.url !== after.url || (before.title && after.title && before.title !== after.title))) {
      output = {
        ...output,
        pageChanged: {
          from: { url: before.url, title: before.title },
          to: { url: after.url, title: after.title },
        },
      };
    }
    this.#record(owner, { tool: def.name, ok: true, ms: Date.now() - started });
    this.#traceOf({
      ts: Date.now(), tool: def.name, owner, pageId,
      decision: decision.decision, judgeMs: decision.ms ?? 0, ms: Date.now() - started, ok: true,
    });
    return output;
  }
}
