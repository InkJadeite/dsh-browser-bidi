// leases.mjs — per-page ownership for multi-agent safety. A lease names one
// owner key (agent/session) and expires after its TTL. The default mode `warn`
// reports contention without blocking; `enforce` refuses other owners.
export class LeaseStore {
  #leases = new Map();

  constructor({ getConfig }) {
    this.getConfig = getConfig;
  }

  get mode() {
    return this.getConfig().leaseMode;
  }

  #ownerOf(owner) {
    return String(owner || 'root');
  }

  #prune() {
    const now = Date.now();
    const ttl = this.getConfig().leaseTtlMs;
    for (const [pageId, lease] of this.#leases) {
      if (now - lease.lastUsedAt > ttl) this.#leases.delete(pageId);
    }
  }

  claim(pageId, owner, label = '') {
    this.#prune();
    const ownerKey = this.#ownerOf(owner);
    const existing = this.#leases.get(pageId);
    if (existing && existing.owner !== ownerKey && this.mode === 'enforce') {
      throw new Error(`page ${pageId} is leased by "${existing.label || existing.owner}"; call bidi_lease action=release only as its owner, or use another page`);
    }
    const token = `bidi:${pageId}:${Math.random().toString(16).slice(2, 10)}`;
    const lease = {
      pageId, token, owner: ownerKey, label: String(label || ''),
      createdAt: existing?.createdAt ?? Date.now(), lastUsedAt: Date.now(),
    };
    this.#leases.set(pageId, lease);
    return lease;
  }

  release(pageId, owner) {
    const existing = this.#leases.get(pageId);
    if (!existing) return { released: false, reason: 'no lease' };
    if (existing.owner !== this.#ownerOf(owner) && this.mode === 'enforce') {
      throw new Error(`page ${pageId} is leased by "${existing.label || existing.owner}"`);
    }
    this.#leases.delete(pageId);
    return { released: true, pageId };
  }

  /** Returns a warning string when another owner holds the page. */
  check(pageId, owner) {
    this.#prune();
    if (this.mode === 'off') return null;
    const lease = this.#leases.get(pageId);
    if (!lease) return null;
    if (lease.owner === this.#ownerOf(owner)) {
      lease.lastUsedAt = Date.now();
      return null;
    }
    const message = `page ${pageId} is leased by "${lease.label || lease.owner}"`;
    if (this.mode === 'enforce') throw new Error(message);
    return message;
  }

  list() {
    this.#prune();
    return {
      mode: this.mode,
      leases: [...this.#leases.values()].map((lease) => ({
        pageId: lease.pageId, token: lease.token, owner: lease.owner, label: lease.label,
        ageMs: Date.now() - lease.createdAt, idleMs: Date.now() - lease.lastUsedAt,
      })),
    };
  }
}
