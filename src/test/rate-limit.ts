import { vi, onTestFinished } from 'vitest';

/**
 * An in-memory `RATE_LIMIT` binding, with the clock stopped for the rest of the
 * test. The limiter counts per clock minute, so a test that fills a limit would
 * fail whenever a minute happened to tick over halfway through it.
 */
export function limiterKV(): KVNamespace {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  onTestFinished(() => void vi.useRealTimers());
  const store = new Map<string, string>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  } as unknown as KVNamespace;
}
