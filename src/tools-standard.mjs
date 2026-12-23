// tools-standard.mjs — the bidi_* tool definitions. Every definition goes
// through the Pipeline by construction (index.mjs wraps them).
import path from 'node:path';
import { OUTPUT_DIR } from './browser.mjs';
import { renderFind, renderPageText, renderSnapshot, renderState } from './render.mjs';

const objectOutput = {
  schema: { type: 'object' },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
};

const textOutput = {
  schema: objectOutput.schema,
  render: (_args, value) => [{ type: 'text', text: renderPageText(value) }],
};

const snapshotOutput = {
  schema: objectOutput.schema,
  render: (_args, value) => [{ type: 'text', text: renderSnapshot(value) }],
};

const stateOutput = {
  schema: objectOutput.schema,
  render: (_args, value) => [{ type: 'text', text: renderState(value) }],
};

const findOutput = {
  schema: objectOutput.schema,
  render: (_args, value) => [{ type: 'text', text: renderFind(value) }],
};

const pageId = { type: 'string', description: 'Page id; omit for the last touched page.' };

/** Stated reason for an operation the optional safety check may veto. */
const intent = { type: 'string', description: 'Reason for this operation (optional guard input).' };

/** Build one standard tool definition. */
function tool(name, description, parameters, run, extra = {}) {
  return {
    name, description, parameters,
    output: extra.output || objectOutput,
    isConcurrencySafe: () => Boolean(extra.concurrent),
    leased: extra.leased !== false,
    run,
  };
}

