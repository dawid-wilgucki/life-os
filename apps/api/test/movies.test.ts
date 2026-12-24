import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { parseSaveMovie, parseUpdateMovie } from '../src/routes/movies';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

const row = {
  id: 'm1', title: 'Film', status: 'watching', page_url: 'https://films.test/1', embed_url: 'https://player.test/e/1',
  poster_url: null, season: 2, episode: null, created_at: '2026-12-24T10:00:00Z', updated_at: '2026-12-24T11:00:00Z',
};
const movie = {
  id: 'm1', title: 'Film', status: 'watching', pageUrl: 'https://films.test/1', embedUrl: 'https://player.test/e/1',
  season: 2, createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T11:00:00Z',
};

let requests: Array<{ method: string; path: string; query: string; prefer: string; body: unknown }>;
let reply: () => Response;
const env = { TOKENS: fakeKv().kv, JWT_SECRET: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k', FRONTEND_ORIGIN: 'https://app.test' } as unknown as Env;

beforeEach(() => {
  requests = [];
  reply = () => Response.json(row);
  vi.stubGlobal('WebSocket', class {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push({
      method: init?.method ?? 'GET', path: url.pathname, query: decodeURIComponent(url.search),
      prefer: new Headers(init?.headers).get('prefer') ?? '', body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

async function api(method: string, path: string, body?: unknown, auth = true) {
  const jwt = await signSession({ sub: 'user', email: 'test@example.com' }, 'secret');
  const request = new Request(`https://api.test/api/movies${path}`, {
    method, headers: auth ? { Authorization: `Bearer ${jwt}` } : {}, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch!(request as never, env, { waitUntil() {}, passThroughOnException() {} } as never);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

it('requires a session', async () => {
  expect((await api('GET', '', undefined, false)).status).toBe(401);
  expect(requests).toEqual([]);
});

it('lists movies, most recently touched first', async () => {
  reply = () => Response.json([row]);
  expect(await api('GET', '')).toEqual({ status: 200, body: [movie] });
  expect(requests[0].query).toContain('order=updated_at.desc');
});

it('saves by page address without touching status or episode', async () => {
  const res = await api('POST', '', { title: ' Film ', pageUrl: 'https://films.test/1', embedUrl: 'https://player.test/e/1', status: 'watched' });
  expect(res).toEqual({ status: 201, body: movie });
  expect(requests[0]).toMatchObject({ method: 'POST', path: '/rest/v1/movies', body: { title: 'Film', page_url: 'https://films.test/1', embed_url: 'https://player.test/e/1' } });
  expect(requests[0].query).toContain('on_conflict=page_url');
  expect(requests[0].prefer).toContain('resolution=merge-duplicates');
});

it('rejects bad input before reaching the database', async () => {
  expect((await api('POST', '', { title: 'x' })).body).toEqual({ error: 'link_required' });
  expect((await api('PATCH', '/m1', {})).status).toBe(400);
  expect(requests).toEqual([]);
});

it('updates and deletes a single movie', async () => {
  expect(await api('PATCH', '/m1', { status: 'watching', season: 2, episode: null })).toEqual({ status: 200, body: movie });
  expect(requests[0]).toMatchObject({ method: 'PATCH', body: { status: 'watching', season: 2, episode: null } });
  expect(requests[0].query).toContain('id=eq.m1');
  reply = () => new Response(null, { status: 204 });
  expect((await api('DELETE', '/m1')).status).toBe(204);
  expect(requests[1]).toMatchObject({ method: 'DELETE' });
  expect(requests[1].query).toContain('id=eq.m1');
});

it('answers 404 when the updated movie is gone', async () => {
  reply = () => Response.json([]);
  expect((await api('PATCH', '/nope', { status: 'watched' })).status).toBe(404);
});

it('reports a database error, e.g. before the migration is applied', async () => {
  reply = () => Response.json({ message: 'relation "movies" does not exist' }, { status: 404 });
  expect(await api('GET', '')).toMatchObject({ status: 500, body: { error: 'db_error' } });
});

it('accepts only https links', () => {
  for (const embedUrl of ['javascript:alert(1)', 'http://player.test/1', 'data:text/html,x', '/relative', 5, `https://a.test/${'x'.repeat(2000)}`]) {
    expect(parseSaveMovie({ title: 'x', embedUrl })).toEqual({ error: 'invalid_url' });
  }
  expect(parseSaveMovie({ title: 'x', embedUrl: 'https://a.test/1', posterUrl: '' })).toMatchObject({ embedUrl: 'https://a.test/1' });
  expect(parseSaveMovie({ title: '  ', embedUrl: 'https://a.test/1' })).toEqual({ error: 'title_required' });
  expect(parseSaveMovie(null)).toEqual({ error: 'invalid_body' });
});

it('validates updates', () => {
  expect(parseUpdateMovie({ status: 'seen' })).toEqual({ error: 'invalid_status' });
  expect(parseUpdateMovie({ season: 1.5 })).toEqual({ error: 'invalid_season' });
  expect(parseUpdateMovie({ episode: -1 })).toEqual({ error: 'invalid_episode' });
  expect(parseUpdateMovie({ id: 'x' })).toEqual({ error: 'nothing_to_update' });
});
