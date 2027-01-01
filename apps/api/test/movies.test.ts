import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { parseProgress, parseSaveMovie, parseUpdateMovie, parseUpdateVideo } from '../src/routes/movies';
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

it('updates a film through one database function', async () => {
  reply = (path) => Response.json(path.includes('/rpc/') ? true : row);
  expect(await api('PATCH', '/m1', { status: 'watching', season: 2, episode: null })).toEqual({ status: 200, body: movie });
  expect(requests[0]).toMatchObject({ method: 'POST', path: '/rest/v1/rpc/update_movie' });
  // Only the given fields: null clears the episode, a missing field stays as it is.
  expect(requests[0].body).toEqual({ p_id: 'm1', p_changes: { status: 'watching', season: 2, episode: null } });
  expect(requests[1].query).toContain('id=eq.m1');
});

it('refuses an episode number that is already taken', async () => {
  reply = () => Response.json({ code: '23505', message: 'x' }, { status: 409 });
  expect(await api('PATCH', '/m1', { episode: 3 })).toEqual({ status: 409, body: { error: 'episode_exists' } });
});

it('deletes a single movie', async () => {
  reply = () => new Response(null, { status: 204 });
  expect((await api('DELETE', '/m1')).status).toBe(204);
  expect(requests[0]).toMatchObject({ method: 'DELETE', path: '/rest/v1/movies' });
  expect(requests[0].query).toContain('id=eq.m1');
});

