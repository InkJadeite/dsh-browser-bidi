// pipeline.mjs — the middleware every tool call crosses:
//   page default → lease check → dispatch → change notices (on success and on
//   failure) → trace.
// The judge is a System One decision model: it answers typed questions and never
// generates text. Hints only add information to a result; the deny/ask guard
// lives in the host's tools/pre-execute waterfall (decisions.createGuardHook).
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { diffSignatures } from './page-diff.mjs';
import { captcha, stall, verify } from './decisions.mjs';

const PAGE_DIFF_TOOLS = new Set([
  'bidi_click', 'bidi_fill', 'bidi_press', 'bidi_navigate',
  'bidi_select', 'bidi_check', 'bidi_upload', 'web_act',
]);
const NAVIGATION_REPORTING = ['bidi_navigate', 'bidi_open_page', 'web_open', 'web_follow'];
const CHANGE_NOTICE_EXEMPT = ['bidi_events', 'bidi_download', 'web_act'];
const DIALOG_SAFE_TOOLS = new Set([
  'bidi_dialog', 'bidi_events', 'bidi_doctor', 'bidi_status', 'bidi_list_pages',
  'bidi_lease', 'bidi_close', 'bidi_close_page', 'bidi_download', 'bidi_console', 'bidi_network',
]);

/** Stable owner key for leases and recent-call history. */
export function ownerOf(exec) {
  const agent = exec?.agent;
  const id = agent?.session?.id || agent?.id || agent?.name || 'root';
  return String(id);
}

/** Render change notices as one line, for the failure path where no result carries them. */
function describeNotes({ pageDiff, pageChanged, changes }) {
  const parts = [];
  if (pageChanged) parts.push(`page moved to ${pageChanged.to.url}`);
  if (pageDiff?.dialogs?.added?.length) parts.push(`dialogs added: ${pageDiff.dialogs.added.join(' / ')}`);
  if (pageDiff?.content) parts.push('page content changed');
  for (const change of changes) {
    if (change.kind === 'dialog') parts.push(`dialog opened: ${change.text}`);
    else if (change.kind === 'pageCreated') parts.push(`new page ${change.pageId}`);
    else if (change.kind === 'download') parts.push(`download ${change.status}: ${change.text}`);
  }
  return parts.length ? `[the page changed during this call] ${parts.join('; ')}` : '';
}

export class Pipeline {
  #recent = new Map();
  #trace = [];
  #stats = { calls: 0, failed: 0 };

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

