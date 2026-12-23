// page-markdown.mjs — self-contained DOM-to-Markdown serializer evaluated in
// the page realm. textExpression embeds pageMarkdownInPage.toString(), so the
// function must not reference module-level bindings.

export function pageMarkdownInPage({ includeHidden = false } = {}) {
  const SKIP = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, META: 1, LINK: 1, BASE: 1,
    SVG: 1, CANVAS: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, AUDIO: 1, VIDEO: 1,
    INPUT: 1, SELECT: 1, TEXTAREA: 1,
  };
  const BLOCK = {
    ADDRESS: 1, ARTICLE: 1, ASIDE: 1, BLOCKQUOTE: 1, DD: 1, DETAILS: 1, DIALOG: 1,
    DIV: 1, DL: 1, DT: 1, FIELDSET: 1, FIGCAPTION: 1, FIGURE: 1, FOOTER: 1, FORM: 1,
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, HEADER: 1, HR: 1, LI: 1, MAIN: 1,
    NAV: 1, OL: 1, P: 1, PRE: 1, SECTION: 1, SUMMARY: 1, TABLE: 1, UL: 1,
  };
  const root = document.body || document.documentElement;
  if (!root) return '';
  const norm = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ');
  const collapse = (value) => String(value || '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const isHidden = (el) => {
    if (includeHidden) return false;
    if (el.hidden) return true;
    const style = typeof el.getAttribute === 'function' ? el.getAttribute('style') : '';
    if (style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
    try {
      const cs = getComputedStyle(el);
      return cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse';
    } catch (error) {
      return false;
    }
  };

  function inlineChildren(el) {
    let out = '';
    for (const child of el.childNodes) out += inlineNode(child);
    return out;
  }

  function inlineNode(node) {
    if (node.nodeType === 3) return norm(node.nodeValue || '');
    if (node.nodeType !== 1) return '';
    const el = node;
    const tag = el.tagName;
    if (SKIP[tag] || isHidden(el)) return '';
    if (tag === 'BR') return '\n';
    if (tag === 'IMG') {
      const alt = norm(el.getAttribute('alt') || el.getAttribute('title') || '').trim().replace(/]/g, '\\]');
      const src = String(el.currentSrc || el.getAttribute('src') || '').trim();
      if (!src || src.indexOf('data:') === 0) return alt ? '[image: ' + alt + ']' : '';
      return '![' + alt + '](' + src + ')';
    }
    if (tag === 'A') {
      const text = inlineChildren(el).trim();
      const raw = String(el.getAttribute('href') || '').trim();
      if (!raw || /^javascript:/i.test(raw)) return text;
      let href = raw;
      try { href = new URL(raw, document.baseURI).href; } catch (error) { /* keep raw */ }
      if (!text) return href;
      return '[' + text.replace(/\n+/g, ' ') + '](' + href + ')';
    }
    if (tag === 'CODE') {
      const text = norm(el.textContent || '').trim();
      if (!text) return '';
      let ticks = '`';
      while (text.indexOf(ticks) !== -1) ticks += '`';
      const pad = text.indexOf('`') !== -1 ? ' ' : '';
      return ticks + pad + text + pad + ticks;
    }
    const inner = inlineChildren(el);
    if (tag === 'STRONG' || tag === 'B') return inner.trim() ? '**' + inner.trim() + '**' : inner;
    if (tag === 'EM' || tag === 'I') return inner.trim() ? '*' + inner.trim() + '*' : inner;
    if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') return inner.trim() ? '~~' + inner.trim() + '~~' : inner;
    return inner;
  }

  function listBlock(el, ordered) {
    const lines = [];
    let index = 0;
    for (const child of el.children) {
      if (child.tagName !== 'LI' || isHidden(child)) continue;
      index += 1;
      const marker = ordered ? index + '. ' : '- ';
      let inline = '';
      const nested = [];
      for (const part of child.childNodes) {
        if (part.nodeType === 1 && (part.tagName === 'UL' || part.tagName === 'OL')) {
          nested.push(part);
        } else if (part.nodeType === 1 && BLOCK[part.tagName]) {
          inline += ' ' + inlineChildren(part) + ' ';
        } else {
          inline += inlineNode(part);
        }
      }
      const text = collapse(inline);
      const textLines = (text || '').split('\n');
      lines.push(marker + (textLines[0] || ''));
      for (let i = 1; i < textLines.length; i += 1) lines.push(' '.repeat(marker.length) + textLines[i]);
      for (const sub of nested) {
        const subText = listBlock(sub, sub.tagName === 'OL');
        if (!subText) continue;
        for (const line of subText.split('\n')) lines.push('  ' + line);
      }
    }
    return lines.join('\n');
  }

  function tableBlock(el) {
    const rows = [];
    for (const row of el.querySelectorAll('tr')) {
      if (isHidden(row)) continue;
      let owner = row.parentElement;
      while (owner && owner.tagName !== 'TABLE') owner = owner.parentElement;
      if (owner !== el) continue;
      const cells = [];
      for (const cell of row.children) {
        if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue;
        const text = collapse(inlineChildren(cell)).replace(/\n+/g, ' ').replace(/\|/g, '\\|');
        cells.push(text || ' ');
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const width = Math.max(...rows.map((row) => row.length));
    const pad = (row) => {
      const copy = row.slice();
      while (copy.length < width) copy.push(' ');
      return '| ' + copy.join(' | ') + ' |';
    };
    const out = [pad(rows[0]), '| ' + Array.from({ length: width }, () => '---').join(' | ') + ' |'];
    for (let i = 1; i < rows.length; i += 1) out.push(pad(rows[i]));
    return out.join('\n');
  }

  function preBlock(el) {
    const codeEl = el.querySelector('code') || el;
    const cls = String(codeEl.className || '') + ' ' + String(el.className || '');
    const lang = (/\b(?:language|lang)-([\w+#.-]+)/.exec(cls) || [])[1] || '';
    const code = String(el.textContent || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
    if (!code.trim()) return '';
    let fence = '```';
    while (code.indexOf(fence) !== -1) fence += '`';
    return fence + lang + '\n' + code + '\n' + fence;
  }

  function rangeHeading(tag) {
    return tag.length === 2 && tag.charAt(0) === 'H' && tag >= 'H1' && tag <= 'H6' ? Number(tag.charAt(1)) : 0;
  }

  function blockNode(el) {
    const tag = el.tagName;
    const level = rangeHeading(tag);
    if (level) {
      const text = collapse(inlineChildren(el)).replace(/\n+/g, ' ');
      return text ? '#'.repeat(level) + ' ' + text : '';
    }
    if (tag === 'HR') return '---';
    if (tag === 'PRE') return preBlock(el);
    if (tag === 'UL' || tag === 'OL') return listBlock(el, tag === 'OL');
    if (tag === 'TABLE') return tableBlock(el);
    if (tag === 'BLOCKQUOTE') {
      const inner = walkBlocks(el).join('\n\n');
      if (!inner) return '';
      return inner.split('\n').map((line) => (line ? '> ' + line : '>')).join('\n');
    }
    if (tag === 'LI') {
      const text = collapse(inlineChildren(el));
      return text ? '- ' + text : '';
    }
    if (tag === 'DT') {
      const text = collapse(inlineChildren(el));
      return text ? '**' + text + '**' : '';
    }
    if (tag === 'P' || tag === 'SUMMARY' || tag === 'FIGCAPTION') {
      const text = collapse(inlineChildren(el));
      if (text) return tag === 'SUMMARY' ? '**' + text + '**' : text;
    }
    return walkBlocks(el).join('\n\n');
  }

  function walkBlocks(el) {
    const blocks = [];
    let buffer = '';
    const flush = () => {
      const text = collapse(buffer);
      if (text) blocks.push(text);
      buffer = '';
    };
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        buffer += norm(child.nodeValue || '');
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName;
      if (SKIP[tag] || isHidden(child)) continue;
      if (tag === 'BR') {
        buffer += '\n';
        continue;
      }
      if (!BLOCK[tag]) {
        buffer += inlineNode(child);
        continue;
      }
      flush();
      const block = blockNode(child);
      if (block) blocks.push(block);
    }
    flush();
    return blocks;
  }

  let result = walkBlocks(root).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  const pageTitle = norm(document.title || '').trim();
  if (pageTitle) {
    const heading = '# ' + pageTitle;
    const nearTop = result.split('\n').slice(0, 12).some((line) => line.trim() === heading);
    if (!nearTop) result = result ? heading + '\n\n' + result : heading;
  }
  return result;
}
