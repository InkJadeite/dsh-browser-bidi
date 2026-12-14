// live.mjs — the sidebar panel's server side.
//
// The panel is a screenshot viewer plus a narrow control surface. It never
// forwards pointer movement: hover state belongs to whoever last asked for it
// (usually the model's `bidi_hover`), while a human's explicit click, wheel or
// key becomes one BiDi action. That separation is what keeps takeover and
// model hover from fighting over the page.

import { diffSignatures } from './page-diff.mjs';

const FRAME_MIN_INTERVAL_MS = 120;

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/** Page-side element probe for the "reference element" picker. */
function elementExpression(x, y) {
  return `JSON.stringify((() => {
    const el = document.elementFromPoint(${Number(x)}, ${Number(y)});
    if (!el) return null;
    const norm = (value) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim();
    const css = (node) => {
      const parts = [];
      let current = node;
      for (let depth = 0; current && current.nodeType === 1 && depth < 4; depth += 1) {
        let piece = current.tagName.toLowerCase();
        if (current.id) {
          piece += '#' + current.id;
          parts.unshift(piece);
          break;
        }
        const classes = Array.from(current.classList || []).filter((name) => /^[A-Za-z_-][\\w-]*$/.test(name)).slice(0, 2);
        if (classes.length) piece += '.' + classes.join('.');
        const parent = current.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
          if (same.length > 1) piece += ':nth-of-type(' + (same.indexOf(current) + 1) + ')';
        }
        parts.unshift(piece);
        current = parent;
      }
      return parts.join(' > ');
    };
    const text = norm(el.innerText || el.textContent || '').slice(0, 160);
    const name = norm(el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title')
      || el.getAttribute('alt') || el.getAttribute('placeholder'))) || text.split(' ')[0] || '';
    return {
      tag: el.tagName.toLowerCase(),
      role: (el.getAttribute && el.getAttribute('role')) || '',
      name,
      text,
      selector: css(el),
      url: location.href,
      title: document.title,
    };
  })())`;
}

