// snapshot.mjs — page-side scripts for the snapshot / element-ref model.
import { pageMarkdownInPage } from './page-markdown.mjs';
// Refs live in the page realm (`window.__dshBidiRefs`) and carry a descriptor
// (role, name, CSS path, last rect). At action time a detached ref is relocated
// through that descriptor, so a framework re-render no longer forces a fresh
// snapshot. Refs never survive a navigation: the document token changes and the
// host reports a stale ref instead of clicking an unrelated element.
//
// Design notes for the generated page code:
// - Every expression is self-contained and embeds PAGE_HELPERS.
// - Generated code uses string concatenation, not nested template literals.
// - Same-origin iframes and open shadow roots are traversed; cross-origin
//   frames are reported as such and never entered.

const REF_STORE = '__dshBidiRefs';
const REF_COUNTER = '__dshBidiCounter';
const REF_DOC = '__dshBidiDoc';

/**
 * Helpers shared by every page expression. Rectangles returned by `__absRect`
 * are in the top-level viewport coordinate space, so pointer actions work for
 * elements inside same-origin iframes too.
 */
const PAGE_HELPERS = `
  const __norm = (value) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim();
  const __lower = (value) => __norm(value).toLowerCase();
  const __docs = (doc, out, depth) => {
    out = out || [];
    depth = depth || 0;
    if (!doc || depth > 6 || out.indexOf(doc) !== -1) return out;
    out.push(doc);
    let all;
    try { all = doc.querySelectorAll('*'); } catch (error) { all = []; }
    for (const el of all) {
      if (el.shadowRoot) __docs(el.shadowRoot, out, depth + 1);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        try { if (el.contentDocument) __docs(el.contentDocument, out, depth + 1); } catch (error) { /* cross-origin */ }
      }
    }
    return out;
  };
  const __elements = () => {
    const out = [];
    for (const doc of __docs(document)) {
      let all;
      try { all = doc.querySelectorAll('*'); } catch (error) { all = []; }
      for (const el of all) out.push(el);
    }
    return out;
  };
  const __role = (el) => {
    if (!el || !el.getAttribute) return '';
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    const map = { a: 'link', button: 'button', input: 'textbox', textarea: 'textbox',
      select: 'combobox', option: 'option', h1: 'heading', h2: 'heading', h3: 'heading',
      h4: 'heading', h5: 'heading', h6: 'heading', img: 'img', nav: 'navigation',
      main: 'main', header: 'banner', footer: 'contentinfo', form: 'form', label: 'label',
      summary: 'button', details: 'group', dialog: 'dialog', table: 'table', ul: 'list',
      ol: 'list', li: 'listitem' };
    if (tag === 'input') {
      const type = String(el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'file') return 'fileinput';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'search') return 'searchbox';
    }
    return map[tag] || tag;
  };
  const __inputType = (el) => String((el && el.getAttribute && el.getAttribute('type')) || 'text').toLowerCase();
  const __isFileInput = (el) => Boolean(el) && el.tagName === 'INPUT' && __inputType(el) === 'file';
  const __joinText = (el) => {
    const parts = [];
    const walk = (node) => {
      if (node.nodeType === 3) {
        const text = __norm(node.textContent);
        if (text) parts.push(text);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return;
      if (node !== el && !__visible(node)) return;
      for (const child of node.childNodes) walk(child);
    };
    walk(el);
    return parts.join(' ');
  };
  const __name = (el) => {
    if (!el || !el.getAttribute) return '';
    const aria = el.getAttribute('aria-label');
    if (aria) return __norm(aria);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = String(labelledBy).split(/\\s+/).map((id) => {
        const node = el.ownerDocument && el.ownerDocument.getElementById(id);
        return node ? node.textContent : '';
      }).join(' ');
      if (__norm(text)) return __norm(text);
    }
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) return __norm(placeholder);
    const alt = el.getAttribute('alt');
    if (alt) return __norm(alt);
    const tag = el.tagName;
    if (tag === 'INPUT' && (__inputType(el) === 'button' || __inputType(el) === 'submit' || __inputType(el) === 'reset')) {
      if (el.value) return __norm(el.value);
    }
    const title = el.getAttribute('title');
    if (title) return __norm(title);
    const text = __norm(el.innerText || el.textContent || '');
    if (text) {
      // Inline fragments (icon rows, action lists) otherwise concatenate into
      // one unreadable word; join them with spaces for interactive elements.
      if ((__interactive(el) || (el.getAttribute && el.getAttribute('role')))
        && el.children && el.children.length) {
        const joined = __joinText(el);
        if (joined) return joined;
      }
      return text;
    }
    const nameAttr = el.getAttribute('name') || el.getAttribute('id');
    if (nameAttr) return __norm(nameAttr);
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return __norm(el.value || '');
    return '';
  };
  const __nameLite = (el) => {
    if (!el || !el.getAttribute) return '';
    return __norm(el.getAttribute('aria-label') || el.getAttribute('placeholder')
      || el.getAttribute('alt') || el.getAttribute('title') || el.value || '');
  };
  const __text = (el) => __norm((el && (el.innerText || el.textContent)) || '');
  const __interactive = (el) => {
    if (!el || !el.tagName) return false;
    const tag = el.tagName;
    if (tag === 'A' || tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      || tag === 'OPTION' || tag === 'SUMMARY' || tag === 'LABEL' || tag === 'DETAILS') return true;
    if (el.getAttribute && el.getAttribute('role')) return true;
    if (el.getAttribute && el.getAttribute('tabindex') === '0') return true;
    if (el.isContentEditable) return true;
    return false;
  };
  const __visible = (el) => {
    if (!el || !el.isConnected) return false;
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return false;
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const __absRect = (el) => {
    const rect = el.getBoundingClientRect();
    let x = rect.x;
    let y = rect.y;
    let win = el.ownerDocument && el.ownerDocument.defaultView;
    let guard = 0;
    while (win && win.frameElement && guard < 8) {
      const frame = win.frameElement;
      const frameRect = frame.getBoundingClientRect();
      x += frameRect.x + frame.clientLeft;
      y += frameRect.y + frame.clientTop;
      win = frame.ownerDocument && frame.ownerDocument.defaultView;
      guard += 1;
    }
    return { x, y, width: rect.width, height: rect.height };
  };
  const __scrollChain = (el) => {
    let win = el.ownerDocument && el.ownerDocument.defaultView;
    let guard = 0;
    while (win && win.frameElement && guard < 8) {
      try { win.frameElement.scrollIntoView({ block: 'center', inline: 'center' }); } catch (error) { /* ignore */ }
      win = win.frameElement.ownerDocument && win.frameElement.ownerDocument.defaultView;
      guard += 1;
    }
  };
  const __cssPath = (el) => {
    if (!el || el.nodeType !== 1) return '';
    try {
      // A document-level selector cannot reach inside a shadow root; callers
      // should use the uid or a text match there.
      if (el.getRootNode && el.getRootNode() !== el.ownerDocument) return '';
      if (el.id && /^[A-Za-z][\\w-]*$/.test(el.id)) return '#' + el.id;
      const parts = [];
      let node = el;
      let depth = 0;
      while (node && node.nodeType === 1 && depth < 6) {
        const tag = node.tagName.toLowerCase();
        const parent = node.parentElement;
        if (!parent) { parts.unshift(tag); break; }
        const siblings = Array.prototype.filter.call(parent.children, (child) => child.tagName === node.tagName);
        const index = siblings.indexOf(node) + 1;
        parts.unshift(siblings.length > 1 ? tag + ':nth-of-type(' + index + ')' : tag);
        node = parent;
        depth += 1;
        if (node === node.ownerDocument.body) { parts.unshift('body'); break; }
      }
      return parts.join(' > ');
    } catch (error) { return ''; }
  };
  const __meta = (el) => ({
    role: __role(el), name: __name(el), tag: el.tagName || '', selector: __cssPath(el),
    rect: __absRect(el), value: el.value === undefined ? null : el.value,
  });
  const __register = (store, el) => {
    if (!store.meta) store.meta = new Map();
    if (!store.ids) store.ids = new WeakMap();
    let id = store.ids.get(el);
    if (!id) {
      id = 'e' + (++store.counter);
      store.ids.set(el, id);
    }
    if (!store.els.has(id)) store.els.set(id, el);
    store.meta.set(id, __meta(el));
    if (store.els.size > 4000) {
      for (const key of store.els.keys()) {
        if (store.els.size <= 4000) break;
        store.els.delete(key);
        store.meta.delete(key);
      }
    }
    return id;
  };
  const __relocate = (store, uid, oldEl) => {
    const meta = store.meta && store.meta.get(uid);
    if (!meta) return null;
    const role = meta.role;
    const name = __lower(meta.name);
    if (meta.selector) {
      for (const doc of __docs(document)) {
        let found = null;
        try { found = doc.querySelector(meta.selector); } catch (error) { found = null; }
        if (found && found !== oldEl) {
          const sameName = name ? __lower(__name(found)) === name : true;
          if (sameName && (!role || __role(found) === role)) return found;
        }
      }
    }
    if (!name) return null;
    const oldRect = meta.rect || null;
    let best = null;
    let bestDistance = Infinity;
    for (const el of __elements()) {
      if (el === oldEl || !el.isConnected) continue;
      if (role && __role(el) !== role) continue;
      const labelled = el.getAttribute && el.getAttribute('aria-labelledby');
      if (!labelled && !__lower(el.textContent).includes(name) && !__lower(__nameLite(el)).includes(name)) continue;
      if (__lower(__name(el)) !== name) continue;
      if (!__visible(el)) continue;
      const rect = __absRect(el);
      let distance = 0;
      if (oldRect && oldRect.width > 0) {
        distance = Math.abs(rect.x - oldRect.x) + Math.abs(rect.y - oldRect.y);
      }
      if (distance < bestDistance) { bestDistance = distance; best = el; }
    }
    return best;
  };
  const __score = (el, needle) => {
    const own = __lower(el.innerText || el.textContent);
    const name = __lower(__name(el));
    const exact = own === needle || name === needle;
    const starts = own.startsWith(needle) || name.startsWith(needle);
    const hit = own.includes(needle) || name.includes(needle);
    let score = exact ? 0 : (starts ? 1000 : (hit ? 10000 : 20000));
    if (__interactive(el)) score -= 5000;
    const rect = el.getBoundingClientRect();
    score += Math.min(Math.max(1, rect.width * rect.height), 1e9) / 1e6;
    return score;
  };
  const __find = (spec) => {
    const limit = Math.max(1, Number(spec.limit) || 10);
    const needle = __lower(spec.text || spec.query || '');
    const role = spec.role || '';
    const selector = spec.selector || '';
    const pool = [];
    const seen = new Set();
    if (selector) {
      for (const doc of __docs(document)) {
        let list = [];
        try { list = doc.querySelectorAll(selector); } catch (error) { return { error: String(error && error.message || error), matches: [] }; }
        for (const el of list) {
          if (seen.has(el) || !__visible(el)) continue;
          seen.add(el);
          if (role && __role(el) !== role) continue;
          if (needle && !__lower(el.textContent).includes(needle)
            && !__lower(__nameLite(el)).includes(needle)) continue;
          pool.push(el);
        }
      }
      return { matches: pool.slice(0, limit) };
    }
    for (const el of __elements()) {
      if (seen.has(el)) continue;
      seen.add(el);
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
      if (role && __role(el) !== role) continue;
      if (needle) {
        const raw = __lower(el.textContent);
        const labelled = el.getAttribute && el.getAttribute('aria-labelledby');
        if (!labelled && !raw.includes(needle) && !__lower(__nameLite(el)).includes(needle)) continue;
      } else if (!role) {
        continue;
      }
      if (!__visible(el)) continue;
      pool.push(el);
    }
    const scored = pool.map((el) => ({ el, score: __score(el, needle) }));
    scored.sort((left, right) => left.score - right.score);
    return { matches: scored.slice(0, limit).map((entry) => entry.el) };
  };
  const __diagnose = (el) => {
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    const style = win ? win.getComputedStyle(el) : {};
    const local = el.getBoundingClientRect();
    const rect = __absRect(el);
    let covered = null;
    try {
      const top = el.ownerDocument.elementFromPoint(local.x + local.width / 2, local.y + local.height / 2);
      if (top && top !== el && !el.contains(top) && !top.contains(el)) {
        covered = { tag: top.tagName, role: __role(top), name: __name(top).slice(0, 80) };
      }
    } catch (error) { covered = null; }
    return {
      tag: el.tagName, role: __role(el), name: __name(el).slice(0, 120), text: __text(el).slice(0, 120),
      rect, display: style.display, visibility: style.visibility, opacity: style.opacity,
      pointerEvents: style.pointerEvents,
      inViewport: rect.x + rect.width > 0 && rect.y + rect.height > 0
        && rect.x < window.innerWidth && rect.y < window.innerHeight,
      covered,
    };
  };
  const __store = () => {
    const docToken = window.${REF_DOC}
      || (window.${REF_DOC} = 'd' + Math.random().toString(36).slice(2) + Date.now().toString(36));
    const store = window.${REF_STORE}
      || (window.${REF_STORE} = { els: new Map(), ids: new WeakMap(), meta: new Map(),
        counter: Number(window.${REF_COUNTER}) || 0, doc: docToken });
    if (!store.doc) store.doc = docToken;
    if (!store.meta) store.meta = new Map();
    if (!store.ids) store.ids = new WeakMap();
    if (!store.els) store.els = new Map();
    return store;
  };
  const __describe = (el) => el ? ({
    tag: el.tagName, role: __role(el), name: __name(el).slice(0, 100),
    id: el.id || '', className: String(el.className || '').slice(0, 100),
    rect: __absRect(el),
  }) : null;
`;

