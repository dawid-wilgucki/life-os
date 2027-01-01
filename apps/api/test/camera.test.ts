import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { CameraSession } from '@life-os/shared-types';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import type { Env } from '../src/types';

// The session's account exists; auth.test.ts covers the check itself.
vi.mock('../src/lib/accounts', () => ({ accountExists: async () => true }));

const env = { JWT_SECRET: 'session-secret', CAMERA_BASE_URL: 'https://home.example:8443/\n', CAMERA_BRIDGE_SECRET: 'bridge-secret\r\n', FRONTEND_ORIGIN: 'https://app.test' } as Env;
const get = async (environment: Env, authorization?: string) =>
  worker.fetch!(new Request('https://api.test/api/camera', { headers: authorization ? { Authorization: authorization } : {} }) as never, environment, {} as never);
const session = async () => `Bearer ${await signSession({ sub: 'user', email: 'test@example.com' }, 'session-secret')}`;

it('signs a short-lived token that the bridge can verify', async () => {
  const response = await get(env, await session());
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const { baseUrl, token } = (await response.json()) as CameraSession;
  expect(baseUrl).toBe('https://home.example:8443');
  const [header, payload, signature] = token.split('.');
  expect(createHmac('sha256', 'bridge-secret').update(`${header}.${payload}`).digest('base64url')).toBe(signature);
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
  expect(claims.aud).toBe('camera');
  expect(claims.exp - Date.now() / 1000).toBeGreaterThan(100);
  expect(claims.exp - Date.now() / 1000).toBeLessThanOrEqual(120);
});

it('needs a signed-in user, and a camera token is not a session', async () => {
  expect((await get(env)).status).toBe(401);
  const { token } = (await (await get(env, await session())).json()) as CameraSession;
  expect((await get(env, `Bearer ${token}`)).status).toBe(401);
});

it('says when the camera is not configured', async () => {
  const response = await get({ ...env, CAMERA_BRIDGE_SECRET: undefined }, await session());
  expect([response.status, await response.json()]).toEqual([503, { error: 'camera_not_configured' }]);
});
