import test from 'node:test';
import assert from 'node:assert/strict';
import { standardTools } from '../src/tools-standard.mjs';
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
