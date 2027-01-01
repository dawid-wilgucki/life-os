import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refreshMovieDetails } from '../src/cron/movies';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { toDetails } from '../src/lib/tmdb';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

// Shortened answers from the TMDB documentation.
const film = {
  id: 550, title: 'Podziemny krąg', original_title: 'Fight Club', overview: '', release_date: '1999-10-15', runtime: 139,
  vote_average: 8.433, vote_count: 26280, poster_path: '/p.jpg', backdrop_path: null, genres: [{ id: 18, name: 'Dramat' }],
  credits: {
    cast: [{ name: 'Edward Norton', character: 'The Narrator', profile_path: '/n.jpg' }, { name: 'Brad Pitt', character: '', profile_path: null }],
    crew: [{ name: 'Arnon Milchan', job: 'Producer' }, { name: 'David Fincher', job: 'Director' }],
  },
  translations: { translations: [{ iso_639_1: 'ar', data: { overview: 'x' } }, { iso_639_1: 'en', data: { overview: 'A ticking-time-bomb insomniac.' } }] },
};
const series = {
  id: 1399, name: 'Gra o tron', original_name: 'Game of Thrones', overview: 'Opis', first_air_date: '2011-04-17', episode_run_time: [],
  vote_average: 0, vote_count: 0, poster_path: null, genres: [], created_by: [{ name: 'David Benioff' }],
  seasons: [{ season_number: 0, name: 'Odcinki specjalne', episode_count: 272 }, { season_number: 1, name: 'Sezon 1', episode_count: 10 }],
};
const row = { id: 'm1', title: 'Podziemny krąg', status: 'to_watch', created_at: 'x', updated_at: 'x', movie_videos: [], tmdb_type: 'movie', tmdb_id: 550, details: { genres: [] } };

