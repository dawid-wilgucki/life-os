import { afterEach, describe, expect, it, vi } from 'vitest';
import { networkPermission, retrySeconds } from './camera-stream';

const permissions = (known: Record<string, string>) =>
  vi.stubGlobal('navigator', {
    permissions: {
      query: async ({ name }: { name: string }) => {
        if (!(name in known)) throw new TypeError('unknown permission');
        return { state: known[name] };
      },
    },
  });

afterEach(() => vi.unstubAllGlobals());

describe('camera stream', () => {
  it('waits longer after each failure, like the desktop viewer', () => {
    expect([0, 1, 2, 3, 9].map(retrySeconds)).toEqual([2, 5, 10, 30, 30]);
  });

  it('reads the private network permission under its new and old name', async () => {
    permissions({ 'local-network': 'denied', 'local-network-access': 'prompt' });
    expect(await networkPermission()).toBe('denied');
    permissions({ 'local-network-access': 'prompt' });
    expect(await networkPermission()).toBe('prompt');
    permissions({});
    expect(await networkPermission()).toBe('unknown');
  });
});