/** Expression building the interactive tree, returning a JSON string. */
export function snapshotExpression(maxLines, scopeSelector = '', { includeFrames = true } = {}) {
  const scope = scopeSelector ? JSON.stringify(scopeSelector) : 'null';
  return `(() => {
    ${PAGE_HELPERS}
    const LIMIT = ${Number(maxLines) || 400};
    const SCOPE = ${scope};
    const INCLUDE_FRAMES = ${includeFrames ? 'true' : 'false'};
    const store = __store();
    const lines = [];
    const refs = {};
    const seen = new Set();
    const seenDocs = new Set([document]);
    window.${REF_STORE} = store;
    const remember = (el) => {
      const id = __register(store, el);
      refs[id] = store.meta.get(id) || __meta(el);
      return id;
    };
    const push = (depth, text) => {
      if (lines.length >= LIMIT) return;
      lines.push('  '.repeat(Math.min(depth, 8)) + text);
    };
    const visit = (node, depth, suppressText) => {
      if (lines.length >= LIMIT) return;
      if (node.nodeType === 11) {
        for (const child of node.childNodes) visit(child, depth, suppressText);
        return;
      }
      if (node.nodeType === 3) {
        const text = __norm(node.textContent);
        if (!suppressText && text && depth > 0) push(depth, 'text "' + text.slice(0, 80) + '"');
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return;
      const fileInput = __isFileInput(el);
      // File inputs are usually hidden behind a styled button; keep them in the
      // tree so an upload target is discoverable without a screenshot.
      const interactive = (__interactive(el) && __visible(el)) || fileInput;
      if (interactive && !seen.has(el)) {
        seen.add(el);
        const id = remember(el);
        const meta = store.meta.get(id) || __meta(el);
        let line = '[' + id + '] ' + meta.role + ' "' + String(meta.name || '').replace(/"/g, '\\\\"') + '"';
        if (el.tagName === 'INPUT') line += ' [type=' + (el.getAttribute('type') || 'text') + ']';
        if (fileInput) {
          const accept = el.getAttribute('accept');
          if (accept) line += ' [accept=' + accept + ']';
          if (el.multiple) line += ' [multiple]';
          if (!__visible(el)) line += ' [hidden]';
        }
        if (el.tagName === 'A') line += ' [href=' + (el.getAttribute('href') || '') + ']';
        if (el.disabled) line += ' [disabled]';
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
          const value = String(el.value || '');
          if (value) line += ' [value="' + value.slice(0, 60).replace(/"/g, '\\\\"') + '"]';
        }
        push(depth, line);
      }
      const nextDepth = interactive ? depth + 1 : depth;
      // The parent line already carries the element's full text; repeating it
      // as child text lines doubles the snapshot for no new information.
      const childSuppress = suppressText || interactive;
      if (el.shadowRoot) visit(el.shadowRoot, nextDepth, childSuppress);
      for (const child of el.childNodes) visit(child, nextDepth, childSuppress);
      if (INCLUDE_FRAMES && depth < 8 && (tag === 'IFRAME' || tag === 'FRAME')) {
        let inner = null;
        try { inner = el.contentDocument; } catch (error) { inner = null; }
        push(depth, 'frame "' + String(el.getAttribute('src') || '').slice(0, 80) + '"'
          + (inner ? '' : ' [cross-origin]'));
        if (inner && !seenDocs.has(inner)) {
          seenDocs.add(inner);
          if (inner.documentElement) visit(inner.documentElement, nextDepth + 1, childSuppress);
        }
      }
    };
    let root = document.body;
    if (SCOPE) {
      root = null;
      for (const doc of __docs(document)) {
        try { root = doc.querySelector(SCOPE); } catch (error) { root = null; }
        if (root) break;
      }
    }
    if (!root) return JSON.stringify({ lines: [], count: 0, truncated: false, error: 'scope not found', doc: store.doc });
    visit(root, 0, false);
    window.${REF_COUNTER} = store.counter;
    return JSON.stringify({
      lines, count: lines.length, limit: LIMIT, truncated: lines.length >= LIMIT,
      url: location.href, title: document.title, doc: store.doc, refs,
    });
  })()`;
}