let requests: Array<{ method: string; url: URL; auth: string | null; body: any }>;
let reply: (url: URL, method: string) => Response;
let env: Env;

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  env = { TOKENS: fakeKv().kv, JWT_SECRET: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k', FRONTEND_ORIGIN: 'https://app.test', TMDB_READ_TOKEN: ' token\n' } as unknown as Env;
  requests = [];
  vi.stubGlobal('WebSocket', class {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? 'GET';
    requests.push({ method, url, auth: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(init.body as string) : undefined });
    return reply(url, method);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const isTmdb = (url: URL) => url.host === 'api.themoviedb.org';

async function api(method: string, path: string, body?: unknown, auth = true) {
  const jwt = await signSession({ sub: 'user', email: 'test@example.com' }, 'secret');
  const request = new Request(`https://api.test/api/movies${path}`, {
    method, headers: auth ? { Authorization: `Bearer ${jwt}` } : {}, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch!(request as never, env, { waitUntil() {}, passThroughOnException() {} } as never);
  return { status: res.status, body: (await res.json()) as any };
}

it('finds films and series, the wanted year first, and leaves people out', async () => {
  reply = () => Response.json({ results: [
    { media_type: 'person', id: 1, name: 'Kto' },
    { media_type: 'movie', id: 841, title: 'Diuna', original_title: 'Dune', release_date: '1984-12-14', poster_path: null },
    { media_type: 'tv', id: 7, name: 'Diuna: serial', first_air_date: '' },
    { media_type: 'movie', id: 438631, title: 'Diuna', original_title: 'Dune', release_date: '2021-09-15', poster_path: '/d.jpg' },
  ] });
  const res = await api('GET', '/lookup?q=Diuna&year=2021');
  expect(res.body.map((h: any) => [h.tmdbType, h.tmdbId, h.year])).toEqual([['movie', 438631, 2021], ['movie', 841, 1984], ['tv', 7, undefined]]);
  expect(requests[0].auth).toBe('Bearer token');
  expect(Object.fromEntries(requests[0].url.searchParams)).toEqual({ language: 'pl-PL', query: 'Diuna', include_adult: 'false' });
});

it('finds a film by its IMDb link', async () => {
  reply = () => Response.json({ movie_results: [film], tv_results: [], person_results: [] });
  const res = await api('GET', `/lookup?q=${encodeURIComponent('https://www.imdb.com/title/tt0137523/?ref=x')}`);
  expect(res.body).toMatchObject([{ tmdbType: 'movie', tmdbId: 550, year: 1999 }]);
  expect(requests[0].url.pathname).toBe('/3/find/tt0137523');
});

it('takes the details of a film, with the English description when there is no Polish one', () => {
  expect(toDetails(film, 'movie')).toEqual({
    originalTitle: 'Fight Club', year: 1999, runtime: 139, overview: 'A ticking-time-bomb insomniac.', genres: ['Dramat'], rating: 8.4,
    directors: ['David Fincher'], poster: '/p.jpg', backdrop: undefined, seasons: undefined,
    cast: [{ name: 'Edward Norton', character: 'The Narrator', photo: '/n.jpg' }, { name: 'Brad Pitt', character: undefined, photo: undefined }],
  });
});

it('takes the details of a series and copes with missing data', () => {
  expect(toDetails(series, 'tv')).toMatchObject({
    overview: 'Opis', year: 2011, rating: undefined, runtime: undefined, directors: ['David Benioff'], cast: [],
    seasons: [{ number: 0, name: 'Odcinki specjalne', episodes: 272 }, { number: 1, name: 'Sezon 1', episodes: 10 }],
  });
  expect(toDetails({}, 'movie')).toMatchObject({ genres: [], directors: [], cast: [] });
});

it('matches a film and saves its name and details', async () => {
  reply = (url) => Response.json(isTmdb(url) ? film : row);
  const res = await api('PUT', '/m1/match', { tmdbType: 'movie', tmdbId: 550 });
  expect(res).toMatchObject({ status: 200, body: { tmdbType: 'movie', tmdbId: 550, details: { genres: [] } } });
  expect(requests[0].url.searchParams.get('append_to_response')).toBe('credits,translations');
  expect(requests[1]).toMatchObject({ method: 'PATCH', body: { title: 'Podziemny krąg', tmdb_type: 'movie', tmdb_id: 550, details: { year: 1999 } } });
});

it('says when the title is already on the list or the film is gone', async () => {
  reply = (url) => (isTmdb(url) ? Response.json(film) : Response.json({ code: '23505', message: 'x' }, { status: 409 }));
  expect(await api('PUT', '/m1/match', { tmdbType: 'movie', tmdbId: 550 })).toEqual({ status: 409, body: { error: 'already_saved' } });
  reply = (url) => Response.json(isTmdb(url) ? film : []);
  expect((await api('PUT', '/m1/match', { tmdbType: 'movie', tmdbId: 550 })).status).toBe(404);
});

it('changes nothing in the database when TMDB fails', async () => {
  for (const [status, code] of [[401, 'tmdb_unauthorized'], [404, 'tmdb_not_found'], [429, 'tmdb_busy'], [500, 'tmdb_unavailable']] as const) {
    reply = () => new Response('{}', { status });
    expect((await api('PUT', '/m1/match', { tmdbType: 'tv', tmdbId: 1 })).body).toEqual({ error: code });
  }
  reply = () => { throw new Error('network'); };
  expect(await api('GET', '/lookup?q=x')).toEqual({ status: 502, body: { error: 'tmdb_unavailable' } });
  expect(requests.every((r) => isTmdb(r.url))).toBe(true);
  env.TMDB_READ_TOKEN = undefined;
  expect(await api('GET', '/lookup?q=x')).toEqual({ status: 503, body: { error: 'tmdb_not_configured' } });
});

it('refuses bad input and strangers before asking TMDB', async () => {
  expect((await api('GET', '/lookup?q=%20')).body).toEqual({ error: 'title_required' });
  expect((await api('PUT', '/m1/match', { tmdbType: 'person', tmdbId: 1 })).body).toEqual({ error: 'invalid_type' });
  expect((await api('PUT', '/m1/match', { tmdbType: 'tv', tmdbId: '../1' })).body).toEqual({ error: 'invalid_id' });
  expect((await api('GET', '/lookup?q=x', undefined, false)).status).toBe(401);
  expect(requests).toEqual([]);
});

it('takes a wrong match back', async () => {
  reply = () => Response.json({ ...row, tmdb_type: null, tmdb_id: null, details: null });
  expect((await api('DELETE', '/m1/match')).body.details).toBeUndefined();
  expect(requests[0].body).toEqual({ tmdb_type: null, tmdb_id: null, details: null, details_fetched_at: null });
});

it('refreshes old details, one failure does not stop the rest, and drops what is too old', async () => {
  reply = (url, method) => {
    if (method === 'GET' && url.searchParams.get('tmdb_type') === 'eq.tv') return Response.json([{ id: 's', tmdb_type: 'tv', tmdb_id: 1399 }]);
    if (url.pathname === '/3/tv/1399') return Response.json({ name: 'Gra o tron', seasons: [{ season_number: 1, name: 'Sezon 1', episode_count: 10 }] });
    if (url.pathname === '/3/movie/1') return new Response('{}', { status: 500 });
    if (isTmdb(url)) return Response.json(film);
    return method === 'GET' ? Response.json([{ id: 'a', tmdb_type: 'movie', tmdb_id: 1 }, { id: 'b', tmdb_type: 'movie', tmdb_id: 550 }]) : new Response(null, { status: 204 });
  };
  await refreshMovieDetails(env);
  const daysAgo = (r: { url: URL }) => (Date.now() - Date.parse(r.url.searchParams.get('details_fetched_at')!.replace('lt.', ''))) / 86_400_000;
  // Fresh ones are left alone; a series gets new episodes, so it is read more often.
  expect(requests[0].url.searchParams.get('tmdb_type')).toBe('eq.tv');
  expect(daysAgo(requests[0])).toBeCloseTo(7, 1);
  const films = requests.find((r) => r.method === 'GET' && r.url.searchParams.get('tmdb_type') === 'eq.movie')!;
  expect(daysAgo(films)).toBeCloseTo(150, 1);
  expect(films.url.searchParams.getAll('details')).toEqual(['not.is.null']);
  const [series, ...changes] = requests.filter((r) => r.method === 'PATCH');
  expect(Object.fromEntries(series.url.searchParams)).toMatchObject({ id: 'eq.s', tmdb_type: 'eq.tv', tmdb_id: 'eq.1399' });
  expect(series.body).toMatchObject({ details: { seasons: [{ number: 1, episodes: 10 }] } });
  expect(changes).toHaveLength(2);
  expect(Object.fromEntries(changes[0].url.searchParams)).toMatchObject({ id: 'eq.b', tmdb_type: 'eq.movie', tmdb_id: 'eq.550' });
  expect(changes[0].body).toMatchObject({ details: { year: 1999 }, details_fetched_at: expect.any(String) });
  expect(changes[0].body).not.toHaveProperty('title'); // that would move the film up the list
  expect(changes[1].body).toEqual({ details: null });
  expect(daysAgo(changes[1])).toBeCloseTo(180, 1);
});

it('drops the details of a title that TMDB has removed', async () => {
  reply = (url, method) => {
    if (isTmdb(url)) return new Response('{}', { status: 404 });
    return method === 'GET' ? Response.json([{ id: 'a', tmdb_type: 'tv', tmdb_id: 1 }]) : new Response(null, { status: 204 });
  };
  await refreshMovieDetails(env);
  expect(requests.find((r) => r.method === 'PATCH')!.body).toMatchObject({ details: null });
});

it('lists the episodes of a season, in English where there is no Polish description', async () => {
  const episodes = [
    { episode_number: 1, name: 'Nadchodzi zima', overview: 'Opis.', runtime: 62, air_date: '2011-04-17', still_path: '/a.jpg' },
    { episode_number: 2, name: '', overview: '', runtime: null, air_date: null, still_path: null },
  ];
  reply = (url) => {
    if (!isTmdb(url)) return Response.json({ tmdb_id: 1399 });
    const english = url.searchParams.get('language') === 'en-US';
    return Response.json({ episodes: english ? episodes.map((e) => ({ ...e, overview: 'English.' })) : episodes });
  };
  expect(await api('GET', '/m1/seasons/1')).toEqual({
    status: 200,
    body: [
      { number: 1, name: 'Nadchodzi zima', overview: 'Opis.', runtime: 62, airDate: '2011-04-17', still: '/a.jpg' },
      { number: 2, name: 'Odcinek 2', overview: 'English.' },
    ],
  });
  expect(requests[1].url.pathname).toBe('/3/tv/1399/season/1');
  // The database does the filtering: a film comes back only when nobody asks for a series.
  requests = [];
  reply = (url) => Response.json(url.searchParams.get('tmdb_type') === 'eq.tv' ? [] : { tmdb_id: 550 });
  expect((await api('GET', '/m1/seasons/1')).status).toBe(404);
  expect(requests.some((r) => isTmdb(r.url))).toBe(false);
  expect((await api('GET', '/m1/seasons/x')).status).toBe(400);
});
