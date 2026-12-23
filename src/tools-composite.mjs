// tools-composite.mjs — the web_* tools that collapse common multi-step flows
// into one call. They use the same primitives as bidi_* and therefore inherit
// the middleware (lease check, judge, trace).
import path from 'node:path';
import { OUTPUT_DIR } from './browser.mjs';
import { matchFields, prune } from './decisions.mjs';
import { renderComposite, renderPageText } from './render.mjs';

const objectOutput = {
  schema: { type: 'object' },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
};

const textOutput = {
  schema: objectOutput.schema,
  render: (_args, value) => [{ type: 'text', text: renderPageText(value) }],
};

const compositeOutput = {
  schema: objectOutput.schema,
  render: (_args, value) => [{ type: 'text', text: renderComposite(value) }],
};

const pageId = { type: 'string', description: 'Page id; omit for the last touched page.' };

/** Target hint shared by every action op. */
function targetOf(pageIdValue, action) {
  return {
    pageId: pageIdValue,
    uid: action.uid,
    selector: action.selector,
    text: action.text,
    role: action.role,
    index: action.index ?? 0,
    expectName: action.expectName || '',
    expectRole: action.expectRole || '',
  };
}

export function compositeTools() {
  return [
    {
      name: 'web_open',
      description: 'Open or reuse a page by URL, wait for load, and optionally return a snapshot or text. Omit pageId only when a new tab is intended; to follow a link from the current page use web_follow or bidi_navigate.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          pageId: { type: 'string', description: 'Reuse this page instead of opening a new one.' },
          wait: { type: 'string', enum: ['none', 'interactive', 'complete'] },
          snapshot: { type: 'boolean' },
          text: { type: 'boolean' },
          format: { type: 'string', enum: ['markdown', 'text'], description: 'Body format when text is true: markdown (default) or plain text.' },
        },
        required: ['url'],
      },
      output: compositeOutput,
      isConcurrencySafe: () => false,
      leased: true,
      run: async ({ browser, config }, args) => {
        let target = args.pageId ? await browser.navigate(args.pageId, { url: args.url, wait: args.wait || 'complete' })
          : await browser.newPage({ url: args.url, wait: args.wait || 'complete' });
        if (!target.pageId) target = { ...target, pageId: target.id };
        const result = { pageId: target.pageId, url: target.url, title: target.title };
        if (args.snapshot) result.snapshot = await browser.snapshot({ pageId: result.pageId, maxLines: config.maxSnapshotLines });
        if (args.text) {
          result.text = await browser.text({
            pageId: result.pageId, maxChars: config.maxTextChars, format: args.format || 'markdown',
          });
        }
        return result;
      },
    },
    {
      name: 'web_follow',
      description: 'Follow a link by visible text or CSS selector with a real click; wait for a same-page navigation or a new tab and return the destination page instead of the clicked old one.',
      parameters: {
        type: 'object',
        properties: {
          pageId, text: { type: 'string', description: 'Visible link text.' },
          selector: { type: 'string', description: 'CSS selector for the link.' },
          index: { type: 'number', description: 'Which match to follow, default 0.' },
          timeoutMs: { type: 'number', description: 'Maximum wait for navigation, default 2000.' },
        },
        required: ['pageId'],
      },
      output: objectOutput,
      isConcurrencySafe: () => false,
      leased: true,
      run: async ({ browser }, args) => {
        const text = String(args.text || '').trim();
        const selector = String(args.selector || '').trim();
        if (!text && !selector) throw new Error('web_follow needs text or selector');
        const index = Math.max(0, Number(args.index) || 0);
        const found = await browser.find({
          pageId: args.pageId, text, selector, role: text ? 'link' : undefined,
          limit: Math.max(5, index + 3),
        });
        const target = found.matches[index];
        if (!target) {
          throw new Error(`no link matched ${text ? `"${text}"` : `"${selector}"`}; `
            + `${found.matches.length} candidate(s). Use bidi_find to inspect them.`);
        }
        const clicked = await browser.click({
          pageId: args.pageId, uid: target.uid, waitForNavigation: true,
          navigationTimeoutMs: Number(args.timeoutMs) || 2000,
        });
        const navigation = clicked.navigation;
        if (navigation?.dialog) {
          return {
            pageId: args.pageId, followed: false, blockedBy: 'dialog',
            dialog: navigation.dialog, matched: target,
          };
        }
        if (!navigation?.navigated) {
          return {
            pageId: args.pageId, followed: false, clicked, matched: target,
            hint: 'the link did not navigate; it may be JS-driven. Inspect the page or use bidi_state.',
          };
        }
        const destination = navigation.newPageId || args.pageId;
        try {
          await browser.waitStable({ pageId: destination, quietMs: 150, timeoutMs: 1500 });
        } catch { /* the new page may still be loading */ }
        try { await browser.refreshPages(); } catch { /* keep the navigation URL */ }
        const page = browser.listPages().pages.find((item) => item.id === destination);
        return {
          pageId: destination, previousPageId: args.pageId,
          followed: true, newPage: Boolean(navigation.newPageId),
          url: page?.url || navigation.url || '', title: page?.title || navigation.title || '',
          matched: target, navigation,
        };
      },
    },
    {
      name: 'web_act',
      description: 'Run a batch of fill/click/hover/press/scroll/select/check/wait/sleep/assert/upload/screenshot/eval steps. Targets by ref, selector or visible text; stale refs are re-found. Navigation is a normal boundary, not a failure: by default the batch stops with `stopped` (navigation|newPage|dialog) plus `next`, and the next batch starts on `next.pageId`. Set stopOnNavigation:false to wait for the destination document and continue the remaining steps there (dialogs still stop). Use web_follow for a single link follow; pass waitForNavigation:false only for clicks that cannot navigate.',
      parameters: {
        type: 'object',
        properties: {
          pageId,
          actions: {
            type: 'array',
            description: 'Ordered steps. Common target fields: uid?, selector?, text?, role?, index?, expectName?, expectRole?. '
              + 'Ops: fill(value), click(button?,clickCount?,pointer?,waitForNavigation?), hover, press(key), scroll(dx?,dy?,pages?), '
              + 'select(value?|label?|optionIndex?), check(checked?), wait(text?|selector?|gone?|timeoutMs?|ms?|stable?), '
              + 'sleep(ms), waitStable(quietMs?), assert(text?|selector?|gone?|urlContains?), upload(files), '
              + 'screenshot(saveTo?,fullPage?,format?,quality?,scale?,maxWidth?,clipX?/clipY?/clipWidth?/clipHeight?), eval(expression?). '
              + 'fill/click wait for DOM stability by default; pass waitAfter:"none" to disable.',
          },
          stopOnError: { type: 'boolean', description: 'Stop at the first failed step (default true).' },
          goal: { type: 'string', description: 'What this batch is meant to achieve; the optional decision model reports whether the page reached it.' },
          snapshot: { type: 'boolean' },
          text: { type: 'boolean' },
          format: { type: 'string', enum: ['markdown', 'text'], description: 'Body format when text is true: markdown (default) or plain text.' },
          includeHidden: { type: 'boolean', description: 'For text: include collapsed content.' },
          capture: { type: 'boolean', description: 'Take a final screenshot.' },
          stopOnNavigation: { type: 'boolean', description: 'Stop when a step triggers a navigation or opens a new tab (default true). False continues on the destination page; dialogs still stop.' },
        },
        required: ['pageId', 'actions'],
      },
      output: compositeOutput,
      isConcurrencySafe: () => false,
      leased: true,
      run: async ({ browser, gate, exec, config }, args) => {
        const steps = [];
        const downloads = [];
        const navigations = [];
        const actions = Array.isArray(args.actions) ? args.actions : [];
        const stopOnError = args.stopOnError !== false;
        const stopOnNavigation = args.stopOnNavigation !== false;
        let activePageId = args.pageId;
        const settleDestination = async (pageId) => {
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            try {
              const ready = String(await browser.evaluateOn(pageId, 'document.readyState') ?? '');
              if (ready === 'complete' || ready === 'interactive') break;
            } catch { /* the document may still be swapping */ }
            await new Promise((resolve) => setTimeout(resolve, 60));
          }
          try { await browser.waitStable({ pageId, quietMs: 150, timeoutMs: 1500 }); } catch { /* keep going */ }
        };
        for (const [index, action] of actions.entries()) {
          const label = `${index + 1}:${action.op}`;
          const started = Date.now();
          const target = targetOf(activePageId, action);
          try {
            let stepResult;
            if (action.op === 'fill') {
              stepResult = await browser.fill({
                ...target, value: action.value ?? '',
                waitAfter: action.waitAfter ?? 'stable',
              });
            } else if (action.op === 'click') {
              stepResult = await browser.click({
                ...target, button: action.button, clickCount: action.clickCount,
                pointer: action.pointer, waitAfter: action.waitAfter ?? 'stable',
                waitForNavigation: action.waitForNavigation,
                navigationTimeoutMs: action.navigationTimeoutMs,
              });
            } else if (action.op === 'hover') {
              stepResult = await browser.hover(target);
            } else if (action.op === 'press') {
              stepResult = await browser.press({ ...target, key: action.key });
            } else if (action.op === 'scroll') {
              stepResult = await browser.scroll({
                ...target, dx: action.dx, dy: action.dy, pages: action.pages,
              });
            } else if (action.op === 'select') {
              stepResult = await browser.select({
                ...target, value: action.value, label: action.label, optionIndex: action.optionIndex,
              });
            } else if (action.op === 'check') {
              stepResult = await browser.check({ ...target, checked: action.checked !== false });
            } else if (action.op === 'wait') {
              stepResult = action.stable
                ? await browser.waitStable({
                  pageId: activePageId, quietMs: action.quietMs, timeoutMs: action.timeoutMs,
                })
                : await browser.waitFor({
                  pageId: activePageId, text: action.text, selector: action.selector,
                  gone: action.gone, ms: action.ms,
                  timeoutMs: action.timeoutMs || 5000, signal: exec?.signal,
                });
            } else if (action.op === 'sleep') {
              stepResult = await browser.waitFor({
                pageId: activePageId, ms: action.ms ?? 500,
              });
            } else if (action.op === 'waitStable') {
              stepResult = await browser.waitStable({
                pageId: activePageId, quietMs: action.quietMs, timeoutMs: action.timeoutMs,
              });
            } else if (action.op === 'assert') {
              const asserted = await browser.checkCondition({
                pageId: activePageId, text: action.text, selector: action.selector,
                gone: action.gone, urlContains: action.urlContains,
              });
              if (!asserted.ok) {
                throw new Error(`assertion failed (${action.text || action.selector || action.urlContains || 'condition'})`);
              }
              stepResult = asserted;
            } else if (action.op === 'upload') {
              const sources = await gate.assertUploadFiles(action.files, exec);
              stepResult = await browser.upload({
                pageId: activePageId, uid: target.uid, selector: target.selector,
                text: target.text, files: sources.map((source) => source.path),
              });
              stepResult.sources = sources.map((source) => ({
                name: path.basename(source.path), size: source.size,
              }));
            } else if (action.op === 'screenshot') {
              const saveTo = String(action.saveTo || '').trim();
              if (saveTo) {
                const destination = path.isAbsolute(saveTo) ? saveTo : path.join(OUTPUT_DIR, saveTo);
                await gate.assertWritableDir(path.dirname(destination), exec);
              } else {
                await gate.assertWritableDir(OUTPUT_DIR, exec);
              }
              stepResult = await browser.screenshot({
                ...target, fullPage: action.fullPage, saveTo: action.saveTo,
                format: action.format, quality: action.quality, scale: action.scale,
                maxWidth: action.maxWidth, maxHeight: action.maxHeight,
                clip: action.clip, clipX: action.clipX, clipY: action.clipY,
                clipWidth: action.clipWidth, clipHeight: action.clipHeight,
                waitStable: action.waitStable,
              });
            } else if (action.op === 'eval') {
              stepResult = await browser.evaluate({
                pageId: activePageId, expression: action.expression,
                awaitPromise: action.awaitPromise !== false,
              });
            } else {
              throw new Error(`unknown op "${action.op}"`);
            }
            // Navigation, dialogs and new tabs block the rest of the batch:
            // continuing against the old document would act on stale targets.
            const stepEvents = browser.activity({ since: started, limit: 30 }).events;
            for (const event of stepEvents) {
              if (event.kind === 'downloadStarted' || event.kind === 'downloadFinished') {
                downloads.push({
                  status: event.kind === 'downloadFinished' ? (event.status || 'finished') : 'started',
                  pageId: event.pageId, text: String(event.text || '').slice(0, 160),
                  url: event.url, at: event.at,
                });
              }
            }
            const dialog = stepEvents.find((event) => event.kind === 'dialog'
              && (!event.pageId || event.pageId === activePageId));
            const newPage = stepEvents.find((event) => event.kind === 'pageCreated');
            const navigation = stepResult?.navigation;
            const navigated = Boolean(navigation?.navigated)
              || stepEvents.some((event) => event.kind === 'navigation' && event.pageId === activePageId);
            steps.push({ step: label, ok: true, ms: Date.now() - started, result: stepResult });
            if (dialog || newPage || navigated) {
              const stopped = dialog
                ? {
                  reason: 'dialog', at: label, pageId: dialog.pageId || activePageId,
                  type: dialog.type, text: String(dialog.text || '').slice(0, 200),
                }
                : newPage
                  ? {
                    reason: 'newPage', at: label,
                    pageId: navigation?.newPageId || newPage.pageId,
                    url: navigation?.url || newPage.url,
                    title: navigation?.title,
                  }
                  : {
                    reason: 'navigation', at: label, pageId: activePageId,
                    url: navigation?.url
                      || browser.listPages().pages.find((page) => page.id === activePageId)?.url,
                    title: navigation?.title
                      || browser.listPages().pages.find((page) => page.id === activePageId)?.title,
                  };
              if (!stopOnNavigation && stopped.reason !== 'dialog') {
                const previousPageId = activePageId;
                activePageId = stopped.reason === 'newPage' ? (stopped.pageId || activePageId) : activePageId;
                await settleDestination(activePageId);
                navigations.push({
                  at: label, reason: stopped.reason, fromPageId: previousPageId,
                  pageId: activePageId, url: stopped.url || '', title: stopped.title || '',
                });
                continue;
              }
              const next = stopped.reason === 'dialog'
                ? {
                  action: 'bidi_dialog', pageId: activePageId,
                  hint: 'Handle the dialog, then continue with web_act on this page.',
                }
                : {
                  action: 'web_act', pageId: stopped.pageId || activePageId,
                  hint: 'Inspect the destination page, then run the next batch on this pageId.',
                };
              return {
                pageId: activePageId, ok: true, stopped, next, steps,
                ...(navigations.length ? { navigations } : {}),
                ...(downloads.length ? { downloads: downloads.slice(-10) } : {}),
              };
            }
          } catch (error) {
            steps.push({ step: label, ok: false, ms: Date.now() - started, error: String(error.message || error) });
            if (stopOnError) {
              return {
                pageId: activePageId, ok: false, failedAt: label, steps,
                ...(navigations.length ? { navigations } : {}),
              };
            }
          }
        }
        const result = {
          pageId: activePageId, ok: steps.every((step) => step.ok), steps,
          ...(navigations.length ? { navigations } : {}),
          ...(downloads.length ? { downloads: downloads.slice(-10) } : {}),
        };
        if (args.snapshot) result.snapshot = await browser.snapshot({ pageId: activePageId, maxLines: config.maxSnapshotLines });
        if (args.text) {
          result.text = await browser.text({
            pageId: activePageId, maxChars: config.maxTextChars, includeHidden: Boolean(args.includeHidden),
            format: args.format || 'markdown',
          });
        }
        if (args.capture) {
          await gate.assertWritableDir(OUTPUT_DIR, exec);
          result.screenshot = await browser.screenshot({ pageId: activePageId });
        }
        return result;
      },
    },
    {
      name: 'web_read',
      description: 'Read title, URL and body as Markdown by default (# headings, lists, links, code, tables) with a [meta]/[page] header, plus optionally the first links. format:"text" returns plain innerText; includeHidden also reads collapsed content.',
      parameters: {
        type: 'object',
        properties: {
          pageId, maxChars: { type: 'number' }, links: { type: 'boolean' },
          includeHidden: { type: 'boolean' },
          format: { type: 'string', enum: ['markdown', 'text'], description: 'Body format: markdown (default) or plain text.' },
        },
        required: ['pageId'],
      },
      output: textOutput,
      isConcurrencySafe: () => true,
      run: async ({ browser, config }, args) => {
        const page = browser.listPages().pages.find((item) => item.id === args.pageId);
        const text = await browser.text({
          pageId: args.pageId, maxChars: args.maxChars || config.maxTextChars,
          includeHidden: Boolean(args.includeHidden),
          format: args.format || 'markdown',
        });
        const result = {
          pageId: args.pageId, url: page?.url ?? '', title: page?.title ?? '', text: text.text,
          source: text.source, format: text.format, chars: text.chars,
          ...(text.truncated ? { totalChars: text.totalChars, truncated: true } : {}),
        };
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
      description: 'Find elements by text, role and/or CSS selector; returns refs with bounding boxes usable by web_act. Pass goal to drop candidates that clearly have nothing to do with it.',
      parameters: {
        type: 'object',
        properties: {
          pageId, query: { type: 'string' }, text: { type: 'string' },
          role: { type: 'string' }, selector: { type: 'string' }, limit: { type: 'number' },
          goal: { type: 'string', description: 'What the caller is trying to reach; candidates that clearly do not help are dropped when the decision model is on.' },
        },
        required: ['pageId'],
      },
      output: objectOutput,
      isConcurrencySafe: () => true,
      run: async ({ browser, judge }, args) => {
        const found = await browser.find(args);
        const goal = String(args.goal || '').trim();
        if (!goal || !judge?.enabled?.()) return found;
        const pruned = await prune(judge, { goal, candidates: found.matches });
        if (!pruned) return found;
        return { ...found, matches: pruned.keep, count: pruned.keep.length, pruned: pruned.dropped };
      },
    },
    {
      name: 'web_capture',
      description: 'Capture the viewport, full page, clip or one element; PNG or compressed JPEG, optional downscale.',
      parameters: {
        type: 'object',
        properties: {
          pageId, fullPage: { type: 'boolean' }, uid: { type: 'string' }, saveTo: { type: 'string' },
          selector: { type: 'string' }, text: { type: 'string' }, role: { type: 'string' },
          format: { type: 'string', enum: ['png', 'jpeg'] },
          quality: { type: 'number' }, scale: { type: 'number' },
          maxWidth: { type: 'number' }, maxHeight: { type: 'number' },
          clipX: { type: 'number' }, clipY: { type: 'number' },
          clipWidth: { type: 'number' }, clipHeight: { type: 'number' },
          waitStable: { type: 'boolean' }, force: { type: 'boolean' },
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
        await gate.assertWritableDir(saveTo ? path.dirname(destination) : OUTPUT_DIR, exec);
        return browser.screenshot(args);
      },
    },
    {
      name: 'web_fill_fields',
      description: 'Fill several fields in one call: match each supplied value to a field on the page, then type them in document order. The decision model only picks fields; it never writes text, and nothing is submitted.',
      parameters: {
        type: 'object',
        properties: {
          pageId,
          values: {
            type: 'array',
            description: 'Values to place, each { key, value }. key names the value (for example "收货人" or "startDate"); value is the text to type.',
          },
          waitAfter: { type: 'string', enum: ['none', 'stable'] },
        },
        required: ['pageId', 'values'],
      },
      output: objectOutput,
      isConcurrencySafe: () => false,
      leased: true,
      run: async ({ browser, judge, config }, args) => {
        if (!judge?.enabled?.()) {
          throw new Error('web_fill_fields needs the decision model (judgeType=systemone); '
            + 'use web_act with explicit targets when it is off');
        }
        const values = (Array.isArray(args.values) ? args.values : [])
          .map((item) => ({ key: String(item?.key || '').trim(), value: String(item?.value ?? '') }))
          .filter((item) => item.key);
        if (!values.length) throw new Error('web_fill_fields needs at least one { key, value }');
        const found = await browser.find({ pageId: args.pageId, selector: 'input, textarea, select', limit: 24 });
        const verdict = await matchFields(judge, { fields: found.matches, values });
        if (!verdict) throw new Error('the decision model did not answer; use web_act with explicit targets');
        const filled = [];
        const unmatched = [];
        for (const [index, match] of verdict.matches.entries()) {
          const field = match.fieldIndex === null ? null : found.matches[match.fieldIndex];
          if (!field) {
            unmatched.push({ key: match.key, reason: match.reason });
            continue;
          }
          const value = values[index].value;
          const result = await browser.fill({
            pageId: args.pageId, uid: field.uid, value, waitAfter: args.waitAfter || 'stable',
          });
          filled.push({
            key: match.key, uid: field.uid, name: field.name,
            value: result.value ?? null, valueMatches: result.valueMatches ?? null,
            confidence: match.confidence,
          });
        }
        return { pageId: args.pageId, fields: found.count, filled, unmatched };
      },
    },
  ];
}