/**
 * Resolve one action target. Resolution order: uid (with automatic relocation
 * when the node was replaced by a re-render), CSS selector + index, then
 * role/text through a DOM-wide search. Returns JSON: ok/uid/rect/role/name or a
 * failure reason plus diagnostics the host can put into its error message.
 */
export function locateExpression({
  uid, selector, text, role, index = 0, needVisible = true, doc = '',
  expectName = '', expectRole = '',
} = {}) {
  const spec = JSON.stringify({
    uid: String(uid || ''), selector: String(selector || ''), text: String(text || ''),
    role: String(role || ''), index: Math.max(0, Number(index) || 0),
    needVisible: needVisible !== false, doc: String(doc || ''),
    expectName: String(expectName || ''), expectRole: String(expectRole || ''),
  });
  return `(() => {
    ${PAGE_HELPERS}
    const SPEC = ${spec};
    const store = __store();
    const finish = (el, via) => {
      if (!el || !el.isConnected) return null;
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (error) { /* ignore */ }
      __scrollChain(el);
      if (SPEC.needVisible && !__visible(el)) {
        return JSON.stringify({ ok: false, reason: 'not-visible', uid: SPEC.uid || null,
          meta: (store.meta && store.meta.get(SPEC.uid)) || null, diagnostics: __diagnose(el), doc: store.doc });
      }
      const actualRole = __role(el);
      const actualName = __name(el);
      if (SPEC.expectRole && actualRole !== SPEC.expectRole) {
        return JSON.stringify({ ok: false, reason: 'expect-mismatch',
          expected: { role: SPEC.expectRole, name: SPEC.expectName || null },
          actual: { role: actualRole, name: actualName },
          diagnostics: __diagnose(el), doc: store.doc });
      }
      if (SPEC.expectName && !__lower(actualName).includes(__lower(SPEC.expectName))) {
        return JSON.stringify({ ok: false, reason: 'expect-mismatch',
          expected: { role: SPEC.expectRole || null, name: SPEC.expectName },
          actual: { role: actualRole, name: actualName },
          diagnostics: __diagnose(el), doc: store.doc });
      }
      const id = __register(store, el);
      window.${REF_COUNTER} = store.counter;
      return JSON.stringify({ ok: true, uid: id, via, doc: store.doc, rect: __absRect(el),
        tag: el.tagName, role: __role(el), name: __name(el),
        value: el.value === undefined ? null : el.value });
    };
    const docChanged = Boolean(SPEC.doc && SPEC.doc !== store.doc);
    if (SPEC.uid && !docChanged) {
      const el = store.els.get(SPEC.uid) || null;
      if (el && el.isConnected) return finish(el, 'uid');
      if (el) {
        const found = __relocate(store, SPEC.uid, el);
        if (found) { store.els.set(SPEC.uid, found); store.ids.set(found, SPEC.uid); return finish(found, 'relocated'); }
      }
      if (!SPEC.selector && !SPEC.text && !SPEC.role) {
        return JSON.stringify({ ok: false, stale: true, reason: el ? 'ref-detached' : 'ref-unknown',
          uid: SPEC.uid, meta: (store.meta && store.meta.get(SPEC.uid)) || null, doc: store.doc });
      }
    }
    if (SPEC.uid && docChanged && !SPEC.selector && !SPEC.text && !SPEC.role) {
      return JSON.stringify({ ok: false, stale: true, reason: 'document-changed', uid: SPEC.uid, doc: store.doc });
    }
    if (SPEC.selector) {
      if (SPEC.text || SPEC.role) {
        const combined = __find({
          selector: SPEC.selector, text: SPEC.text, role: SPEC.role, limit: SPEC.index + 1,
        });
        if (combined.error) {
          return JSON.stringify({ ok: false, reason: 'bad-selector', message: combined.error, doc: store.doc });
        }
        if (combined.matches[SPEC.index]) return finish(combined.matches[SPEC.index], 'selector');
      } else {
        for (const frameDoc of __docs(document)) {
          let list = [];
          try { list = frameDoc.querySelectorAll(SPEC.selector); } catch (error) {
            return JSON.stringify({ ok: false, reason: 'bad-selector', message: String(error && error.message || error), doc: store.doc });
          }
          if (list[SPEC.index]) return finish(list[SPEC.index], 'selector');
        }
      }
    }
    if (SPEC.text || SPEC.role) {
      const found = __find({ text: SPEC.text, role: SPEC.role, limit: SPEC.index + 1 }).matches[SPEC.index] || null;
      if (found) return finish(found, 'text');
    }
    return JSON.stringify({ ok: false, reason: 'not-found', uid: SPEC.uid || null,
      meta: (store.meta && store.meta.get(SPEC.uid)) || null, doc: store.doc });
  })()`;
}

