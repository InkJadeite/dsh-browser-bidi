// snapshot.mjs — page-side scripts for the snapshot / element-ref model.
// Refs live in the page realm (`window.__dshBidiRefs`) and are re-resolved at
// action time; navigation resets them, so stale refs are reported, never reused.

const REF_STORE = '__dshBidiRefs';

/** Expression building the interactive tree, returning a JSON string. */
export function snapshotExpression(maxLines, scopeSelector = '') {
  const scope = scopeSelector ? JSON.stringify(scopeSelector) : 'null';
  return `(() => {
    const LIMIT = ${Number(maxLines) || 400};
    const SCOPE = ${scope};
    const store = { els: new Map(), ids: new WeakMap(), counter: 0 };
    window.${REF_STORE} = store;
    const lines = [];
    const seen = new Set();
    const visible = (el) => {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    };
    const roleOf = (el) => {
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
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'file') return 'fileinput';
        if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      }
      return map[tag] || tag;
    };
    const isFileInput = (el) => el.tagName === 'INPUT'
      && String(el.getAttribute('type') || el.type || '').toLowerCase() === 'file';
    const nameOf = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria) return aria;
      const ph = el.getAttribute('placeholder');
      if (ph) return ph;
      const alt = el.getAttribute('alt');
      if (alt) return alt;
      if (el.value) return String(el.value).slice(0, 60);
      return (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    };
    const interactiveOf = (el) => {
      if (['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'SUMMARY', 'LABEL'].includes(el.tagName)) return true;
      if (el.getAttribute('role')) return true;
      if (el.getAttribute('tabindex') === '0') return true;
      if (el.tagName === 'DETAILS') return true;
      return false;
    };
    const push = (depth, text) => {
      if (lines.length >= LIMIT) return;
      lines.push('  '.repeat(Math.min(depth, 8)) + text);
    };
    const visit = (node, depth) => {
      if (lines.length >= LIMIT) return;
      if (node.nodeType === 3) {
        const text = (node.textContent || '').replace(/\\s+/g, ' ').trim();
        if (text && depth > 0) push(depth, 'text "' + text.slice(0, 80) + '"');
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return;
      const fileInput = isFileInput(el);
      // File inputs are usually hidden behind a styled button; keep them in the
      // tree so an upload target is discoverable without a screenshot.
      const interactive = (interactiveOf(el) && visible(el)) || fileInput;
      if (interactive && !seen.has(el)) {
        seen.add(el);
        const id = 'e' + (++store.counter);
        store.els.set(id, el);
        store.ids.set(el, id);
        let line = '[' + id + '] ' + roleOf(el) + ' "' + nameOf(el).replace(/"/g, '\\\\"') + '"';
        if (el.tagName === 'INPUT') line += ' [type=' + (el.getAttribute('type') || 'text') + ']';
        if (fileInput) {
          const accept = el.getAttribute('accept');
          if (accept) line += ' [accept=' + accept + ']';
          if (el.multiple) line += ' [multiple]';
          if (!visible(el)) line += ' [hidden]';
        }
        if (el.tagName === 'A') line += ' [href=' + (el.getAttribute('href') || '') + ']';
        if (el.disabled) line += ' [disabled]';
        push(depth, line);
      }
      const nextDepth = interactive ? depth + 1 : depth;
      if (el.shadowRoot) visit(el.shadowRoot, nextDepth);
      for (const child of el.childNodes) visit(child, nextDepth);
    };
    const root = SCOPE ? document.querySelector(SCOPE) : document.body;
    if (!root) return JSON.stringify({ lines: [], count: 0, truncated: false, error: 'scope not found' });
    visit(root, 0);
    return JSON.stringify({
      lines, count: lines.length, limit: LIMIT, truncated: lines.length >= LIMIT,
      url: location.href, title: document.title,
    });
  })()`;
}

/** Expression resolving a ref to its viewport rect and current value. */
export function resolveExpression(uid) {
  return `(() => {
    const store = window.${REF_STORE};
    const el = store && store.els.get(${JSON.stringify(uid)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({
      x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height,
      tag: el.tagName, value: el.value === undefined ? null : el.value,
      href: el.getAttribute ? el.getAttribute('href') : null,
    });
  })()`;
}

/** Expression focusing (and selecting) a ref. */
export function focusExpression(uid) {
  return `(() => {
    const store = window.${REF_STORE};
    const el = store && store.els.get(${JSON.stringify(uid)});
    if (!el) return false;
    el.focus();
    if (el.select) el.select();
    return true;
  })()`;
}

/** Expression setting a value through the native setter (long-text fallback). */
export function setValueExpression(uid, value) {
  return `(() => {
    const store = window.${REF_STORE};
    const el = store && store.els.get(${JSON.stringify(uid)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : (el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLElement.prototype);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, ${JSON.stringify(String(value))});
    else el.value = ${JSON.stringify(String(value))};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}

/** Expression reading the page text, capped, with its title and URL. */
export function textExpression(maxChars) {
  return `(() => JSON.stringify({
    url: location.href,
    title: document.title,
    text: document.body ? document.body.innerText.slice(0, ${Number(maxChars) || 20000}) : '',
  }))()`;
}

/** Expression reading the page title. */
export function titleExpression() {
  return `document.title`;
}

/** Expression waiting for text/selector absence or presence. */
export function waitExpression({ text, selector, gone }) {
  const checkText = text !== undefined ? JSON.stringify(String(text)) : 'null';
  const checkSelector = selector !== undefined ? JSON.stringify(String(selector)) : 'null';
  return `(async () => {
    const text = ${checkText};
    const selector = ${checkSelector};
    const gone = ${gone ? 'true' : 'false'};
    const present = () => {
      if (selector) {
        try { return document.querySelector(selector) !== null; } catch { return false; }
      }
      if (text) return (document.body ? document.body.innerText : '').includes(text);
      return false;
    };
    return present() !== gone;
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