it('answers 404 when the updated movie is gone', async () => {
  reply = () => Response.json(false);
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

it('checks the position', () => {
  expect(parseProgress({ position: 61.9, duration: 7200.4 })).toEqual({ position: 61, duration: 7200 });
  expect(parseProgress({ position: 0, at: 5 })).toEqual({ position: 0, at: 5 });
  for (const body of [null, {}, { position: -1 }, { position: '5' }, { position: 90000 }, { position: 5, duration: 0 }, { position: 5, duration: null }, { position: 90, duration: 60 }, { position: 5, at: 'x' }]) {
    expect(parseProgress(body)).toHaveProperty('error');
  }
});

const progress = (body: unknown, id = MOVIE_ID) => api('PATCH', `/videos/${id}/progress`, body);
/** Answers for one video; the film row is what the last read returns. */
function playing(episode: number | null, film: { tmdb_type: string | null; status: string }) {
  reply = (path) => Response.json(path.endsWith('/movie_videos') ? { movie_id: 'm1', season: null, episode, movies: film } : row);
}

it('keeps the saved position during the opening', async () => {
  expect(await progress({ position: 100, duration: 7200 })).toEqual({ status: 204, body: null });
  expect(requests).toEqual([]);
});

it('saves the position and marks the film as being watched', async () => {
  playing(null, { tmdb_type: 'movie', status: 'to_watch' });
  expect(await progress({ position: 3600.7, duration: 7200 })).toEqual({ status: 200, body: movie });
  expect(requests[0]).toMatchObject({ method: 'PATCH', path: '/rest/v1/movie_videos', body: { position_seconds: 3600, duration_seconds: 7200 } });
  expect(requests[0].body).not.toHaveProperty('watched_at');
  expect(requests[1].body).toEqual({ status: 'watching' });
  expect(requests[1].query).toContain('status=eq.to_watch'); // not when it was marked as watched meanwhile
});

it('lets a newer save win over one that arrives late', async () => {
  const at = Date.parse('2026-12-31T20:00:00Z');
  reply = (_, method) => Response.json(method === 'PATCH' ? [] : [{ id: MOVIE_ID }]);
  expect(await progress({ position: 3600, duration: 7200, at })).toEqual({ status: 204, body: null });
  expect(requests[0].query).toContain('last_played_at=is.null');
  expect(requests[1].query).toContain('last_played_at=lt.2026-12-31T20:00:00.000Z');
  expect(requests[0].body).toMatchObject({ last_played_at: '2026-12-31T20:00:00.000Z' });
  requests = [];
  await progress({ position: 3600, at: Date.now() + 9e6 }); // a clock that is ahead
  expect(Date.parse((requests[0].body as { last_played_at: string }).last_played_at)).toBeLessThanOrEqual(Date.now());
});

it('saves a time typed in by hand, also zero', async () => {
  playing(null, { tmdb_type: 'movie', status: 'watching' });
  await progress({ position: 0 });
  expect(requests[0].body).toEqual({ position_seconds: 0, last_played_at: expect.any(String) });
  expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
});

it('marks a film as watched near its end, but not a whole series', async () => {
  const end = { position: 6500, duration: 7200 };
  playing(null, { tmdb_type: 'movie', status: 'watching' });
  await progress(end);
  expect(requests[0].body).toMatchObject({ position_seconds: 0, watched_at: expect.any(String) });
  expect(requests[1].body).toEqual({ status: 'watched' });

  for (const [episode, type] of [[3, null], [null, 'tv']] as const) {
    requests = [];
    playing(episode, { tmdb_type: type, status: 'watching' });
    await progress(end);
    expect(requests.filter((r) => r.path.endsWith('/movies') && r.method === 'PATCH')).toEqual([]);
  }
});

it('keeps "watched" when the film is played again', async () => {
  playing(null, { tmdb_type: 'movie', status: 'watched' });
  await progress({ position: 3600, duration: 7200 });
  expect(requests.map((r) => r.method)).toEqual(['PATCH', 'GET']);
});

it('reports an unknown video', async () => {
  reply = () => Response.json([]);
  expect((await progress({ position: 5 })).status).toBe(404);
  expect((await progress({ position: 5 }, 'x')).status).toBe(404);
});

it('forgets the position of a film marked as watched', async () => {
  reply = (path) => Response.json(path.includes('/rpc/') ? true : row);
  await api('PATCH', '/m1', { status: 'watched' });
  expect(requests[1]).toMatchObject({ method: 'PATCH', path: '/rest/v1/movie_videos', body: { position_seconds: 0 } });
  expect(requests[1].query).toContain('movie_id=eq.m1');
});

it('changes the number of an episode and whether it was watched', async () => {
  const change = (body: unknown) => api('PATCH', `/videos/${MOVIE_ID}`, body);
  playing(3, { tmdb_type: 'tv', status: 'to_watch' });
  expect((await change({ watched: true })).status).toBe(200);
  expect(requests[0].body).toEqual({ position_seconds: 0, watched_at: expect.any(String), last_played_at: expect.any(String) });
  expect(requests[1].body).toEqual({ status: 'watching' });

  requests = [];
  await change({ season: 1, episode: 4, watched: false });
  expect(requests[0].body).toEqual({ season: 1, episode: 4, position_seconds: 0, watched_at: null, last_played_at: expect.any(String) });
  expect(requests.map((r) => r.method)).toEqual(['PATCH', 'GET']);

  reply = () => Response.json({ code: '23505', message: 'x' }, { status: 409 });
  expect(await change({ episode: 4 })).toEqual({ status: 409, body: { error: 'episode_exists' } });
});

it('checks the change of an episode', () => {
  expect(parseUpdateVideo({ season: 0, episode: 9999, watched: false })).toEqual({ season: 0, episode: 9999, watched: false });
  for (const body of [null, {}, { season: null }, { season: 1000 }, { episode: 1.5 }, { watched: 'yes' }]) {
    expect(parseUpdateVideo(body)).toHaveProperty('error');
  }
});

it('joins two entries', async () => {
  const from = MOVIE_ID.replace('3', '4');
  reply = (path) => (path.includes('/rpc/') ? new Response(null, { status: 204 }) : Response.json(row));
  expect(await api('POST', `/${from}/merge`, { into: MOVIE_ID })).toEqual({ status: 200, body: movie });
  expect(requests[0]).toMatchObject({ path: '/rest/v1/rpc/merge_movies', body: { p_from: from, p_into: MOVIE_ID } });
  expect(requests[1].query).toContain(`id=eq.${MOVIE_ID}`);

  reply = () => Response.json({ code: 'P0001', message: 'not_found' }, { status: 400 });
  expect((await api('POST', `/${from}/merge`, { into: MOVIE_ID })).status).toBe(404);
  requests = [];
  for (const into of [undefined, 'x', from]) expect((await api('POST', `/${from}/merge`, { into })).status).toBe(400);
  expect(requests).toEqual([]);
});
