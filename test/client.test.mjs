import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (name) => readFileSync(join(root, name), 'utf8');
const clientSource = read('client.js');
const manifest = JSON.parse(read('package.json'));

/** Minimal React stand-in: renders function components immediately into a plain tree. */
const ReactStub = {
  Fragment: Symbol.for('react.fragment'),
  createElement(type, props, ...children) {
    if (typeof type === 'function') return type({ ...(props || {}), children });
    return { type, props: props || {}, children };
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}];
  },
  useEffect() {},
  useCallback(fn) { return fn; },
  useRef(value) { return { current: value }; },
  useMemo(fn) { return fn(); },
};

function treeText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(treeText).join(' ');
  return (node.children || []).map(treeText).join(' ');
}

function loadClient() {
  let loaded = null;
  new Function('window', clientSource)({ __ModuleLoader__: { load(spec) { loaded = spec; } } });
  assert.ok(loaded, 'client registers with the module loader');
  assert.equal(loaded.id, 'dsh-browser-bidi');
  const plugin = loaded.factory((name) => {
    assert.equal(name, 'react');
    return ReactStub;
  });
  return plugin;
}

function mountClient(form) {
  const dictionaries = {};
  const registeredSlots = [];
  const injections = [];
  const ctx = {
    locale: {
      register(ns, dicts) { dictionaries[ns] = dicts; return () => {}; },
      bind(ns) { return (key) => dictionaries[ns]?.zh?.[key] ?? key; },
    },
    configForms: { get(entryId) { assert.equal(entryId, 'browser-bidi'); return form; } },
    slots: {
      inject(name, callback) {
        const dispose = callback();
        return typeof dispose === 'function' ? dispose : () => {};
      },
      register(options, component) {
        registeredSlots.push({ options, component });
        return () => {};
      },
    },
    inject(names, callback) {
      injections.push(names.join('+'));
      return () => {};
    },
    effect(fn) { return fn(); },
  };
  loadClient().apply(ctx);
  return { dictionaries, registeredSlots, injections };
}

const snapshot = {
  status: 'ready', revision: 3, writable: true, base: {}, user: {},
  value: { firefoxPath: '', headless: true, judgeType: 'none' },
};
const fakeForm = {
  getSnapshot: () => snapshot,
  subscribe: () => () => {},
  set: async () => true,
  unset: async () => true,
  mutate: async () => true,
};

test('manifest admits DSH 0.3.x and 0.4.0-alpha.x', () => {
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.1 || ^0.4.0-alpha.1');
  assert.equal(manifest.peerDependencies['@deepseek-ai/schemastery'], '^3.19.0 || ^3.20.0-alpha.3 || ^3.20.2-alpha.3');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.exports['./client'], './client.js');
});

test('registers the row configuration page under the bundle row key', () => {
  const { dictionaries, registeredSlots } = mountClient(fakeForm);
  assert.deepEqual(Object.keys(dictionaries.browserBidiSettings).sort(), ['en', 'zh']);
  for (const locale of ['zh', 'en']) {
    assert.equal(typeof dictionaries.browserBidiSettings[locale].summary, 'string');
    assert.ok(dictionaries.browserBidiSettings[locale].summary.length > 10);
  }
  assert.equal(registeredSlots.length, 1);
  const [{ options, component }] = registeredSlots;
  assert.equal(options.name, 'plugins.row.config');
  assert.equal(options.key, 'dsh-browser-bidi#browser-bidi');
  assert.equal(options.locale, 'browserBidiSettings');
  assert.equal(typeof component, 'function');
});

test('DSH 0.4 summary view returns inline copy without touching the form', () => {
  const { registeredSlots } = mountClient(fakeForm);
  const component = registeredSlots[0].component;
  // 0.4's summary call passes only `view`, with no form or locale prop.
  const summary = component({ view: 'summary' });
  assert.equal(typeof summary, 'string');
  assert.match(summary, /Firefox/);
  const localized = component({ view: 'summary', t: (key) => `T:${key}` });
  assert.equal(localized, 'T:summary');
});

test('DSH 0.4 page view renders the full page with the shared ConfigForm', () => {
  const { registeredSlots } = mountClient(fakeForm);
  const component = registeredSlots[0].component;
  // 0.4 passes a ConfigPageForm ({ state, mutate }) as an owner prop. The page
  // must keep using the ConfigForm acquired from ctx.configForms at apply time.
  const page = component({
    view: 'page',
    form: { state: snapshot, mutate: fakeForm.mutate },
    t: (key) => `T:${key}`,
  });
  assert.equal(typeof page, 'object');
  const text = treeText(page);
  assert.match(text, /T:browserSection/);
  assert.match(text, /T:intro/);
  // The 0.4 row page owns the heading; the embedded form must not repeat it.
  assert.doesNotMatch(text, /T:title/);
});

test('DSH 0.3 row configuration still renders the full page without a view prop', () => {
  const { registeredSlots } = mountClient(fakeForm);
  const component = registeredSlots[0].component;
  const page = component({});
  assert.equal(typeof page, 'object');
  const text = treeText(page);
  assert.match(text, /浏览器/);
  assert.match(text, /Bidi 浏览器控制/);
});

test('optional client services stay optional', () => {
  const { injections } = mountClient(fakeForm);
  assert.ok(injections.includes('inputTriggers'));
  assert.ok(injections.includes('sidebarRightTabs+slots'));
  assert.ok(injections.includes('betterSidebar'));
  assert.doesNotMatch(clientSource, /require\(\s*['"]@deepseek-ai\//, 'no Harness client package imports');
});
