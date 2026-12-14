import test from 'node:test';
import assert from 'node:assert/strict';
import { CORE_TOOL_NAMES, standardTools } from '../src/tools-standard.mjs';
import { compositeTools } from '../src/tools-composite.mjs';

test('every tool carries the canonical output contract and a unique name', () => {
  const all = [...standardTools(), ...compositeTools()];
  assert.ok(all.length > 10);
  const names = new Set();
  for (const def of all) {
    assert.match(def.name, /^(bidi|web)_/);
    assert.ok(!names.has(def.name), `duplicate tool name ${def.name}`);
    names.add(def.name);
    assert.equal(typeof def.description, 'string');
    assert.ok(def.description.length > 10);
    assert.equal(def.parameters?.type, 'object');
    assert.equal(def.output?.schema?.type, 'object');
    assert.equal(typeof def.output.render, 'function');
    assert.equal(typeof def.run, 'function');
  }
});

test('the core tool profile names only registered tools', () => {
  const names = new Set([...standardTools(), ...compositeTools()].map((def) => def.name));
  for (const name of CORE_TOOL_NAMES) {
    assert.ok(names.has(name), `core profile names an unknown tool: ${name}`);
  }
  for (const required of ['bidi_find', 'bidi_state', 'bidi_doctor', 'bidi_press', 'bidi_hover', 'bidi_scroll']) {
    assert.ok(CORE_TOOL_NAMES.has(required), `core profile is missing ${required}`);
  }
});

test('action tools accept selector, text and coordinate targets', () => {
  const byName = new Map(standardTools().map((def) => [def.name, def]));
  for (const name of ['bidi_click', 'bidi_fill', 'bidi_press', 'bidi_hover', 'bidi_screenshot', 'bidi_scroll']) {
    const properties = byName.get(name).parameters.properties;
    assert.ok(properties.selector, `${name} should accept a selector`);
    if (name !== 'bidi_scroll' && name !== 'bidi_screenshot') {
      assert.ok(properties.text, `${name} should accept a text target`);
    }
  }
  assert.deepEqual(byName.get('bidi_click').parameters.properties.pointer.enum, ['mouse', 'touch']);
  assert.ok(byName.get('bidi_screenshot').parameters.properties.scale);
  assert.ok(byName.get('bidi_screenshot').parameters.properties.maxWidth);
});

test('web_act advertises the extended op set', () => {
  const composite = compositeTools();
  const act = composite.find((def) => def.name === 'web_act');
  const description = act.parameters.properties.actions.description;
  for (const op of ['hover', 'select', 'sleep', 'waitStable', 'assert', 'screenshot', 'eval']) {
    assert.ok(description.includes(op), `web_act description is missing ${op}`);
  }
  const follow = composite.find((def) => def.name === 'web_follow');
  assert.ok(follow, 'web_follow should be registered');
  assert.ok(follow.parameters.properties.text && follow.parameters.properties.selector);
});
