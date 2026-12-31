import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { parseSaveMovie, parseUpdateMovie } from '../src/routes/movies';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

const video = {
  id: 'v1', movie_id: 'm1', season: 2, episode: null, page_url: 'https://films.test/1', embed_url: 'https://player.test/e/1',
  position_seconds: 0, duration_seconds: null, last_played_at: null, watched_at: null, created_at: '2026-12-24T10:00:00Z',
};
const row = {
  id: 'm1', title: 'Film', status: 'watching', poster_url: null,
  created_at: '2026-12-24T10:00:00Z', updated_at: '2026-12-24T11:00:00Z', movie_videos: [video],
};
const links = { season: 2, pageUrl: 'https://films.test/1', embedUrl: 'https://player.test/e/1' };
const movie = {
  id: 'm1', title: 'Film', status: 'watching', ...links, videos: [{ id: 'v1', ...links, position: 0 }],
  createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T11:00:00Z',
};
const MOVIE_ID = '3f0c1b52-7f1e-4c55-9d0a-1b2c3d4e5f60';

let requests: Array<{ method: string; path: string; query: string; prefer: string; body: unknown }>;
let reply: (path: string, method: string) => Response;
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
    return reply(url.pathname, init?.method ?? 'GET');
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
  expect(requests[0].query).toContain('movie_videos(*)');
});

it('takes the links and the episode from the last played video', async () => {
  const newer = { ...video, id: 'v2', episode: 2, page_url: 'https://films.test/2', created_at: '2026-12-26T10:00:00Z' };
  const played = { ...video, id: 'v3', episode: 1, position_seconds: 600, duration_seconds: 3000, last_played_at: '2026-12-25T10:00:00Z' };
  reply = () => Response.json([{ ...row, movie_videos: [video, newer, played] }, { ...row, movie_videos: [video, newer] }, { ...row, movie_videos: [] }]);
  const [first, second, empty] = (await api('GET', '')).body;
  expect(first).toMatchObject({ season: 2, episode: 1, videos: [{ id: 'v3', position: 600, duration: 3000 }, { id: 'v2' }, { id: 'v1' }] });
  expect(second).toMatchObject({ episode: 2, pageUrl: 'https://films.test/2' });
  expect(empty).toMatchObject({ title: 'Film', videos: [] });
});

it('saves a film through one database function', async () => {
  reply = (path) => Response.json(path.includes('/rpc/') ? 'm1' : row);
  const res = await api('POST', '', { title: ' Film ', pageUrl: 'https://films.test/1', embedUrl: 'https://player.test/e/1', status: 'watched' });
  expect(res).toEqual({ status: 201, body: movie });
  expect(requests[0]).toMatchObject({ method: 'POST', path: '/rest/v1/rpc/save_movie_video' });
  // The status is not passed on, so saving again keeps it.
  expect(requests[0].body).toEqual({
    p_title: 'Film', p_page_url: 'https://films.test/1', p_embed_url: 'https://player.test/e/1', p_poster_url: null,
    p_season: null, p_episode: null, p_movie_id: null,
  });
  expect(requests[1].query).toContain('id=eq.m1');
});

it('adds an episode to a series that is already saved', async () => {
  reply = (path) => Response.json(path.includes('/rpc/') ? MOVIE_ID : row);
  await api('POST', '', { title: 'Serial', embedUrl: 'https://player.test/e/2', season: 1, episode: 2, movieId: MOVIE_ID });
  expect(requests[0].body).toMatchObject({ p_season: 1, p_episode: 2, p_movie_id: MOVIE_ID, p_page_url: null });
});

it('explains why a video cannot be saved', async () => {
  const save = (code: string) => {
    reply = () => Response.json({ code, message: 'x' }, { status: 409 });
    return api('POST', '', { title: 'x', pageUrl: 'https://films.test/1', movieId: MOVIE_ID });
  };
  expect(await save('23503')).toEqual({ status: 404, body: { error: 'not_found' } });
  expect(await save('23505')).toEqual({ status: 409, body: { error: 'already_saved' } });
  expect(await save('XX000')).toMatchObject({ status: 500, body: { error: 'db_error' } });
});

it('rejects bad input before reaching the database', async () => {
  expect((await api('POST', '', { title: 'x' })).body).toEqual({ error: 'link_required' });
  expect((await api('PATCH', '/m1', {})).status).toBe(400);
  expect(requests).toEqual([]);
});

it('updates the status and the episode, each in its own table', async () => {
  reply = (path, method) => Response.json(path.endsWith('/movies') ? row : method === 'GET' ? [video] : null);
  expect(await api('PATCH', '/m1', { status: 'watching', episode: null })).toEqual({ status: 200, body: movie });
  expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
    'GET /rest/v1/movie_videos', 'PATCH /rest/v1/movie_videos', 'PATCH /rest/v1/movies',
  ]);
  expect(requests[1].body).toEqual({ episode: null });
  expect(requests[1].query).toContain('id=eq.v1');
  expect(requests[2].body).toEqual({ status: 'watching', updated_at: expect.any(String) });
  expect(requests[2].query).toContain('id=eq.m1');
});

it('leaves the videos alone when only the status changes', async () => {
  await api('PATCH', '/m1', { status: 'watched' });
  expect(requests.map((r) => r.path)).toEqual(['/rest/v1/movies']);
});

it('refuses an episode number that is already taken', async () => {
  reply = (_path, method) => (method === 'GET' ? Response.json([video]) : Response.json({ code: '23505', message: 'x' }, { status: 409 }));
  expect(await api('PATCH', '/m1', { episode: 3 })).toEqual({ status: 409, body: { error: 'episode_exists' } });
  expect(requests).toHaveLength(2);
});

it('deletes a single movie', async () => {
  reply = () => new Response(null, { status: 204 });
  expect((await api('DELETE', '/m1')).status).toBe(204);
  expect(requests[0]).toMatchObject({ method: 'DELETE', path: '/rest/v1/movies' });
  expect(requests[0].query).toContain('id=eq.m1');
});

it('answers 404 when the updated movie is gone', async () => {
  reply = () => Response.json([]);
  expect((await api('PATCH', '/nope', { status: 'watched' })).status).toBe(404);
  expect((await api('PATCH', '/nope', { episode: 1 })).status).toBe(404);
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

it('validates the episode and the film it belongs to', () => {
  const film = { title: 'x', embedUrl: 'https://a.test/1' };
  expect(parseSaveMovie({ ...film, season: 0, episode: null })).toEqual({ ...film, season: 0 });
  expect(parseSaveMovie({ ...film, season: '1' })).toEqual({ error: 'invalid_season' });
  expect(parseSaveMovie({ ...film, episode: 10000 })).toEqual({ error: 'invalid_episode' });
  expect(parseSaveMovie({ ...film, movieId: 'm1' })).toEqual({ error: 'invalid_movie' });
});

it('validates updates', () => {
  expect(parseUpdateMovie({ status: 'seen' })).toEqual({ error: 'invalid_status' });
  expect(parseUpdateMovie({ season: 1.5 })).toEqual({ error: 'invalid_season' });
  expect(parseUpdateMovie({ episode: -1 })).toEqual({ error: 'invalid_episode' });
  expect(parseUpdateMovie({ id: 'x' })).toEqual({ error: 'nothing_to_update' });
});