/** Address-bar input: HTTP(S) only, missing scheme becomes HTTPS. */
export function normalizeUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('address is empty');
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`invalid address: ${text}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`only http(s) addresses are allowed, got ${url.protocol}`);
  }
  return url.href;
}

export class LiveController {
  /** pageId → { at, value, promise } for coalescing concurrent polls. */
  #frames = new Map();

  constructor({ browser, getConfig, logger }) {
    this.browser = browser;
    this.getConfig = getConfig;
    this.logger = logger;
  }

  #pages() {
    try {
      return this.browser.listPages().pages;
    } catch {
      return [];
    }
  }

  #resolvePageId(pageId) {
    const pages = this.#pages();
    if (pageId && pages.some((page) => page.id === pageId)) return pageId;
    if (pageId) throw new Error(`unknown page "${pageId}"`);
    const remembered = this.browser.lastPageId;
    if (remembered && pages.some((page) => page.id === remembered)) return remembered;
    if (pages[0]) return pages[0].id;
    throw new Error('no page is open yet; enter an address to open one');
  }

  /** Cheap snapshot for the panel's toolbar and page picker. */
  async state({ pageId } = {}) {
    const status = this.browser.status();
    const running = await this.browser.isRunning();
    let pages = this.#pages();
    let activePageId = null;
    if (pages.length) {
      try {
        activePageId = this.#resolvePageId(pageId);
      } catch {
        activePageId = pages[0].id;
      }
    }
    // The registry only learns a title on navigation; a click that changes
    // document.title (or a SPA route) would otherwise leave the picker stale.
    if (this.browser.connected && activePageId) {
      try {
        const raw = await this.browser.evaluateOn(activePageId,
          'JSON.stringify({title: document.title, url: location.href})', { track: false });
        const meta = JSON.parse(String(raw));
        pages = pages.map((page) => (page.id === activePageId ? { ...page, ...meta } : page));
      } catch { /* page may be mid-navigation */ }
    }
    let viewport = null;
    if (this.browser.connected && activePageId) {
      try {
        const raw = await this.browser.evaluateOn(activePageId,
          'JSON.stringify({width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1})',
          { track: false });
        viewport = JSON.parse(String(raw));
      } catch {
        viewport = null;
      }
    }
    return {
      ok: true,
      running,
      connected: this.browser.connected,
      headless: status.headless,
      pages,
      activePageId,
      lastPageId: this.browser.lastPageId,
      viewport,
      config: {
        autoLaunch: status.autoLaunch,
        debugPort: status.debugPort,
        downloadBehavior: status.downloadBehavior,
      },
    };
  }

  /** One JPEG/PNG frame. Concurrent callers share the in-flight capture. */
  async frame({ pageId, quality = 0.6 } = {}) {
    const running = await this.browser.isRunning();
    if (!running) throw new Error('browser is not running');
    if (!this.browser.connected) await this.browser.ensure();
    const id = this.#resolvePageId(pageId);
    const page = this.#pages().find((item) => item.id === id);
    if (page && /^about:/i.test(page.url || '')) {
      throw new Error('the browser start page cannot be captured; enter an http(s) address first');
    }
    const cached = this.#frames.get(id);
    if (cached?.promise) return cached.promise;
    if (cached && Date.now() - cached.at < FRAME_MIN_INTERVAL_MS) return cached.value;
    const promise = this.browser.captureFrame({
      pageId: id,
      format: 'jpeg',
      quality: clamp(finite(quality, 0.6), 0.2, 0.9),
    }).catch((error) => {
      if (/unsupported operation/i.test(String(error && error.message))) {
        throw new Error('this page cannot be captured; enter an http(s) address first');
      }
      throw error;
    }).then((value) => {
      this.#frames.set(id, { at: value.capturedAt, value, promise: null });
      if (this.#frames.size > 20) {
        const oldest = [...this.#frames.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) this.#frames.delete(oldest[0]);
      }
      return value;
    }).finally(() => {
      const current = this.#frames.get(id);
      if (current) current.promise = null;
    });
    this.#frames.set(id, { at: cached?.at ?? 0, value: cached?.value, promise });
    return promise;
  }

  /** One human action from the panel. */
  async action(body = {}) {
    const action = String(body.action || '');
    if (action === 'launch') {
      const config = this.getConfig();
      // The sidebar's default is an isolated (headless) instance: the panel
      // is already a control surface, and a visible window would let the
      // physical mouse override the model's hover state. Headed stays an
      // explicit choice for people who want the real window.
      const headless = body.isolated === true
        ? true
        : (body.headed === true ? false : (body.headed === false ? true : config.headless));
      const result = await this.browser.launchMode({
        headless,
        restart: body.restart === true,
      });
      return { ok: true, action, result, state: await this.state() };
    }
    if (action === 'state') return { ok: true, action, state: await this.state({ pageId: body.pageId }) };

    if (action === 'new') {
      const url = body.url ? normalizeUrl(body.url) : 'about:blank';
      const result = await this.browser.newPage({ url, wait: 'interactive' });
      this.browser.lastPageId = result.pageId;
      return { ok: true, action, result };
    }

    if (action === 'navigate') {
      const url = normalizeUrl(body.url);
      const pages = this.#pages();
      const target = pages.length ? this.#resolvePageId(body.pageId) : null;
      const beforeSignature = target ? await this.browser.pageSignature(target) : null;
      const result = target
        ? await this.browser.navigate(target, { url, wait: 'interactive' })
        : await this.browser.newPage({ url, wait: 'interactive' });
      const afterSignature = beforeSignature ? await this.browser.pageSignature(target) : null;
      const pageDiff = diffSignatures(beforeSignature, afterSignature);
      return { ok: true, action, result, url, ...(pageDiff ? { pageDiff } : {}) };
    }

    const pageId = this.#resolvePageId(body.pageId);
    const tracked = ['back', 'forward', 'reload', 'click', 'wheel', 'key', 'type', 'element'].includes(action);
    const beforeSignature = tracked ? await this.browser.pageSignature(pageId) : null;
    const finish = async (result) => {
      const pageDiff = beforeSignature
        ? diffSignatures(beforeSignature, await this.browser.pageSignature(pageId))
        : null;
      return { ok: true, action, result, ...(pageDiff ? { pageDiff } : {}) };
    };
    switch (action) {
      case 'back':
      case 'forward': {
        const result = await this.browser.navigate(pageId, { direction: action });
        return finish(result);
      }
      case 'reload': {
        const result = await this.browser.reload(pageId);
        return finish(result);
      }
      case 'click': {
        const x = clamp(finite(body.x), 0, 20000);
        const y = clamp(finite(body.y), 0, 20000);
        const button = ['left', 'middle', 'right'].includes(body.button) ? body.button : 'left';
        const clickCount = clamp(Math.round(finite(body.clickCount, 1)), 1, 2);
        const result = await this.browser.click({
          pageId, x, y, button, clickCount,
          waitForNavigation: false, waitAfter: 'none',
        });
        return finish(result);
      }
      case 'wheel': {
        const result = await this.browser.wheel({
          pageId,
          x: clamp(finite(body.x), 0, 20000),
          y: clamp(finite(body.y), 0, 20000),
          dx: clamp(finite(body.dx), -5000, 5000),
          dy: clamp(finite(body.dy), -5000, 5000),
        });
        return finish(result);
      }
      case 'element': {
        const x = clamp(finite(body.x), 0, 20000);
        const y = clamp(finite(body.y), 0, 20000);
        const raw = await this.browser.evaluateOn(pageId, elementExpression(x, y), { track: false });
        return finish({ element: JSON.parse(String(raw || 'null')) });
      }
      case 'close': {
        const result = await this.browser.closePage(pageId);
        const remaining = this.#pages();
        this.browser.lastPageId = remaining[0] ? remaining[0].id : null;
        return { ok: true, action, result };
      }
      case 'key': {
        const key = String(body.key ?? '').trim().slice(0, 32);
        if (!key) throw new Error('key is empty');
        const result = await this.browser.press({ pageId, key });
        return finish(result);
      }
      case 'type': {
        const text = String(body.text ?? '').slice(0, 4000);
        if (!text) return finish({ typed: 0, pageId });
        const result = await this.browser.typeText({ pageId, text });
        return finish(result);
      }
      default:
        throw new Error(`unknown live action "${action}"`);
    }
  }
}