/** Expression focusing (and selecting) a ref; returns JSON, relocating stale refs. */
export function focusExpression(uid, doc = '') {
  return `(() => {
    ${PAGE_HELPERS}
    const store = __store();
    const UID = ${JSON.stringify(String(uid))};
    const DOC = ${JSON.stringify(String(doc || ''))};
    if (DOC && DOC !== store.doc) {
      return JSON.stringify({ ok: false, stale: true, reason: 'document-changed', doc: store.doc });
    }
    let el = store.els.get(UID) || null;
    let via = 'uid';
    if (!el || !el.isConnected) {
      el = __relocate(store, UID, el);
      via = 'relocated';
    }
    if (!el) return JSON.stringify({ ok: false, stale: true, reason: 'ref-unknown', doc: store.doc });
    store.els.set(UID, el);
    store.ids.set(el, UID);
    store.meta.set(UID, __meta(el));
    try { el.focus({ preventScroll: true }); } catch (error) { try { el.focus(); } catch (ignored) { /* ignore */ } }
    try { if (el.select) el.select(); } catch (error) { /* number/date inputs */ }
    return JSON.stringify({ ok: true, uid: UID, via, doc: store.doc, tag: el.tagName,
      contentEditable: Boolean(el.isContentEditable) });
  })()`;
}

