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