export function standardTools() {
  return [
    tool('bidi_launch', 'Launch the configured Firefox and establish a BiDi session (idempotent; works even when autoLaunch is off).', {
      type: 'object', properties: {},
    }, async ({ browser }) => {
      await browser.ensure({ force: true });
      return browser.status();
    }, { leased: false }),

    tool('bidi_status', 'Connection, page count, event buffers, leases and middleware stats.', {
      type: 'object', properties: {},
    }, async ({ browser, leases, stats }) => ({
      ...browser.status(), leases: leases.list(), pipeline: stats?.() ?? null,
    }), { leased: false, concurrent: true }),

    tool('bidi_state', 'Compact page state: readiness, focus, DOM dialogs/modals, loading, overlays and scroll; often replaces a screenshot.', {
      type: 'object', properties: { pageId }, required: ['pageId'],
    }, async ({ browser }, args) => browser.state({ pageId: args.pageId }), { concurrent: true, output: stateOutput }),

    tool('bidi_doctor', 'Self-check: debug port, BiDi session, per-page round-trip, pending dialogs, download state and recovery hints.', {
      type: 'object', properties: {},
    }, async ({ browser }) => browser.doctor(), { leased: false, concurrent: true }),

    tool('bidi_close', 'End the BiDi session; optionally close the Firefox process it launched.', {
      type: 'object', properties: {
        browser: { type: 'boolean', description: 'Also kill the launched Firefox process.' },
      },
    }, async ({ browser }, args) => browser.close({ browser: Boolean(args?.browser) }), { leased: false }),

    tool('bidi_list_pages', 'List top-level tabs with stable page ids.', {
      type: 'object', properties: {},
    }, async ({ browser }) => browser.refreshPages(), { leased: false, concurrent: true }),

    tool('bidi_open_page', 'Open a new tab (or window) at a URL and wait for load. Always creates a tab; to follow a link from the current page use bidi_click or web_follow.', {
      type: 'object', properties: {
        url: { type: 'string', description: 'URL to open.' },
        newWindow: { type: 'boolean', description: 'Ask for a window; falls back to a tab.' },
        wait: { type: 'string', enum: ['none', 'interactive', 'complete'] },
      }, required: ['url'],
    }, async ({ browser }, args) => browser.newPage(args)),

    tool('bidi_close_page', 'Close one tab by page id.', {
      type: 'object', properties: { pageId }, required: ['pageId'],
    }, async ({ browser }, args) => browser.closePage(args.pageId)),

    tool('bidi_navigate', 'Navigate a page to a URL, or go back/forward, or reload.', {
      type: 'object', properties: {
        pageId, url: { type: 'string' },
        direction: { type: 'string', enum: ['back', 'forward', 'reload'] },
        wait: { type: 'string', enum: ['none', 'interactive', 'complete'] },
      }, required: ['pageId'],
    }, async ({ browser }, args) => {
      if (args.direction === 'reload') {
        return browser.reload(args.pageId, { wait: args.wait || 'complete' });
      }
      return browser.navigate(args.pageId, { url: args.url, direction: args.direction, wait: args.wait || 'complete' });
    }),

    tool('bidi_snapshot', 'Capture a compact interactive tree with stable refs (uid) for the page.', {
      type: 'object', properties: {
        pageId, maxLines: { type: 'number' }, scope: { type: 'string', description: 'CSS selector to scope the tree.' },
      }, required: ['pageId'],
    }, async ({ browser, config }, args) => browser.snapshot({
      pageId: args.pageId, maxLines: args.maxLines || config.maxSnapshotLines, scope: args.scope,
    }), { concurrent: true, output: snapshotOutput }),

    tool('bidi_text', 'Read the page body as Markdown by default (# headings, lists, links, code, tables) with a [meta]/[page] header; format:"text" returns plain innerText instead. includeHidden also reads collapsed/display:none content, which innerText skips.', {
      type: 'object', properties: {
        pageId, maxChars: { type: 'number' },
        includeHidden: { type: 'boolean', description: 'Include text inside collapsed or hidden sections.' },
        format: { type: 'string', enum: ['markdown', 'text'], description: 'Body format: markdown (default) or plain text.' },
      }, required: ['pageId'],
    }, async ({ browser, config }, args) => browser.text({
      pageId: args.pageId, maxChars: args.maxChars || config.maxTextChars,
      includeHidden: Boolean(args.includeHidden),
      format: args.format || 'markdown',
    }), { concurrent: true, output: textOutput }),

    tool('bidi_find', 'Find elements by text, role and/or CSS selector; returns refs with boxes. Covers clickable divs/controls a snapshot may omit.', {
      type: 'object', properties: {
        pageId,
        query: { type: 'string', description: 'Text to match (alias of text).' },
        text: { type: 'string', description: 'Visible text, aria-label or placeholder to match.' },
        role: { type: 'string', description: 'ARIA role such as button, link, textbox.' },
        selector: { type: 'string', description: 'CSS selector; combined docs include same-origin frames.' },
        limit: { type: 'number' },
      }, required: ['pageId'],
    }, async ({ browser }, args) => browser.find(args), { concurrent: true, output: findOutput }),

    tool('bidi_click', 'Click by ref, CSS selector, visible text or viewport coordinates using real pointer events (mouse/touch). Stale refs are re-found; navigation or a new tab is reported as navigation.', {
      type: 'object', properties: {
        pageId,
        uid: { type: 'string', description: 'Snapshot ref; stale refs are re-found.' },
        selector: { type: 'string' }, text: { type: 'string' }, role: { type: 'string' },
        index: { type: 'number', description: 'Match index when several match (default 0).' },
        expectName: { type: 'string', description: 'Require resolved name to contain this text.' },
        expectRole: { type: 'string', description: 'Require resolved role to equal this.' },
        x: { type: 'number', description: 'Viewport x (with y).' },
        y: { type: 'number', description: 'Viewport y (with x).' },
        button: { type: 'string', enum: ['left', 'middle', 'right'] },
        clickCount: { type: 'number', description: '1 single, 2 double.' },
        delayMs: { type: 'number', description: 'Hold ms between pointer down and up.' },
        pointer: { type: 'string', enum: ['mouse', 'touch'], description: 'touch sends touch pointer events.' },
        waitAfter: { type: 'string', enum: ['none', 'stable'], description: 'Wait for DOM to settle (stable).' },
        waitForNavigation: { type: 'boolean', description: 'Briefly wait for navigation/new tab (default true).' },
        navigationTimeoutMs: { type: 'number', description: 'Navigation wait ms (default 900).' },
      }, required: ['pageId'],
    }, async ({ browser }, args) => browser.click(args)),

    tool('bidi_fill', 'Focus a target (ref, selector or visible text) and replace its value with typed input; supports contenteditable and long text.', {
      type: 'object', properties: {
        pageId,
        uid: { type: 'string' }, selector: { type: 'string' },
        text: { type: 'string', description: 'Target hint: visible text/label of the field.' },
        role: { type: 'string' }, index: { type: 'number' },
        expectName: { type: 'string' }, expectRole: { type: 'string' },
        value: { type: 'string', description: 'Text to type.' },
        waitAfter: { type: 'string', enum: ['none', 'stable'] },
      }, required: ['pageId', 'value'],
    }, async ({ browser }, args) => browser.fill(args)),

    tool('bidi_press', 'Press one key or combo such as ctrl+a, optionally after focusing a target.', {
      type: 'object', properties: {
        pageId, key: { type: 'string' },
        uid: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' }, role: { type: 'string' },
        expectName: { type: 'string' }, expectRole: { type: 'string' },
      },
      required: ['pageId', 'key'],
    }, async ({ browser }, args) => browser.press(args)),

    tool('bidi_hover', 'Move the pointer over a ref, CSS selector, visible text or viewport coordinates.', {
      type: 'object', properties: {
        pageId, uid: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' },
        role: { type: 'string' }, index: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' },
        expectName: { type: 'string' }, expectRole: { type: 'string' },
      }, required: ['pageId'],
    }, async ({ browser }, args) => browser.hover(args)),

    tool('bidi_scroll', 'Scroll the page or an inner container by dx/dy or pages, or scroll a target into view.', {
      type: 'object', properties: {
        pageId, dx: { type: 'number' }, dy: { type: 'number' },
        pages: { type: 'number', description: 'Fraction of viewport/container height.' },
        uid: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' }, role: { type: 'string' },
      }, required: ['pageId'],
    }, async ({ browser }, args) => browser.scroll(args)),

    tool('bidi_eval_script', 'Evaluate JavaScript in the page realm. Promises are awaited by default; thrown errors and their stack are returned instead of null.', {
      type: 'object', properties: {
        pageId, expression: { type: 'string' }, awaitPromise: { type: 'boolean' }, intent,
      }, required: ['pageId', 'expression'],
    }, async ({ browser }, args) => browser.evaluate({ ...args, awaitPromise: args.awaitPromise !== false })),

    tool('bidi_wait', 'Wait for text/selector presence or absence, a plain delay (ms), or DOM quiescence (stable).', {
      type: 'object', properties: {
        pageId, text: { type: 'string' }, selector: { type: 'string' },
        gone: { type: 'boolean' }, timeoutMs: { type: 'number' },
        ms: { type: 'number', description: 'Plain delay in ms.' },
        stable: { type: 'boolean', description: 'Wait for DOM quiescence (MutationObserver).' },
        quietMs: { type: 'number', description: 'Quiet window ms for stable (default 200).' },
      }, required: ['pageId'],
    }, async ({ browser, exec }, args) => browser.waitFor({ ...args, signal: exec?.signal }), { concurrent: true }),

    tool('bidi_screenshot', 'Capture viewport, full page, clip or element. Returns frameId/timestamp/size; JPEG quality or PNG downscale (scale/maxWidth/maxHeight) cut image tokens.', {
      type: 'object', properties: {
        pageId, fullPage: { type: 'boolean' },
        uid: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' }, role: { type: 'string' },
        expectName: { type: 'string' }, expectRole: { type: 'string' },
        saveTo: { type: 'string' },
        format: { type: 'string', enum: ['png', 'jpeg'] },
        quality: { type: 'number', description: 'JPEG quality 0–1 (default 0.7).' },
        scale: { type: 'number', description: '0–1 PNG downscale (JPEG+scale yields PNG).' },
        maxWidth: { type: 'number', description: 'Max image width (downscale).' },
        maxHeight: { type: 'number', description: 'Max image height (downscale).' },
        clipX: { type: 'number' }, clipY: { type: 'number' },
        clipWidth: { type: 'number' }, clipHeight: { type: 'number' },
        waitStable: { type: 'boolean', description: 'Wait for DOM quiescence (default true).' },
        force: { type: 'boolean', description: 'Wait two animation frames for fresh paint.' },
      }, required: ['pageId'],
    }, async ({ browser, gate, exec }, args) => {
      const saveTo = String(args.saveTo || '').trim();
      const destination = saveTo
        ? (path.isAbsolute(saveTo) ? saveTo : path.join(OUTPUT_DIR, saveTo))
        : path.join(OUTPUT_DIR, 'screenshot.png');
      await gate.assertWritableDir(saveTo ? path.dirname(destination) : OUTPUT_DIR, exec);
      return browser.screenshot(args);
    }),

    tool('bidi_cookies', 'List, set or delete cookies for the page origin.', {
      type: 'object', properties: {
        pageId,
        action: { type: 'string', enum: ['list', 'set', 'delete'] },
        name: { type: 'string' }, value: { type: 'string' }, domain: { type: 'string' },
        path: { type: 'string' }, httpOnly: { type: 'boolean' }, secure: { type: 'boolean' },
        sameSite: { type: 'string', enum: ['lax', 'strict', 'none'] },
        intent,
      }, required: ['pageId'],
    }, async ({ browser }, args) => browser.cookies({
      pageId: args.pageId, action: args.action || 'list',
      cookie: {
        name: args.name, value: args.value, domain: args.domain, path: args.path,
        httpOnly: args.httpOnly, secure: args.secure, sameSite: args.sameSite,
      },
    })),

    tool('bidi_network', 'List captured network requests, optionally by URL substring.', {
      type: 'object', properties: { pageId, urlContains: { type: 'string' }, limit: { type: 'number' } },
    }, async ({ browser }, args) => browser.networkRequests(args), { leased: false, concurrent: true }),

    tool('bidi_console', 'List captured console messages, optionally by level.', {
      type: 'object', properties: { level: { type: 'string' }, limit: { type: 'number' } },
    }, async ({ browser }, args) => browser.consoleMessages(args), { leased: false, concurrent: true }),

    tool('bidi_dialog', 'Accept or dismiss the current dialog.', {
      type: 'object', properties: { pageId, accept: { type: 'boolean' }, text: { type: 'string' }, intent },
      required: ['pageId'],
    }, async ({ browser }, args) => browser.dialog({
      pageId: args.pageId, accept: args.accept !== false, text: args.text || '',
    })),

    tool('bidi_viewport', 'Set the page viewport size.', {
      type: 'object', properties: { pageId, width: { type: 'number' }, height: { type: 'number' } },
      required: ['pageId', 'width', 'height'],
    }, async ({ browser }, args) => browser.viewport(args)),

    tool('bidi_upload', 'Set files on a file input (hidden inputs supported) by snapshot uid, CSS selector, or visible text of its button/label.', {
      type: 'object', properties: {
        pageId,
        uid: { type: 'string', description: 'Ref of file input or nearby control.' },
        selector: { type: 'string', description: 'CSS selector for file input or its container.' },
        text: { type: 'string', description: 'Visible text of upload button/label.' },
        files: {
          type: 'array', items: { type: 'string' },
          description: 'Local paths; relative to session cwd.',
        },
        intent,
      }, required: ['pageId', 'files'],
    }, async ({ browser, gate, exec }, args) => {
      const sources = await gate.assertUploadFiles(args.files, exec);
      const result = await browser.upload({
        pageId: args.pageId, uid: args.uid, selector: args.selector, text: args.text,
        files: sources.map((source) => source.path),
      });
      return { ...result, sources: sources.map((source) => ({ name: path.basename(source.path), size: source.size })) };
    }),

    tool('bidi_download', 'Control downloads: allow to a folder, deny/reset, list, or wait. Saves follow the session file policy.', {
      type: 'object', properties: {
        action: { type: 'string', enum: ['allow', 'deny', 'reset', 'list', 'wait'] },
        path: { type: 'string', description: 'Destination folder for allow (default downloadPath).' },
        timeoutMs: { type: 'number', description: 'Wait timeout ms (default 30000).' },
        since: { type: 'number', description: 'Wait: epoch ms; only later completions count.' },
        limit: { type: 'number', description: 'List: max entries (default 20).' },
        intent,
      }, required: ['action'],
    }, async ({ browser, gate, exec, config }, args) => {
      if (args.action === 'list') return browser.downloads({ limit: args.limit });
      if (args.action === 'wait') {
        return browser.waitForDownload({
          timeoutMs: args.timeoutMs || 30000, since: args.since || 0, signal: exec?.signal,
        });
      }
      if (args.action === 'allow') {
        const folder = args.path ? path.resolve(gate.cwdFor(exec), String(args.path)) : config.downloadPath;
        const checked = await gate.assertWritableDir(folder, exec);
        const state = await browser.setDownloadBehavior({ action: 'allow', path: checked.path });
        return { ...state, path: checked.path, sandbox: checked.mode };
      }
      if (args.action === 'deny') return browser.setDownloadBehavior({ action: 'deny' });
      if (args.action === 'reset') return browser.setDownloadBehavior({ action: 'reset' });
      throw new Error(`unknown download action "${args.action}"`);
    }),

    tool('bidi_watch', 'Track page content changes: add baseline, check, wait for next change, list/remove/clear.', {
      type: 'object', properties: {
        action: { type: 'string', enum: ['add', 'check', 'wait', 'list', 'remove', 'clear'] },
        pageId,
        selector: { type: 'string', description: 'CSS selector to watch; defaults to the body.' },
        timeoutMs: { type: 'number', description: 'Wait timeout ms (default 30000).' },
      }, required: ['action'],
    }, async ({ browser, exec }, args) => {
      if (args.action === 'list') return browser.watchList();
      if (args.action === 'clear') return browser.watchClear();
      if (!args.pageId) throw new Error(`${args.action} needs pageId`);
      if (args.action === 'add') return browser.watchAdd({ pageId: args.pageId, selector: args.selector });
      if (args.action === 'check') return browser.watchCheck({ pageId: args.pageId, selector: args.selector });
      if (args.action === 'wait') {
        return browser.waitForChange({
          pageId: args.pageId, selector: args.selector,
          timeoutMs: args.timeoutMs || 30000, signal: exec?.signal,
        });
      }
      if (args.action === 'remove') return browser.watchRemove({ pageId: args.pageId });
      throw new Error(`unknown watch action "${args.action}"`);
    }, { concurrent: true }),

    tool('bidi_events', 'Recent activity: navigations, loads, dialogs, downloads, created/destroyed pages.', {
      type: 'object', properties: {
        pageId, kind: { type: 'string' }, since: { type: 'number' }, limit: { type: 'number' },
        clear: { type: 'boolean', description: 'Clear the activity buffer instead of listing it.' },
      },
    }, async ({ browser }, args) => (args.clear ? browser.clearActivity() : browser.activity(args)), {
      leased: false, concurrent: true,
    }),

    tool('bidi_lease', 'Claim, release or list page leases for multi-agent coordination.', {
      type: 'object', properties: {
        action: { type: 'string', enum: ['list', 'claim', 'release'] },
        pageId, label: { type: 'string' },
      }, required: ['action'],
    }, async ({ leases, owner }, args) => {
      if (args.action === 'claim') {
        if (!args.pageId) throw new Error('claim needs pageId');
        return leases.claim(args.pageId, owner, args.label);
      }
      if (args.action === 'release') {
        if (!args.pageId) throw new Error('release needs pageId');
        return leases.release(args.pageId, owner);
      }
      return leases.list();
    }, { leased: false, concurrent: true }),
  ];
}

export const CORE_TOOL_NAMES = new Set([
  'bidi_launch', 'bidi_status', 'bidi_close', 'bidi_list_pages', 'bidi_open_page', 'bidi_close_page',
  'bidi_navigate', 'bidi_snapshot', 'bidi_text', 'bidi_find', 'bidi_state', 'bidi_doctor',
  'bidi_click', 'bidi_fill', 'bidi_press', 'bidi_hover', 'bidi_scroll',
  'bidi_eval_script', 'bidi_wait', 'bidi_screenshot', 'bidi_upload', 'bidi_download', 'bidi_dialog',
  'bidi_watch', 'bidi_events', 'bidi_lease',
]);
