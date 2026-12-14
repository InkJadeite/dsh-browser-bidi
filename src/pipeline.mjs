// pipeline.mjs — the middleware every tool call crosses:
//   lease check → judge (optional) → dispatch → cache/trace
// The judge can skip (read tools with a fresh cache), rewrite (whitelisted
// tools) or execute. Any judge failure falls back to execute.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { diffSignatures } from './page-diff.mjs';

const CACHE_TTL_MS = 5000;
const PAGE_DIFF_TOOLS = new Set([
  'bidi_click', 'bidi_fill', 'bidi_press', 'bidi_navigate', 'bidi_reload',
  'bidi_select', 'bidi_check', 'bidi_dialog', 'bidi_upload', 'web_act',
]);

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
    // pageId is optional for every tool that targets a page: the last page
    // the model touched (or the only page) is the default. A plain delay does
    // not target a page at all.
    args = args || {};
    if (!args.pageId && def.parameters?.properties?.pageId
      && !(def.name === 'bidi_wait' && args.ms !== undefined)) {
      let pages = [];
      try { pages = this.browser.listPages().pages; } catch { pages = []; }
      const remembered = this.browser.lastPageId;
      const fallback = pages.find((page) => page.id === remembered)?.id
        || (pages.length === 1 ? pages[0].id : null);
      if (!fallback) throw new Error('no page is open yet; pass pageId or open a page first');
      args = { ...args, pageId: fallback };
    }
    const pageId = typeof args?.pageId === 'string' ? args.pageId : null;
    const before = this.#pageInfo(pageId);
    const started = Date.now();
    this.#stats.calls += 1;
    const diffPage = PAGE_DIFF_TOOLS.has(def.name)
      ? (pageId || this.browser.lastPageId || null)
      : null;
    const canDiff = diffPage && typeof this.browser.pageSignature === 'function';
    const beforeSignature = canDiff ? await this.browser.pageSignature(diffPage) : null;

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
    if (beforeSignature && canDiff) {
      const afterSignature = await this.browser.pageSignature(diffPage);
      const pageDiff = diffSignatures(beforeSignature, afterSignature);
      if (pageDiff) output = { ...output, pageDiff };
    }
    // A redirect or a client-side title change is easy to miss when the tool
    // result only carries page content; surface it next to that result.
    const after = this.#pageInfo(pageId);
    const reportsNavigation = Boolean(value?.navigation?.navigated)
      || value?.stopped?.reason === 'navigation'
      || ['bidi_navigate', 'bidi_reload', 'bidi_open_page', 'web_open', 'web_follow'].includes(def.name);
    if (!reportsNavigation && pageId && before && after && before.url && after.url
      && (before.url !== after.url || (before.title && after.title && before.title !== after.title))) {
      output = {
        ...output,
        pageChanged: {
          from: { url: before.url, title: before.title },
          to: { url: after.url, title: after.title },
        },
      };
    }
    // Non-navigation changes are easy to miss between calls: a new tab, a
    // blocking dialog or a download. Attach a compact notice to the result.
    // Navigation itself is already covered by pageChanged and the click/act
    // results, so it is not repeated here.
    if (pageId && !['bidi_events', 'bidi_download', 'web_act'].includes(def.name)) {
      const events = typeof this.browser.activity === 'function'
        ? this.browser.activity({ since: started, limit: 50 }).events
        : [];
      const changes = [];
      for (const event of events) {
        if (event.kind === 'dialog') {
          if (output?.navigation?.dialog) continue;
          changes.push({
            kind: 'dialog', pageId: event.pageId, type: event.type,
            text: String(event.text || '').slice(0, 200),
          });
        } else if (event.kind === 'pageCreated') {
          if (output?.navigation?.newPageId === event.pageId) continue;
          changes.push({ kind: 'pageCreated', pageId: event.pageId, url: event.url });
        } else if (event.kind === 'pageDestroyed') {
          changes.push({ kind: 'pageDestroyed', pageId: event.pageId });
        } else if (event.kind === 'downloadStarted' || event.kind === 'downloadFinished') {
          changes.push({
            kind: 'download',
            status: event.kind === 'downloadFinished' ? (event.status || 'finished') : 'started',
            pageId: event.pageId, text: String(event.text || '').slice(0, 160), url: event.url,
          });
        }
      }
      if (changes.length) output = { ...output, changes: changes.slice(0, 10) };
    }
    this.#record(owner, { tool: def.name, ok: true, ms: Date.now() - started });
    this.#traceOf({
      ts: Date.now(), tool: def.name, owner, pageId,
      decision: decision.decision, judgeMs: decision.ms ?? 0, ms: Date.now() - started, ok: true,
    });
    return output;
  }
}
