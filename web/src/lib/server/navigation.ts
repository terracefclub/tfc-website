import { createPayloadClient, type Navigation } from './payload';

// Every page needs the menus, so they are cached per server process. Navigation must never take the site down:
// any CMS problem yields the last good answer, or nothing, and the layout then shows its built-in links.
export function createNavigationCache(load: () => Promise<Navigation>, options: { ttlMs?: number; retryMs?: number; now?: () => number } = {}) {
  const { ttlMs = 60_000, retryMs = 10_000, now = Date.now } = options;
  let value: Navigation = {}, expires = 0, pending: Promise<Navigation> | undefined;
  return (): Promise<Navigation> => {
    if (now() < expires) return Promise.resolve(value);
    pending ??= load()
      .then(result => { value = result; expires = now() + ttlMs; return value; })
      .catch(() => { expires = now() + retryMs; return value; })
      .finally(() => { pending = undefined; });
    return pending;
  };
}

const caches = new Map<string, () => Promise<Navigation>>();

export function sharedNavigation(origin: string, publicOrigin?: string): Promise<Navigation> {
  let cached = caches.get(origin);
  if (!cached) caches.set(origin, cached = createNavigationCache(async () => createPayloadClient({ origin, publicOrigin, timeoutMs: 1500 }).navigation()));
  return cached();
}
