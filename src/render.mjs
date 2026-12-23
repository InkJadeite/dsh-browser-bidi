// render.mjs — model-facing rendering for page text and composite results.
// Canonical tool values stay structured; only the rendered text changes.

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** Render a page-text payload as [meta] + [page] (+ [links]). */
export function renderPageText(value) {
  if (!value || typeof value !== 'object') return String(value ?? '');
  const text = String(value.text ?? '');
  const meta = ['[meta]'];
  if (value.pageId) meta.push(`pageId: ${value.pageId}`);
  if (value.url) meta.push(`url: ${oneLine(value.url)}`);
  if (value.title) meta.push(`title: ${oneLine(value.title)}`);
  meta.push(`chars: ${value.chars ?? text.length}`);
  if (value.truncated && value.totalChars !== undefined) meta.push(`totalChars: ${value.totalChars}`);
  const format = value.format || (value.source === 'markdown' ? 'markdown' : 'text');
  meta.push(`format: ${format}`);
  if (value.source) meta.push(`source: ${value.source}`);
  if (value.includeHidden) meta.push('includeHidden: true');
  if (value.truncated) meta.push('truncated: true');
  const out = [...meta, '[page]', text];
  if (Array.isArray(value.links) && value.links.length > 0) {
    out.push('[links]');
    for (const link of value.links) {
      const label = oneLine(link?.text) || '(no text)';
      const href = oneLine(link?.href);
      out.push(`- ${label.replace(/\]/g, '\\]')}${href ? ` — ${href}` : ''}`);
    }
  }
  return out.join('\n');
}

/** Replace an embedded page-text object with its Markdown block; keep the rest as JSON. */
export function renderComposite(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)
    && value.text && typeof value.text === 'object' && !Array.isArray(value.text)) {
    const { text, ...rest } = value;
    const head = Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : '';
    const block = renderPageText(text);
    return head ? `${head}\n\n${block}` : block;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)
    && value.snapshot && typeof value.snapshot === 'object' && Array.isArray(value.snapshot.lines)) {
    const { snapshot, ...rest } = value;
    const head = Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : '';
    const block = renderSnapshot(snapshot);
    return head ? `${head}\n\n${block}` : block;
  }
  return JSON.stringify(value, null, 2);
}

/** Render a snapshot payload as [meta] + [tree] instead of an escaped JSON array. */
export function renderSnapshot(value) {
  if (!value || typeof value !== 'object') return String(value ?? '');
  const meta = ['[meta]'];
  if (value.pageId) meta.push(`pageId: ${value.pageId}`);
  if (value.url) meta.push(`url: ${oneLine(value.url)}`);
  if (value.title) meta.push(`title: ${oneLine(value.title)}`);
  if (value.count !== undefined) meta.push(`lines: ${value.count}`);
  if (value.truncated) meta.push('truncated: true');
  const lines = Array.isArray(value.lines) ? value.lines : [];
  return [...meta, '[tree]', ...lines].join('\n');
}

function rectText(rect) {
  if (!rect || typeof rect !== 'object') return '';
  return `@${Math.round(Number(rect.x) || 0)},${Math.round(Number(rect.y) || 0)} `
    + `${Math.round(Number(rect.width) || 0)}x${Math.round(Number(rect.height) || 0)}`;
}

function elementLine(el) {
  if (!el || typeof el !== 'object') return '';
  const tag = String(el.tag || '').toLowerCase();
  const role = el.role && String(el.role).toLowerCase() !== tag ? `${el.role} ` : '';
  const name = oneLine(el.name).slice(0, 140);
  const id = el.id ? ` #${el.id}` : '';
  const rect = el.rect ? ` ${rectText(el.rect)}` : '';
  return `${role}${tag}${id}${name ? ` "${name}"` : ''}${rect}`.trim();
}

function listLine(items) {
  if (!Array.isArray(items) || items.length === 0) return 'none';
  return items.slice(0, 12).map((item) => {
    if (typeof item === 'string') return oneLine(item);
    if (item && typeof item === 'object') return oneLine(item.name || item.text || item.tag || JSON.stringify(item));
    return String(item);
  }).join('; ');
}

/** Render bidi_state as scannable key lines instead of pretty-printed JSON. */
export function renderState(value) {
  if (!value || typeof value !== 'object') return String(value ?? '');
  const out = ['[meta]'];
  if (value.pageId) out.push(`pageId: ${value.pageId}`);
  if (value.url) out.push(`url: ${oneLine(value.url)}`);
  out.push(`title: ${oneLine(value.title)}`);
  out.push(`ready: ${value.readyState ?? 'unknown'}`);
  if (value.viewport) out.push(`viewport: ${value.viewport.width}x${value.viewport.height} dpr=${value.viewport.dpr}`);
  if (value.scroll) {
    const s = value.scroll;
    out.push(`scroll: x=${Math.round(Number(s.x) || 0)} y=${Math.round(Number(s.y) || 0)} `
      + `doc=${Math.round(Number(s.docWidth) || 0)}x${Math.round(Number(s.docHeight) || 0)}${s.atBottom ? ' atBottom' : ''}`);
  }
  out.push(`focus: ${value.focus ? elementLine(value.focus) : 'none'}`);
  out.push(`dialogs: ${listLine(value.dialogs)}`);
  out.push(`loading: ${listLine(value.loading)}`);
  out.push(`overlays: ${listLine(value.overlays)}`);
  out.push(`topElement: ${value.topElement ? elementLine(value.topElement) : 'none'}`);
  if (value.textLength !== undefined) out.push(`textLength: ${value.textLength}`);
  return out.join('\n');
}

/** Render bidi_find matches as compact ref lines instead of nested JSON. */
export function renderFind(value) {
  if (!value || typeof value !== 'object') return String(value ?? '');
  const matches = Array.isArray(value.matches) ? value.matches : [];
  const out = ['[meta]'];
  if (value.pageId) out.push(`pageId: ${value.pageId}`);
  out.push(`matches: ${value.count ?? matches.length}`);
  out.push('[matches]');
  for (const match of matches) {
    const tag = String(match.tag || '').toLowerCase();
    const role = match.role && String(match.role).toLowerCase() !== tag ? `${match.role} ` : '';
    const selector = match.selector ? ` ${match.selector}` : '';
    const name = oneLine(match.name).slice(0, 160);
    const rect = match.rect ? ` ${rectText(match.rect)}` : '';
    const extra = match.text && match.text !== match.name ? ` — ${oneLine(match.text).slice(0, 120)}` : '';
    out.push(`${match.uid} ${role}${tag}${selector}${name ? ` "${name}"` : ''}${rect}${extra}`);
  }
  if (!matches.length) out.push('(no matches)');
  return out.join('\n');
}
