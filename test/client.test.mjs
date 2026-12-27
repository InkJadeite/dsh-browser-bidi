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

test('manifest targets the current DSH 0.4 alpha line', () => {
  assert.equal(manifest.engines.dsh, '^0.4.0-alpha.1');
  assert.equal(manifest.peerDependencies['@deepseek-ai/schemastery'], '^3.20.2-alpha.3');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.exports['./client'], './client.js');
  assert.ok(manifest.files.includes('settings.css'));
});

test('registers a native settings section, not the old plugin-row page', () => {
  const { dictionaries, registeredSlots } = mountClient(fakeForm);
  assert.deepEqual(Object.keys(dictionaries.browserBidiSettings).sort(), ['en', 'zh']);
  assert.deepEqual(Object.keys(dictionaries.browserBidiSettings.zh).sort(), Object.keys(dictionaries.browserBidiSettings.en).sort());
  const [section, icon] = registeredSlots;
  assert.equal(registeredSlots.length, 2);
  assert.equal(section.options.name, 'settings.section');
  assert.equal(section.options.id, 'browser-bidi');
  assert.equal(section.options.locale, 'browserBidiSettings');
  assert.equal(typeof section.options.label, 'function');
  assert.equal(section.options.label(), 'Bidi 浏览器控制');
  assert.equal(icon.options.name, 'settings.section.icon');
  assert.equal(icon.options.id, 'browser-bidi');
  const component = section.component;
  assert.equal(typeof component, 'function');
  assert.doesNotMatch(clientSource, /plugins\.row\.config|dsh-browser-bidi#browser-bidi/);
});

test('settings page renders the full native-style page with the shared ConfigForm', () => {
  const { registeredSlots } = mountClient(fakeForm);
  const component = registeredSlots[0].component;
  // The slot runtime injects `t` and invokes the registered component with no form prop.
  const page = component({ t: (key) => `T:${key}` });
  assert.equal(typeof page, 'object');
  const text = treeText(page);
  assert.match(text, /T:browserSection/);
  assert.match(text, /T:title/);
  // The embedded CSS is part of the page's styling contract.
  assert.match(clientSource, /--dsw-alias-settings-card-fill/);
  assert.match(clientSource, /--dsw-radius-xl/);
});

test('settings page falls back to bundled Chinese copy when no t is injected', () => {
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
