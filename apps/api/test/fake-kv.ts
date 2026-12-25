/** In-memory stand-in for the KV calls the code under test makes. */
export function fakeKv() {
  const store = new Map<string, { value: string; metadata: unknown }>();
  return {
    store,
    kv: {
      get: async (key: string) => store.get(key)?.value ?? null,
      getWithMetadata: async (key: string) => store.get(key) ?? { value: null, metadata: null },
      put: async (key: string, value: string, options?: { metadata?: unknown }) => {
        store.set(key, { value, metadata: options?.metadata ?? null });
      },
      delete: async (key: string) => {
        store.delete(key);
      },
    } as unknown as KVNamespace,
  };
}
