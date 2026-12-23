// ptc-mode.mjs — keep composite web_* tools out of PTC model steps.
//
// A PTC root registry exposes only `run_code` to the model and binds ordinary
// tools inside the program. Denying the composite tools on a PTC Agent's own
// scope removes them from that Agent's bindings; native Agents keep them.
// Hosts without scoped restrictions fall back to leaving tools visible.

const RUN_CODE = 'run_code';

/** Whether an Agent's selected root tool registry is a PTC registry. */
export function isPtcAgent(tools, agent) {
  if (!tools || typeof tools.getAll !== 'function') return false;
  try {
    const entries = tools.getAll(agent);
    return Array.isArray(entries) && entries.length > 0
      && entries.every((entry) => entry && entry.name === RUN_CODE);
  } catch {
    return false;
  }
}

/**
 * Hide the named tools from Agents whose root registry is PTC.
 * @returns disposer that lifts every restriction and detaches listeners.
 */
export function installPtcToolFilter({ ctx, names, logger }) {
  const deny = [...new Set((names || []).filter((name) => typeof name === 'string' && name !== ''))];
  const tools = ctx?.tools;
  if (deny.length === 0 || !tools || typeof tools.getAll !== 'function' || typeof ctx?.on !== 'function') {
    return () => {};
  }
  const known = new Set();
  const restrictions = new WeakMap();
  let disposed = false;
  let muted = 0;
  let scheduled = false;

  const listAgents = () => {
    const agents = new Set(known);
    try {
      const registry = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
      if (typeof registry?.list === 'function') {
        for (const agent of registry.list()) if (agent) agents.add(agent);
      }
    } catch { /* optional host service */ }
    return agents;
  };

  const lift = (agent) => {
    const dispose = restrictions.get(agent);
    if (!dispose) return;
    restrictions.delete(agent);
    muted += 1;
    try { dispose(); } catch { /* already disposed with the Agent */ } finally { muted -= 1; }
  };

  const sync = (agent) => {
    if (disposed || !agent) return;
    const ptc = isPtcAgent(tools, agent);
    if (ptc && !restrictions.has(agent)) {
      const scoped = agent.ctx?.tools;
      if (typeof scoped?.restrict !== 'function') return;
      muted += 1;
      try {
        const dispose = scoped.restrict({ deny });
        if (typeof dispose === 'function') restrictions.set(agent, dispose);
      } catch (error) {
        logger?.debug?.(`[browser-bidi] PTC tool filter skipped: ${error?.message || error}`);
      } finally {
        muted -= 1;
      }
    } else if (!ptc) {
      lift(agent);
    }
  };

  const syncAll = () => {
    if (disposed) return;
    for (const agent of listAgents()) sync(agent);
  };

  const schedule = () => {
    if (disposed || scheduled || muted > 0) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed || muted > 0) return;
      syncAll();
    });
  };

  const offs = [];
  const listen = (event, handler) => {
    try {
      const off = ctx.on(event, handler);
      if (typeof off === 'function') offs.push(off);
    } catch { /* event not emitted by this host */ }
  };
  listen('agent/created', (payload) => {
    const agent = payload?.agent || payload;
    if (!agent) return;
    known.add(agent);
    sync(agent);
  });
  listen('agent/disposed', (payload) => {
    const agent = payload?.agent || payload;
    if (!agent) return;
    known.delete(agent);
    lift(agent);
  });
  listen('tools/change', () => schedule());

  // Pick up Agents that already existed when the plugin was (re)loaded.
  syncAll();
  return () => {
    if (disposed) return;
    disposed = true;
    for (const off of offs.splice(0)) {
      try { off(); } catch { /* ignore */ }
    }
    for (const agent of listAgents()) lift(agent);
    known.clear();
  };
}