/** Expression setting a value through the native setter (long-text fallback). */
export function setValueExpression(uid, value, doc = '') {
  return `(() => {
    ${PAGE_HELPERS}
    const store = __store();
    const UID = ${JSON.stringify(String(uid))};
    const DOC = ${JSON.stringify(String(doc || ''))};
    const VALUE = ${JSON.stringify(String(value))};
    if (DOC && DOC !== store.doc) {
      return JSON.stringify({ ok: false, stale: true, reason: 'document-changed', doc: store.doc });
    }
    let el = store.els.get(UID) || null;
    if (el && !el.isConnected) { el = __relocate(store, UID, el); if (el) { store.els.set(UID, el); store.ids.set(el, UID); } }
    if (!el) return JSON.stringify({ ok: false, stale: true, reason: 'ref-unknown', doc: store.doc });
    if (el.isContentEditable) {
      el.focus();
      el.textContent = VALUE;
      const win = el.ownerDocument && el.ownerDocument.defaultView;
      const InputCtor = (win && win.InputEvent) || InputEvent;
      const EventCtor = (win && win.Event) || Event;
      el.dispatchEvent(new InputCtor('input', { bubbles: true, inputType: 'insertText', data: VALUE }));
      el.dispatchEvent(new EventCtor('change', { bubbles: true }));
      return JSON.stringify({ ok: true, kind: 'contenteditable', length: VALUE.length, doc: store.doc });
    }
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    const Proto = win || window;
    const proto = (win && win.HTMLTextAreaElement && el instanceof win.HTMLTextAreaElement)
      ? win.HTMLTextAreaElement.prototype
      : ((win && win.HTMLInputElement && el instanceof win.HTMLInputElement)
        ? win.HTMLInputElement.prototype : Proto.HTMLElement.prototype);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, VALUE);
    else el.value = VALUE;
    const EventCtor = (win && win.Event) || Event;
    el.dispatchEvent(new EventCtor('input', { bubbles: true }));
    el.dispatchEvent(new EventCtor('change', { bubbles: true }));
    return JSON.stringify({ ok: true, kind: 'value', length: VALUE.length, doc: store.doc });
  })()`;
}

/**
 * Expression reading the page text, capped, with its title and URL.
 * `includeHidden` clones the body and reads it detached, which includes text
 * inside collapsed/`display:none` sections (innerText alone skips those).
 */
export function textExpression(maxChars, { includeHidden = false, format = 'markdown' } = {}) {
  const limit = Number(maxChars) || 20000;
  const hidden = includeHidden ? 'true' : 'false';
  if (format === 'markdown') {
    return `(() => {
      const toMarkdown = ${pageMarkdownInPage.toString()};
      const full = toMarkdown({ includeHidden: ${hidden} });
      return JSON.stringify({
        url: location.href, title: document.title, text: full.slice(0, ${limit}),
        totalChars: full.length, truncated: full.length > ${limit},
        source: 'markdown', format: 'markdown',
      });
    })()`;
  }
  return `(() => {
    const root = document.body || document.documentElement;
    if (!root) return JSON.stringify({ url: location.href, title: document.title, text: '', source: 'none' });
    let text = '';
    let source = 'innerText';
    if (${hidden}) {
      const clone = root.cloneNode(true);
      for (const node of clone.querySelectorAll('script,style,noscript,template')) node.remove();
      try { text = clone.innerText || ''; } catch (error) { text = ''; }
      if (text) source = 'clone.innerText';
      else { text = clone.textContent || ''; source = 'clone.textContent'; }
      text = text.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n');
    } else {
      text = root.innerText || '';
    }
    const full = String(text || '');
    return JSON.stringify({
      url: location.href, title: document.title, text: full.slice(0, ${limit}),
      totalChars: full.length, truncated: full.length > ${limit}, source, format: 'text',
    });
  })()`;
}

/** Expression reading the page title. */
export function titleExpression() {
  return `document.title`;
}