  /**
   * Everything the call changed on the page. Read once and used by both
   * outcomes: a failed call that still moved the page must say so, or the model
   * retries against a document that is already gone.
   */
  async #observe({ def, pageId, diffPage, beforeSignature, canDiff, before, started, value }) {
    const collectsChanges = Boolean(pageId) && !CHANGE_NOTICE_EXEMPT.includes(def.name);
    const events = collectsChanges && typeof this.browser.activity === 'function'
      ? this.browser.activity({ since: started, limit: 50 }).events
      : [];
    const dialogOpen = Boolean(value?.navigation?.dialog)
      || value?.stopped?.reason === 'dialog'
      || events.some((event) => event.kind === 'dialog');
    // Evaluating while a native prompt is open can dismiss or hang behind it.
    const afterSignature = beforeSignature && canDiff && !dialogOpen
      ? await this.browser.pageSignature(diffPage)
      : null;
    const pageDiff = afterSignature ? diffSignatures(beforeSignature, afterSignature) : null;
    const after = this.#pageInfo(pageId);
    const reportsNavigation = Boolean(value?.navigation?.navigated)
      || value?.stopped?.reason === 'navigation'
      || NAVIGATION_REPORTING.includes(def.name);
    const pageChanged = !reportsNavigation && pageId && before && after && before.url && after.url
      && (before.url !== after.url || (before.title && after.title && before.title !== after.title))
      ? { from: { url: before.url, title: before.title }, to: { url: after.url, title: after.title } }
      : null;
    const changes = [];
    if (collectsChanges) {
      for (const event of events) {
        if (event.kind === 'dialog') {
          if (value?.navigation?.dialog) continue;
          changes.push({
            kind: 'dialog', pageId: event.pageId, type: event.type,
            text: String(event.text || '').slice(0, 200),
          });
        } else if (event.kind === 'pageCreated') {
          if (value?.navigation?.newPageId === event.pageId) continue;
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
    }
    return { after, afterSignature, pageDiff, pageChanged, changes: changes.slice(0, 10) };
  }

  /** Decision-model hints that only ever add information to a result. */
  async #hints({ def, args, value, diffPage, notes, owner, signal }) {
    if (!this.judge?.enabled?.()) return null;
    const hints = {};
    // A verification widget that merely lives in the DOM looks exactly like one
    // that blocks the page, so ask only when a dialog or modal is on screen.
    if (PAGE_DIFF_TOOLS.has(def.name) && notes.afterSignature?.dialogs?.length && diffPage) {
      let state = null;
      try { state = await this.browser.state({ pageId: diffPage }); } catch { state = null; }
      if (state) {
        const verdict = await captcha(this.judge, { page: notes.afterSignature, state, action: def.name, signal });
        if (verdict) hints.captcha = verdict;
      }
    }
    // A batch reports its own steps, so the decision model can say whether they
    // added up to anything. It never retries on its own.
    if (def.name === 'web_act' && Array.isArray(value?.steps)) {
      const verdict = await verify(this.judge, {
        steps: value.steps, page: notes.after, diff: notes.pageDiff,
        content: notes.afterSignature, goal: args?.goal, signal,
      });
      if (verdict) hints.verify = verdict;
    }
    const recent = this.#recentOf(owner);
    if (recent.length >= 3 && recent.slice(-3).every((entry) => entry.tool === def.name)) {
      const verdict = await stall(this.judge, { recent, signal });
      if (verdict?.looping) {
        hints.hint = 'the same tool keeps returning; check whether the page actually changed before retrying';
      }
    }
    return Object.keys(hints).length ? hints : null;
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
    if (pageId && typeof this.browser.hasPendingDialog === 'function'
      && this.browser.hasPendingDialog(pageId) && !DIALOG_SAFE_TOOLS.has(def.name)) {
      throw new Error(`a dialog is blocking page ${pageId}; call bidi_dialog (accept true or false) first`);
    }
    const diffPage = PAGE_DIFF_TOOLS.has(def.name)
      ? (pageId || this.browser.lastPageId || null)
      : null;
    const canDiff = diffPage && typeof this.browser.pageSignature === 'function';
    const beforeSignature = canDiff ? await this.browser.pageSignature(diffPage) : null;

    let warning = null;
    if (pageId && def.leased !== false) {
      warning = this.leases.check(pageId, owner);
    }

    let value;
    try {
      value = await def.run({
        browser: this.browser, config, exec, owner, leases: this.leases,
        gate: this.gate, judge: this.judge, stats: () => this.stats(),
      }, args);
    } catch (error) {
      this.#stats.failed += 1;
      let suffix = '';
      try {
        suffix = describeNotes(await this.#observe({
          def, pageId, diffPage, beforeSignature, canDiff, before, started, value: null,
        }));
      } catch { /* the page may be gone; the original error still matters */ }
      const message = String(error?.message || error);
      this.#record(owner, { tool: def.name, ok: false, ms: Date.now() - started });
      this.#traceOf({
        ts: Date.now(), tool: def.name, owner, pageId,
        ms: Date.now() - started, ok: false, error: message,
      });
      throw suffix ? new Error(`${message}\n${suffix}`) : error;
    }

    const notes = await this.#observe({ def, pageId, diffPage, beforeSignature, canDiff, before, started, value });
    let output = warning ? { ...value, warnings: [...(value?.warnings || []), warning] } : value;
    if (notes.pageDiff) output = { ...output, pageDiff: notes.pageDiff };
    if (notes.pageChanged) output = { ...output, pageChanged: notes.pageChanged };
    if (notes.changes.length) output = { ...output, changes: notes.changes };
    const hints = await this.#hints({ def, args, value, diffPage, notes, owner, signal: exec?.signal });
    if (hints) output = { ...output, ...hints };

    this.#record(owner, { tool: def.name, ok: true, ms: Date.now() - started });
    this.#traceOf({
      ts: Date.now(), tool: def.name, owner, pageId, ms: Date.now() - started, ok: true,
    });
    return output;
  }
}
