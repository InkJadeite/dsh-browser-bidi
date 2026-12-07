// tools-composite.mjs — the web_* tools that collapse common multi-step flows
// into one call. They use the same primitives as bidi_* and therefore inherit
// the middleware (lease check, judge, trace).
import path from 'node:path';
import { OUTPUT_DIR } from './browser.mjs';

const objectOutput = {
  schema: { type: 'object' },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
};

const pageId = { type: 'string', description: 'Page id from bidi_list_pages.' };

function findRef(browser, pageIdValue, query, role) {
  return browser.find({ pageId: pageIdValue, query, role, limit: 5 }).then((result) => result.matches?.[0]?.uid ?? null);
}

/** Resolve an action target: explicit uid first, then a text/role lookup. */
async function resolveTarget(browser, pageIdValue, action) {
  if (action.uid) return action.uid;
  if (action.text) {
    const uid = await findRef(browser, pageIdValue, action.text, action.role);
    if (uid) return uid;
  }
  return null;
}

export function compositeTools() {
  return [
    {
      name: 'web_open',
      description: 'Open or reuse a page, navigate, wait for load, and optionally return a snapshot or text in one call.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          pageId: { type: 'string', description: 'Reuse this page instead of opening a new one.' },
          wait: { type: 'string', enum: ['none', 'interactive', 'complete'] },
          snapshot: { type: 'boolean' },
          text: { type: 'boolean' },
        },
        required: ['url'],
      },
      output: objectOutput,
      isConcurrencySafe: () => false,
      leased: true,
      run: async ({ browser, config }, args) => {
        let target = args.pageId ? await browser.navigate(args.pageId, { url: args.url, wait: args.wait || 'complete' })
          : await browser.newPage({ url: args.url, wait: args.wait || 'complete' });
        if (!target.pageId) target = { ...target, pageId: target.id };
        const result = { pageId: target.pageId, url: target.url, title: target.title };
        if (args.snapshot) result.snapshot = await browser.snapshot({ pageId: result.pageId, maxLines: config.maxSnapshotLines });
        if (args.text) result.text = await browser.text({ pageId: result.pageId, maxChars: config.maxTextChars });
        return result;
      },
    },
    {
      name: 'web_act',
      description: 'Run a batch of fill/click/press/scroll/wait/upload steps on one page; targets by uid or by visible text.',
      parameters: {
        type: 'object',
        properties: {
          pageId,
          actions: {
            type: 'array',
            description: 'Ordered steps: {op:"fill"|"click"|"press"|"scroll"|"wait"|"upload", uid?, text?, role?, selector?, files?, value?, key?, dx?, dy?, timeoutMs?}',
          },
          snapshot: { type: 'boolean' },
          text: { type: 'boolean' },
        },
        required: ['pageId', 'actions'],
      },
      output: objectOutput,
      isConcurrencySafe: () => false,
      leased: true,
      run: async ({ browser, gate, exec, config }, args) => {
        const steps = [];
        for (const [index, action] of (args.actions || []).entries()) {
          const label = `${index + 1}:${action.op}`;
          try {
            const uid = await resolveTarget(browser, args.pageId, action);
            let stepResult;
            if (action.op === 'fill') {
              if (!uid) throw new Error(`no target for ${JSON.stringify(action.text || action.uid)}`);
              stepResult = await browser.fill({ pageId: args.pageId, uid, value: action.value ?? '' });
            } else if (action.op === 'click') {
              if (!uid) throw new Error(`no target for ${JSON.stringify(action.text || action.uid)}`);
              stepResult = await browser.click({ pageId: args.pageId, uid });
            } else if (action.op === 'press') {
              stepResult = await browser.press({ pageId: args.pageId, key: action.key, uid });
            } else if (action.op === 'scroll') {
              stepResult = await browser.scroll({ pageId: args.pageId, dx: action.dx, dy: action.dy, uid });
            } else if (action.op === 'wait') {
              stepResult = await browser.waitFor({
                pageId: args.pageId, text: action.text, selector: action.selector,
                timeoutMs: action.timeoutMs || 5000,
              });
            } else if (action.op === 'upload') {
              await gate.assertUploadFiles(action.files, exec);
              stepResult = await browser.upload({
                pageId: args.pageId, uid, selector: action.selector, text: action.text,
                files: action.files,
              });
            } else {
              throw new Error(`unknown op "${action.op}"`);
            }
            steps.push({ step: label, ok: true, result: stepResult });
          } catch (error) {
            const stale = /stale ref/i.test(String(error.message));
            if (stale && action.text) {
              // One retry: re-snapshot, resolve by text again, redo the step.
              await browser.snapshot({ pageId: args.pageId, maxLines: config.maxSnapshotLines });
              const uid = await resolveTarget(browser, args.pageId, action);
              if (uid) {
                if (action.op === 'fill') {
                  steps.push({ step: label, ok: true, retried: true, result: await browser.fill({ pageId: args.pageId, uid, value: action.value ?? '' }) });
                  continue;
                }
                if (action.op === 'click') {
                  steps.push({ step: label, ok: true, retried: true, result: await browser.click({ pageId: args.pageId, uid }) });
                  continue;
                }
              }
            }
            throw new Error(`web_act ${label} failed: ${error.message}`);
          }
        }
        const result = { pageId: args.pageId, ok: true, steps };
        if (args.snapshot) result.snapshot = await browser.snapshot({ pageId: args.pageId, maxLines: config.maxSnapshotLines });
        if (args.text) result.text = await browser.text({ pageId: args.pageId, maxChars: config.maxTextChars });
        return result;
      },
    },
    {
      name: 'web_read',
      description: 'Read title, URL, body text and optionally the first links of a page.',
      parameters: {
        type: 'object',
        properties: {
          pageId, maxChars: { type: 'number' }, links: { type: 'boolean' },
        },
        required: ['pageId'],
      },
      output: objectOutput,
      isConcurrencySafe: () => true,
      cacheable: true,
      run: async ({ browser, config }, args) => {
        const page = browser.listPages().pages.find((item) => item.id === args.pageId);
        const text = await browser.text({ pageId: args.pageId, maxChars: args.maxChars || config.maxTextChars });
        const result = { pageId: args.pageId, url: page?.url ?? '', title: page?.title ?? '', text: text.text };
        if (args.links) {
          try {
            const raw = await browser.evaluateOn(args.pageId,
              `JSON.stringify([...document.querySelectorAll('a[href]')].slice(0, 30).map(a => ({ text: (a.innerText || '').trim().slice(0, 60), href: a.href })))`);
            result.links = JSON.parse(String(raw || '[]'));
          } catch {
            result.links = [];
          }
        }
        return result;
      },
    },
    {
      name: 'web_find',
      description: 'Find interactive elements by text and/or role; returns refs usable by web_act.',
      parameters: {
        type: 'object',
        properties: { pageId, query: { type: 'string' }, role: { type: 'string' }, limit: { type: 'number' } },
        required: ['pageId', 'query'],
      },
      output: objectOutput,
      isConcurrencySafe: () => true,
      cacheable: true,
      run: async ({ browser }, args) => browser.find(args),
    },
    {
      name: 'web_capture',
      description: 'Capture the viewport, full page or one element and save it as a PNG.',
      parameters: {
        type: 'object',
        properties: {
          pageId, fullPage: { type: 'boolean' }, uid: { type: 'string' }, saveTo: { type: 'string' },
        },
        required: ['pageId'],
      },
      output: objectOutput,
      isConcurrencySafe: () => false,
      run: async ({ browser, gate, exec }, args) => {
        const saveTo = String(args.saveTo || '').trim();
        const destination = saveTo
          ? (path.isAbsolute(saveTo) ? saveTo : path.join(OUTPUT_DIR, saveTo))
          : path.join(OUTPUT_DIR, 'screenshot.png');
        await gate.assertWritableDir(path.dirname(destination), exec);
        return browser.screenshot(args);
      },
    },
  ];
}