/** Expression waiting for text/selector absence or presence. */
export function waitExpression({ text, selector, gone }) {
  const checkText = text !== undefined ? JSON.stringify(String(text)) : 'null';
  const checkSelector = selector !== undefined ? JSON.stringify(String(selector)) : 'null';
  return `(() => {
    const text = ${checkText};
    const selector = ${checkSelector};
    const gone = ${gone ? 'true' : 'false'};
    const present = () => {
      if (selector) {
        try { return document.querySelector(selector) !== null; } catch { return false; }
      }
      if (text) return (document.body ? (document.body.innerText || document.body.textContent || '') : '').includes(text);
      return false;
    };
    return present() !== gone;
  })()`;
}

/**
 * Expression resolving after DOM mutations have been quiet for `quietMs`
 * (MutationObserver), or after `timeoutMs` at the latest. The promise never
 * rejects: a timeout still returns the current state so callers can proceed.
 */
export function stabilityExpression({ quietMs = 200, timeoutMs = 3000, selector } = {}) {
  const quiet = Math.max(0, Number(quietMs) || 0);
  const timeout = Math.max(quiet, Number(timeoutMs) || 0);
  const target = selector ? JSON.stringify(String(selector)) : 'null';
  return `(async () => {
    const QUIET = ${quiet};
    const TIMEOUT = ${timeout};
    const SELECTOR = ${target};
    const target = SELECTOR ? document.querySelector(SELECTOR) : document.documentElement;
    if (!target) return JSON.stringify({ stable: false, reason: 'target-missing' });
    const startedAt = Date.now();
    return await new Promise((resolve) => {
      let done = false;
      let quietTimer = null;
      let hardTimer = null;
      let mutations = 0;
      let observer = null;
      const finish = (reason) => {
        if (done) return;
        done = true;
        try { if (observer) observer.disconnect(); } catch (error) { /* ignore */ }
        clearTimeout(quietTimer);
        clearTimeout(hardTimer);
        resolve(JSON.stringify({ stable: true, reason, mutations, waitedMs: Date.now() - startedAt, url: location.href }));
      };
      observer = new MutationObserver((records) => {
        mutations += records.length;
        clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish('quiet'), QUIET);
      });
      observer.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
      quietTimer = setTimeout(() => finish('quiet'), QUIET);
      hardTimer = setTimeout(() => finish('timeout'), TIMEOUT);
    });
  })()`;
}

/**
 * DOM-wide find by text, role and/or CSS selector. Returns refs plus bounding
 * boxes (top-level viewport coordinates) so callers can click or scroll them.
 */
export function findExpression({ query, text, role, selector, limit = 10 } = {}) {
  const spec = JSON.stringify({
    text: String(text || query || ''), role: String(role || ''), selector: String(selector || ''),
    limit: Math.max(1, Math.min(50, Number(limit) || 10)),
  });
  return `(() => {
    ${PAGE_HELPERS}
    const SPEC = ${spec};
    const store = __store();
    const found = __find(SPEC);
    if (found.error) return JSON.stringify({ matches: [], error: found.error, doc: store.doc });
    const matches = found.matches.map((el) => {
      const id = __register(store, el);
      const meta = store.meta.get(id) || __meta(el);
      return { uid: id, role: meta.role, name: meta.name, tag: meta.tag, selector: meta.selector,
        rect: meta.rect, text: __text(el).slice(0, 120) };
    });
    window.${REF_COUNTER} = store.counter;
    return JSON.stringify({ matches, count: matches.length, doc: store.doc, url: location.href, title: document.title });
  })()`;
}

/**
 * Compact page state: focus, open dialogs, loading indicators, overlays that
 * cover the viewport centre, scroll position and document readiness.
 */
export function stateExpression() {
  return `(() => {
    ${PAGE_HELPERS}
    const dialogs = [];
    const dialogNodes = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], .modal, .modal-dialog, .ant-modal, .ivu-modal');
    for (const el of dialogNodes) {
      if (dialogs.length >= 8) break;
      if (__visible(el)) dialogs.push(__describe(el));
    }
    const loading = [];
    const busyNodes = document.querySelectorAll('[aria-busy="true"], [role="progressbar"], .loading, .spinner, .ivu-spin, .ant-spin');
    for (const el of busyNodes) {
      if (loading.length >= 6) break;
      if (__visible(el)) loading.push(__describe(el));
    }
    const overlays = [];
    let topElement = null;
    try { topElement = document.elementFromPoint(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)); } catch (error) { topElement = null; }
    let node = topElement;
    let guard = 0;
    while (node && node !== document.documentElement && guard < 10) {
      try {
        const style = window.getComputedStyle(node);
        if (style.position === 'fixed' || style.position === 'absolute') {
          const rect = node.getBoundingClientRect();
          if (rect.width >= window.innerWidth * 0.5 && rect.height >= window.innerHeight * 0.5) {
            overlays.push(__describe(node));
            if (overlays.length >= 4) break;
          }
        }
      } catch (error) { /* ignore */ }
      node = node.parentElement;
      guard += 1;
    }
    const doc = document.documentElement;
    const active = document.activeElement;
    return JSON.stringify({
      url: location.href, title: document.title, readyState: document.readyState,
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      scroll: {
        x: window.scrollX, y: window.scrollY,
        docWidth: doc ? doc.scrollWidth : 0, docHeight: doc ? doc.scrollHeight : 0,
        atBottom: doc ? window.scrollY + window.innerHeight >= doc.scrollHeight - 2 : false,
      },
      focus: active && active !== document.body && active !== document.documentElement ? __describe(active) : null,
      dialogs, loading, overlays,
      topElement: topElement ? __describe(topElement) : null,
      textLength: document.body ? (document.body.innerText || '').length : 0,
    });
  })()`;
}

