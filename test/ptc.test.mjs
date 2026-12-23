import test from 'node:test';
import assert from 'node:assert/strict';
import { isPtcAgent, installPtcToolFilter } from '../src/ptc-mode.mjs';

const COMPOSITES = ['web_open', 'web_act', 'web_read'];
const tick = () => new Promise((resolve) => setImmediate(resolve));

function harness(initial = []) {
  const listeners = new Map();
  const agents = new Set();
  const emit = (event, payload) => {
    for (const fn of [...(listeners.get(event) || [])]) fn(payload);
  };
  const makeAgent = (id, mode = 'native', { canRestrict = true } = {}) => {
    const agent = {
      id, mode, restricted: new Set(), restrictCalls: 0, liveRestrictions: 0,
      ctx: {
        tools: canRestrict ? {
          restrict(filter) {
            agent.restrictCalls += 1;
            agent.liveRestrictions += 1;
            agent.restricted = new Set(filter.deny || []);
            emit('tools/change');
            let active = true;
            return () => {
              if (!active) return;
              active = false;
              agent.liveRestrictions -= 1;
              agent.restricted = new Set();
              emit('tools/change');
            };
          },
        } : {},
      },
    };
    agents.add(agent);
    return agent;
  };
  const ctx = {
    tools: {
      getAll(agent) {
        if (agent.mode === 'throws') throw new Error('root unavailable');
        return agent.mode === 'ptc'
          ? [{ name: 'run_code' }]
          : [{ name: 'bidi_text' }, { name: 'web_act' }];
      },
    },
    on(event, handler) {
      const set = listeners.get(event) || new Set();
      set.add(handler);
      listeners.set(event, set);
      return () => set.delete(handler);
    },
    get(service) {
      return service === 'agents' ? { list: () => [...agents] } : undefined;
    },
    emit,
    agents,
    makeAgent,
  };
  for (const spec of initial) ctx.makeAgent(spec.id, spec.mode, spec.options);
  return ctx;
}

test('isPtcAgent recognizes a PTC root and tolerates unavailable roots', () => {
  const ctx = harness([{ id: 'ptc', mode: 'ptc' }, { id: 'native', mode: 'native' }, { id: 'broken', mode: 'throws' }]);
  const [ptc, native, broken] = [...ctx.agents];
  assert.equal(isPtcAgent(ctx.tools, ptc), true);
  assert.equal(isPtcAgent(ctx.tools, native), false);
  assert.equal(isPtcAgent(ctx.tools, broken), false);
  assert.equal(isPtcAgent(null, ptc), false);
  assert.equal(isPtcAgent({ getAll: () => [] }, ptc), false);
  assert.equal(isPtcAgent({ getAll: () => [{ name: 'run_code' }, { name: 'run_code' }] }, ptc), true);
});

test('composites are denied only on PTC agents, including agents created later', async () => {
  const ctx = harness([{ id: 'ptc-now', mode: 'ptc' }, { id: 'native-now', mode: 'native' }]);
  const [ptcNow, nativeNow] = [...ctx.agents];
  const dispose = installPtcToolFilter({ ctx, names: COMPOSITES });
  try {
    assert.equal(ptcNow.restrictCalls, 1);
    assert.deepEqual([...ptcNow.restricted].sort(), [...COMPOSITES].sort());
    assert.equal(nativeNow.restrictCalls, 0);
    assert.equal(ptcNow.restricted.has('bidi_text'), false);

    const ptcLater = ctx.makeAgent('ptc-later', 'ptc');
    const nativeLater = ctx.makeAgent('native-later', 'native');
    ctx.emit('agent/created', { agent: ptcLater });
    ctx.emit('agent/created', { agent: nativeLater });
    assert.deepEqual([...ptcLater.restricted].sort(), [...COMPOSITES].sort());
    assert.equal(nativeLater.restrictCalls, 0);
  } finally {
    dispose();
  }
  assert.equal(ptcNow.liveRestrictions, 0);
  assert.equal(nativeNow.liveRestrictions, 0);
});

test('switching an agent to native lifts the deny and switching back re-applies it', async () => {
  const ctx = harness([{ id: 'a', mode: 'ptc' }]);
  const [agent] = [...ctx.agents];
  const dispose = installPtcToolFilter({ ctx, names: COMPOSITES });
  try {
    assert.equal(agent.liveRestrictions, 1);
    agent.mode = 'native';
    ctx.emit('tools/change');
    await tick();
    assert.equal(agent.liveRestrictions, 0);
    assert.equal(agent.restricted.size, 0);
    agent.mode = 'ptc';
    ctx.emit('tools/change');
    await tick();
    assert.equal(agent.liveRestrictions, 1);
    assert.ok(agent.restricted.has('web_act'));
  } finally {
    dispose();
  }
});

test('a disposed agent loses its restriction and the plugin disposer detaches listeners', async () => {
  const ctx = harness([{ id: 'a', mode: 'ptc' }]);
  const [agent] = [...ctx.agents];
  const dispose = installPtcToolFilter({ ctx, names: COMPOSITES });
  assert.equal(agent.liveRestrictions, 1);
  ctx.agents.delete(agent);
  ctx.emit('agent/disposed', { agent });
  assert.equal(agent.liveRestrictions, 0);
  dispose();
  const later = ctx.makeAgent('later', 'ptc');
  ctx.emit('agent/created', { agent: later });
  assert.equal(later.restrictCalls, 0);
});

test('hosts without scoped restrictions keep every tool and do not fail', () => {
  const ctx = harness([{ id: 'old', mode: 'ptc', options: { canRestrict: false } }]);
  const [agent] = [...ctx.agents];
  const dispose = installPtcToolFilter({ ctx, names: COMPOSITES });
  assert.equal(agent.restrictCalls, 0);
  dispose();
  const noop = installPtcToolFilter({ ctx: {}, names: COMPOSITES });
  assert.equal(typeof noop, 'function');
  noop();
});
