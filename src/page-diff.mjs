// page-diff.mjs — compact, flat page deltas for tool results.
//
// Representation decision: raw text values (not Markdown) and flat arrays
// (not an expanded node tree). A model reads exact labels; a caller that
// wants the tree can still call bidi_snapshot / bidi_state.

/** Compare two signatures from BrowserManager.pageSignature(). */
export function diffSignatures(before, after) {
  if (!before || !after) return null;
  const delta = {};
  if (before.url !== after.url) delta.url = { from: before.url, to: after.url };
  if (before.title !== after.title) delta.title = { from: before.title, to: after.title };
  const added = (after.dialogs || []).filter((item) => !(before.dialogs || []).includes(item));
  const removed = (before.dialogs || []).filter((item) => !(after.dialogs || []).includes(item));
  if (added.length || removed.length) delta.dialogs = { added, removed };
  if (before.hash !== after.hash) {
    delta.content = { from: before.excerpt || '', to: after.excerpt || '' };
  }
  return Object.keys(delta).length ? delta : null;
}