/**
 * Compact change signature: URL, title, visible dialog labels and a rolling
 * hash over the rendered text with a short excerpt. The hash is what makes a
 * re-render that keeps the URL visible; the excerpt is what the model reads.
 */
export function signatureExpression() {
  return `(() => {
    ${PAGE_HELPERS}
    const dialogs = [];
    const nodes = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    for (const el of nodes) {
      if (dialogs.length >= 5) break;
      if (!__visible(el)) continue;
      const label = __name(el) || __joinText(el).slice(0, 120);
      if (label && dialogs.indexOf(label) === -1) dialogs.push(label);
    }
    const text = document.body ? (document.body.innerText || '') : '';
    const full = text.slice(0, 200000);
    let hash = 5381;
    for (let i = 0; i < full.length; i += 1) hash = ((hash << 5) + hash + full.charCodeAt(i)) | 0;
    return JSON.stringify({
      url: location.href, title: document.title, dialogs,
      length: text.length,
      hash: 'h' + (hash >>> 0).toString(16),
      excerpt: text.replace(/\\s+/g, ' ').trim().slice(0, 120),
    });
  })()`;
}

/** What one ref actually holds, for the read-back after a fill. */
export function valueExpression(uid) {
  return `(() => {
    ${PAGE_HELPERS}
    const store = __store();
    const el = store.els.get(${JSON.stringify(String(uid))}) || null;
    if (!el || !el.isConnected) return JSON.stringify({ ok: false });
    const value = el.value === undefined || el.value === null
      ? (el.isContentEditable ? (el.innerText || el.textContent || '') : (el.textContent || ''))
      : String(el.value);
    return JSON.stringify({ ok: true, value });
  })()`;
}

/**
 * Scroll the window or a target container. `pages` is a fraction of the
 * viewport (or of the target's client height) added to dy.
 */
export function scrollExpression({ uid, selector, text, role, dx = 0, dy = 0, pages = 0 } = {}) {
  const spec = JSON.stringify({
    uid: String(uid || ''), selector: String(selector || ''), text: String(text || ''),
    role: String(role || ''), dx: Number(dx) || 0, dy: Number(dy) || 0, pages: Number(pages) || 0,
  });
  return `(() => {
    ${PAGE_HELPERS}
    const SPEC = ${spec};
    const store = __store();
    let el = null;
    if (SPEC.uid) {
      el = store.els.get(SPEC.uid) || null;
      if (el && !el.isConnected) el = __relocate(store, SPEC.uid, el);
      if (el) { store.els.set(SPEC.uid, el); store.ids.set(el, SPEC.uid); }
    }
    if (!el && SPEC.selector) {
      for (const doc of __docs(document)) {
        try { el = doc.querySelector(SPEC.selector); } catch (error) {
          return JSON.stringify({ scrolled: false, error: 'bad-selector', message: String(error && error.message || error) });
        }
        if (el) break;
      }
    }
    if (!el && (SPEC.text || SPEC.role)) el = __find({ text: SPEC.text, role: SPEC.role, limit: 1 }).matches[0] || null;
    if (!el && SPEC.uid && !SPEC.selector && !SPEC.text && !SPEC.role) {
      return JSON.stringify({ scrolled: false, error: 'ref-unknown', uid: SPEC.uid });
    }
    let container = 'window';
    if (el) {
      container = 'element';
      if (SPEC.dx || SPEC.dy || SPEC.pages) {
        // Climb to the nearest scrollable ancestor so scrolling a field inside
        // an inner panel moves the panel, not the (non-scrollable) field.
        const win = el.ownerDocument && el.ownerDocument.defaultView;
        let scroller = el;
        let hops = 0;
        while (scroller && scroller !== el.ownerDocument.documentElement && hops < 8) {
          try {
            const style = win.getComputedStyle(scroller);
            const scrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll'
              || style.overflowX === 'auto' || style.overflowX === 'scroll')
              && (scroller.scrollHeight > scroller.clientHeight + 1
                || scroller.scrollWidth > scroller.clientWidth + 1);
            if (scrollable) break;
          } catch (error) { /* ignore */ }
          scroller = scroller.parentElement;
          hops += 1;
        }
        const target = scroller || el;
        const height = target.clientHeight || win.innerHeight || window.innerHeight;
        target.scrollBy({ left: SPEC.dx, top: SPEC.dy + SPEC.pages * height, behavior: 'instant' });
        container = target === el ? 'element' : 'ancestor';
      } else {
        try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (error) { /* ignore */ }
        __scrollChain(el);
        container = 'element-into-view';
      }
    } else {
      window.scrollBy({ left: SPEC.dx, top: SPEC.dy + SPEC.pages * window.innerHeight, behavior: 'instant' });
    }
    const id = el ? __register(store, el) : null;
    if (el) window.${REF_COUNTER} = store.counter;
    return JSON.stringify({ scrolled: true, container, uid: id, scrollX: window.scrollX, scrollY: window.scrollY,
      docHeight: document.documentElement ? document.documentElement.scrollHeight : 0,
      innerHeight: window.innerHeight, doc: store.doc });
  })()`;
}

/**
 * Set a native `<select>` through its value/label/option index and fire the
 * input/change events controlled components listen to.
 */
