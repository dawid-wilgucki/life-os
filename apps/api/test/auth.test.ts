import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

const OWNER = { id: 'owner-id', email: 'owner@example.com' };

/** Rows of google_accounts; null makes every read of the table fail. */
let accounts: Array<{ id: string; email: string }> | null;
let claims: Record<string, unknown>;
let sent: Array<{ method: string; url: URL; body: string }>;
let store: ReturnType<typeof fakeKv>['store'];
let env: Env;

beforeEach(() => {
  accounts = [OWNER];
  claims = { sub: 'google-id', email: OWNER.email, email_verified: true };
  sent = [];
  const kv = fakeKv();
  store = kv.store;
  env = {
    TOKENS: kv.kv, JWT_SECRET: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
    FRONTEND_ORIGIN: 'https://app.test', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'cs',
    GOOGLE_REDIRECT_URI: 'https://api.test/auth/google/callback',
  } as unknown as Env;
  vi.stubGlobal('WebSocket', class {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? 'GET';
    sent.push({ method, url, body: String(init?.body ?? '') });
    if (url.pathname === '/token') {
      const idToken = `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
      return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope: 'openid', id_token: idToken });
    }
    if (!url.pathname.endsWith('/google_accounts')) return Response.json([]);
    if (method === 'POST') return Response.json({ id: 'new-id' }, { status: 201 });
    if (method === 'PATCH') return new Response(null, { status: 204 });
    if (!accounts) return Response.json({ message: 'db down' }, { status: 500 });
    const id = url.searchParams.get('id');
    return Response.json(id ? accounts.filter((a) => `eq.${a.id}` === id) : accounts);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const call = (path: string, token?: string) =>
  worker.fetch!(
    new Request(`https://api.test${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }) as never,
    env,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
const signIn = async (email: string) => {
  claims.email = email;
  await env.TOKENS.put('oauth_state:s', '1');
  return call('/auth/google/callback?code=c&state=s');
};
const writes = () => sent.filter((r) => r.url.host === 'db.test' && r.method !== 'GET');
const tokenFrom = (res: Response) => decodeURIComponent(new URL(res.headers.get('location')!).hash.replace('#token=', ''));
const sub = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
const session = (id: string) => signSession({ sub: id, email: 'test@example.com' }, 'secret');

async function expectRefused(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get('location')).toBeNull();
  expect(writes()).toEqual([]);
  expect([...store.keys()].filter((key) => key.startsWith('access_token:'))).toEqual([]);
}

// ------------------------------------------------------------------- sign-in

it('keeps signing in the stored account', async () => {
  const res = await signIn(OWNER.email);
  expect(res.status).toBe(302);
  expect(sub(tokenFrom(res))).toBe(OWNER.id);
  expect(writes()).toHaveLength(1);
  expect(writes()[0].method).toBe('PATCH');
  expect(writes()[0].url.searchParams.get('id')).toBe(`eq.${OWNER.id}`);
  expect(JSON.parse(writes()[0].body)).toMatchObject({ refresh_token: 'refresh' });
});

it('recognises the stored account in other letter case and when it is stored twice', async () => {
  accounts = [OWNER, { ...OWNER, id: 'duplicate' }];
  const res = await signIn('Owner@Example.com');
  expect(sub(tokenFrom(res))).toBe(OWNER.id);
  expect(writes().map((r) => r.method)).toEqual(['PATCH']);
});

it('refuses a new account and stores nothing of it', async () => {
  const res = await signIn('stranger@example.com');
  await expectRefused(res, 403);
  expect(await res.text()).toContain('Access denied');
});

it('accepts the first account when none is stored', async () => {
  accounts = [];
  const res = await signIn(OWNER.email);
  expect(sub(tokenFrom(res))).toBe('new-id');
  expect(writes().map((r) => r.method)).toEqual(['POST']);
  expect(JSON.parse(writes()[0].body)).toMatchObject({ email: OWNER.email, refresh_token: 'refresh' });
});

it('refuses when the accounts cannot be read', async () => {
  accounts = null;
  await expectRefused(await signIn(OWNER.email), 500);
});

it('refuses an email that Google has not verified, or none', async () => {
  claims.email_verified = false;
  await expectRefused(await signIn(OWNER.email), 403);
  claims = { sub: 'google-id' };
  await expectRefused(await signIn(undefined as never), 403);
});

it('lets the optional list add accounts, without locking out the stored one', async () => {
  env.ALLOWED_EMAILS = ' Second@example.com , third@example.com';
  expect((await signIn('second@example.com')).status).toBe(302);
  expect((await signIn(OWNER.email)).status).toBe(302);
  sent = [];
  store.clear();
  await expectRefused(await signIn('stranger@example.com'), 403);
  // With a list, even an empty table does not accept just anyone.
  accounts = [];
  await expectRefused(await signIn('stranger@example.com'), 403);
});

it('treats an empty list as no list', async () => {
  env.ALLOWED_EMAILS = ' ';
  await expectRefused(await signIn('stranger@example.com'), 403);
  accounts = [];
  expect((await signIn(OWNER.email)).status).toBe(302);
});

// ------------------------------------------------------------------ sessions

it('lets the stored account use the API', async () => {
  const token = await session(OWNER.id);
  expect((await call('/api/habits', token)).status).toBe(200);
  expect(await (await call('/auth/status', token)).json()).toMatchObject({ authenticated: true });
});

it('ends the sessions of a removed account everywhere', async () => {
  const token = await session('removed-id');
  const modules = [
    'tasks', 'calendar', 'inbox', 'investments', 'wardrobe', 'trips', 'maintenance', 'habits', 'subscriptions', 'movies', 'books',
    'lists', 'meal-plan', 'solar', 'weather', 'day-plan', 'chat', 'profile', 'job-search', 'shelly', 'camera',
  ];
  for (const name of modules) expect([name, (await call(`/api/${name}`, token)).status]).toEqual([name, 401]);
  // These two also take the token from the address, for <img>.
  expect((await call(`/api/wardrobe/photo/a.jpg?token=${token}`)).status).toBe(401);
  expect((await call(`/api/books/b1/cover?token=${token}`)).status).toBe(401);
  expect(await (await call('/auth/status', token)).json()).toEqual({ authenticated: false });
  expect(sent.every((r) => r.url.pathname.endsWith('/google_accounts'))).toBe(true);
});

it('does not let a session in when the account cannot be checked, but does not log it out either', async () => {
  accounts = null;
  expect((await call('/api/habits', await session(OWNER.id))).status).toBe(500);
  expect(sent.every((r) => r.url.pathname.endsWith('/google_accounts'))).toBe(true);
});
