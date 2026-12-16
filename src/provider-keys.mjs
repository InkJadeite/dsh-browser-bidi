// provider-keys.mjs — the configured provider credentials a System One client
// may borrow, described for the settings page. Values never leave the Host:
// the UI receives credential reference names and whether each one is set.

const REF_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function asRef(value) {
  const text = String(value || '').trim();
  return REF_NAME.test(text) ? text : '';
}

function derivedRef(provider) {
  return asRef(`${String(provider || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`);
}

function profileFromSettings(descriptors, entry, provider) {
  if (entry) {
    const descriptor = descriptors.find((item) => item.ns === entry.settingsNs);
    let value = descriptor?.value;
    for (const key of entry.settingsPath || []) value = value?.[key];
    if (value && typeof value === 'object') return value;
  }
  // A live adapter may not publish a directory entry; the settings form still
  // keeps this route's profile under `providers`, so look there directly.
  for (const descriptor of descriptors) {
    const candidate = descriptor?.value?.providers?.[provider];
    if (candidate && typeof candidate === 'object') return candidate;
  }
  return null;
}

/**
 * List configured provider keys, grouped by credential reference. A provider's
 * explicit `apiKeyEnv` profile field wins; routes that rely on a platform-
 * derived reference (for example opencode-go or xiaomi-token-plan-cn) fall back
 * to `<PROVIDER>_API_KEY`.
 */
export async function listProviderKeys(ctx, currentRef = '') {
  const get = (name) => (typeof ctx?.get === 'function' ? ctx.get(name) : null);
  const llm = get('llm');
  const credentials = get('credentials');
  const settings = get('settings');

  const live = typeof llm?.listProviders === 'function' ? llm.listProviders() : [];
  if (!Array.isArray(live) || live.length === 0) return [];
  const directory = typeof llm?.listConfigurableProviders === 'function'
    ? llm.listConfigurableProviders() : [];
  let descriptors = [];
  try {
    descriptors = typeof settings?.describe === 'function' ? settings.describe({ redactSecrets: true }) : [];
  } catch {
    descriptors = [];
  }
  if (!Array.isArray(descriptors)) descriptors = [];

  const byRef = new Map();
  const want = asRef(currentRef);
  for (const provider of live) {
    const id = String(provider?.id || '');
    if (!id) continue;
    const entry = Array.isArray(directory) ? directory.find((item) => item.provider === id) : null;
    const profile = profileFromSettings(descriptors, entry, id);
    const ref = asRef(profile?.apiKeyEnv) || derivedRef(id);
    if (!ref) continue;

    let configured = false;
    if (typeof credentials?.describe === 'function') {
      try {
        const info = await credentials.describe(ref);
        configured = Boolean(info?.configured);
      } catch {
        configured = false;
      }
    } else if (process.env[ref] !== undefined) {
      configured = process.env[ref] !== '';
    }
    if (!configured && ref !== want) continue;

    const existing = byRef.get(ref) || { ref, configured, providers: [] };
    existing.configured = existing.configured || configured;
    existing.providers.push({ id, name: String(provider?.name || id) });
    byRef.set(ref, existing);
  }

  return [...byRef.values()].sort((left, right) => {
    if (left.configured !== right.configured) return left.configured ? -1 : 1;
    return left.ref.localeCompare(right.ref);
  });
}