export function selectExpression(uid, { value, label, index = 0 } = {}) {
  return `(() => {
    ${PAGE_HELPERS}
    const store = __store();
    const UID = ${JSON.stringify(String(uid))};
    let el = store.els.get(UID) || null;
    if (el && !el.isConnected) { el = __relocate(store, UID, el); if (el) { store.els.set(UID, el); store.ids.set(el, UID); } }
    if (!el) return JSON.stringify({ ok: false, reason: 'ref-unknown' });
    if (!el.tagName || el.tagName !== 'SELECT') return JSON.stringify({ ok: false, reason: 'not-a-select', tag: el.tagName });
    const options = Array.prototype.slice.call(el.options || []);
    const wantedValue = ${value === undefined || value === null ? 'null' : JSON.stringify(String(value))};
    const wantedLabel = ${label === undefined || label === null ? 'null' : JSON.stringify(String(label))};
    const wantedIndex = ${Number(index) || 0};
    let option = null;
    if (wantedValue !== null) option = options.find((item) => item.value === wantedValue) || null;
    if (!option && wantedLabel !== null) {
      const needle = __lower(wantedLabel);
      option = options.find((item) => __lower(item.textContent) === needle) || null;
      if (!option) option = options.find((item) => __lower(item.textContent).includes(needle)) || null;
    }
    if (!option && wantedValue === null && wantedLabel === null) option = options[wantedIndex] || null;
    if (!option) return JSON.stringify({ ok: false, reason: 'option-not-found',
      options: options.slice(0, 12).map((item) => ({ value: item.value, text: __norm(item.textContent) })) });
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    const SelectCtor = (win && win.HTMLSelectElement) || HTMLSelectElement;
    const setter = Object.getOwnPropertyDescriptor(SelectCtor.prototype, 'value');
    if (setter && setter.set) setter.set.call(el, option.value); else el.value = option.value;
    const EventCtor = (win && win.Event) || Event;
    el.dispatchEvent(new EventCtor('input', { bubbles: true }));
    el.dispatchEvent(new EventCtor('change', { bubbles: true }));
    return JSON.stringify({ ok: true, value: el.value, text: __norm(option.textContent) });
  })()`;
}

/**
 * Expression returning the page's file input for an upload. Resolution order:
 * a snapshot uid (the ref itself or its form/label neighbourhood), then a CSS
 * selector (the input or a container), then visible text of a button/label,
 * then a lone file input on the page. Returns the element itself so the BiDi
 * caller can turn it into a shared reference.
 */
export function fileInputExpression({ uid, selector, text } = {}) {
  return `(() => {
    const isFile = (el) => Boolean(el) && el.tagName === 'INPUT'
      && String(el.getAttribute('type') || el.type || '').toLowerCase() === 'file';
    const near = (el) => {
      if (!el) return null;
      if (isFile(el)) return el;
      const forId = el.getAttribute && el.getAttribute('for');
      if (forId) {
        const linked = document.getElementById(forId);
        if (isFile(linked)) return linked;
      }
      if (el.control && isFile(el.control)) return el.control;
      const form = el.closest && el.closest('form');
      if (form) {
        const inForm = form.querySelector('input[type="file"]');
        if (inForm) return inForm;
      }
      const own = el.querySelector && el.querySelector('input[type="file"]');
      if (own) return own;
      let up = el.parentElement;
      let depth = 0;
      while (up && depth < 4) {
        const found = up.querySelector && up.querySelector('input[type="file"]');
        if (found) return found;
        up = up.parentElement;
        depth += 1;
      }
      return null;
    };
    const byUid = (id) => {
      const store = window.${REF_STORE};
      const el = store && store.els.get(String(id || ''));
      return el ? near(el) : null;
    };
    const bySelector = (sel) => {
      if (!sel) return null;
      try {
        const el = document.querySelector(sel);
        return el ? near(el) : null;
      } catch { return null; }
    };
    const byText = (needle) => {
      const wanted = String(needle || '').toLowerCase().trim();
      if (!wanted) return null;
      const nodes = [...document.querySelectorAll('label,button,[role="button"],[role="link"],a,div,span,p')];
      for (const node of nodes) {
        const label = (node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (!label || !label.includes(wanted)) continue;
        const found = near(node);
        if (found) return found;
      }
      return null;
    };
    let target = byUid(${JSON.stringify(String(uid || ''))})
      || bySelector(${JSON.stringify(String(selector || ''))})
      || byText(${JSON.stringify(String(text || ''))});
    if (!target) {
      const all = [...document.querySelectorAll('input[type="file"]')];
      target = all.length === 1 ? all[0] : null;
    }
    return target || null;
  })()`;
}

/** Expression reading the target file input's current files as JSON. */
export function fileInputStateExpression(inputExpression) {
  return `(() => {
    const el = ${inputExpression};
    if (!el) return null;
    return JSON.stringify({
      name: el.name || '',
      accept: el.getAttribute('accept') || '',
      multiple: Boolean(el.multiple),
      files: [...el.files].map((file) => ({ name: file.name, size: file.size, type: file.type })),
    });
  })()`;
}

/**
 * Expression returning a compact content signature for change watches:
 * URL, title, a rolling hash over the rendered text, and a short excerpt.
 */
export function contentSignatureExpression(selector) {
  const target = selector === undefined ? 'null' : JSON.stringify(String(selector || ''));
  return `(() => {
    const SELECTOR = ${target};
    const el = SELECTOR ? document.querySelector(SELECTOR) : document.body;
    const text = el ? (el.innerText || el.textContent || '') : '';
    const full = text.slice(0, 200000);
    let hash = 5381;
    for (let i = 0; i < full.length; i += 1) hash = ((hash << 5) + hash + full.charCodeAt(i)) | 0;
    return JSON.stringify({
      url: location.href,
      title: document.title,
      length: text.length,
      hash: 'h' + (hash >>> 0).toString(16),
      text: text.replace(/\\s+/g, ' ').trim().slice(0, 280),
    });
  })()`;
}
