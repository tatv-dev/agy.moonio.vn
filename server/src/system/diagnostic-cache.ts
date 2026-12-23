// A single, disposable in-memory value. Clearing never cancels a caller or
// allows a probe started before the clear to repopulate the cache.
export function diagnosticCache<T>(load: () => Promise<T>, ttlMs = 30_000) {
  let saved: { value: T; expiresAt: number } | undefined;
  let pending: { result: Promise<T>; cacheable: boolean } | undefined;

  function current() {
    if (saved && saved.expiresAt <= Date.now()) saved = undefined;
    return saved;
  }

  return {
    get(): Promise<T> {
      const entry = current();
      if (entry) return Promise.resolve(entry.value);
      if (pending) return pending.result;
      const flight = {
        cacheable: true,
        result: Promise.resolve().then(load).then(value => {
          if (flight.cacheable) saved = { value, expiresAt: Date.now() + ttlMs };
          return value;
        }).finally(() => { pending = undefined; }),
      };
      pending = flight;
      return flight.result;
    },
    entries() { return current() ? 1 : 0; },
    bytes() {
      const entry = current();
      if (!entry) return 0;
      try { return Buffer.byteLength(JSON.stringify(entry.value), 'utf8'); } catch { return 0; }
    },
    clear() {
      const count = current() ? 1 : 0;
      saved = undefined;
      if (pending) pending.cacheable = false;
      return count;
    },
  };
}
