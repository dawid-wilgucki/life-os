import { Hono } from 'hono';
import type { MatchMovieInput, Movie, MovieStatus, MovieVideo, SaveMovieInput, SaveProgressInput, UpdateMovieInput } from '@life-os/shared-types';
import type { AppContext } from '../types';
import { requireAuth } from '../middleware/auth';
import { createSupabase } from '../lib/supabase';
import { TmdbError, fetchDetails, searchTmdb } from '../lib/tmdb';

export const moviesRouter = new Hono<AppContext>();
moviesRouter.use('*', requireAuth);
moviesRouter.onError((err, c) => {
  if (err instanceof TmdbError) {
    console.warn(`movies: ${c.req.method} ${c.req.path} failed: ${err.code}`);
    return c.json({ error: err.code }, err.status);
  }
  console.error('movies error', err);
  return c.json({ error: 'internal_error' }, 500);
});

const STATUSES: MovieStatus[] = ['to_watch', 'watching', 'watched'];
const MAX_TITLE = 300;
const MAX_URL = 2000;
// PostgreSQL error codes.
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

const COLUMNS = '*, movie_videos(*)';
const EPISODE_LIMITS = [['season', 999], ['episode', 9999]] as const;
// A video counts as started and as watched from these shares of its length.
const STARTED = 0.05;
const FINISHED = 0.9;
const MAX_SECONDS = 24 * 3600;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toVideo(row: any): MovieVideo {
  return {
    id: row.id,
    season: row.season ?? undefined,
    episode: row.episode ?? undefined,
    pageUrl: row.page_url ?? undefined,
    embedUrl: row.embed_url ?? undefined,
    position: row.position_seconds,
    duration: row.duration_seconds ?? undefined,
    lastPlayedAt: row.last_played_at ?? undefined,
    watchedAt: row.watched_at ?? undefined,
  };
}

/** The current video first: the last one played, or else the last one added. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sortVideos(rows: any[]): any[] {
  const time = (value: string | null) => (value ? Date.parse(value) : 0);
  return [...rows].sort(
    (a, b) => time(b.last_played_at) - time(a.last_played_at) || time(b.created_at) - time(a.created_at),
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMovie(row: any): Movie {
  const videos = sortVideos(row.movie_videos ?? []).map(toVideo);
  const current = videos[0];
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    pageUrl: current?.pageUrl,
    embedUrl: current?.embedUrl,
    posterUrl: row.poster_url ?? undefined,
    season: current?.season,
    episode: current?.episode,
    tmdbType: row.tmdb_type ?? undefined,
    tmdbId: row.tmdb_id ?? undefined,
    details: row.details ?? undefined,
    videos,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** undefined = not given, null = invalid. Only https: these end up in src/href. */
function parseUrl(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > MAX_URL) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function parseTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().slice(0, MAX_TITLE) || null;
}

function isInRange(value: unknown, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;
}

/** Validate a save request; returns the parsed input or an error code. */
export function parseSaveMovie(body: unknown): SaveMovieInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const title = parseTitle(body.title);
  if (!title) return { error: 'title_required' };
  const pageUrl = parseUrl(body.pageUrl);
  const embedUrl = parseUrl(body.embedUrl);
  const posterUrl = parseUrl(body.posterUrl);
  if (pageUrl === null || embedUrl === null || posterUrl === null) return { error: 'invalid_url' };
  if (!pageUrl && !embedUrl) return { error: 'link_required' };
  const out: SaveMovieInput = { title, pageUrl, embedUrl, posterUrl };
  for (const [key, max] of EPISODE_LIMITS) {
    const value = body[key];
    if (value === undefined || value === null) continue;
    if (!isInRange(value, max)) return { error: `invalid_${key}` };
    out[key] = value;
  }
  if (body.movieId !== undefined) {
    if (typeof body.movieId !== 'string' || !UUID.test(body.movieId)) return { error: 'invalid_movie' };
    out.movieId = body.movieId;
  }
  return out;
}

/** Validate a partial update; null clears season/episode. */
export function parseUpdateMovie(body: unknown): UpdateMovieInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const out: UpdateMovieInput = {};
  if (body.title !== undefined) {
    const title = parseTitle(body.title);
    if (!title) return { error: 'title_required' };
    out.title = title;
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status as MovieStatus)) return { error: 'invalid_status' };
    out.status = body.status as MovieStatus;
  }
  for (const [key, max] of EPISODE_LIMITS) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && !isInRange(value, max)) return { error: `invalid_${key}` };
    out[key] = value;
  }
  return Object.keys(out).length ? out : { error: 'nothing_to_update' };
}

export function parseMatch(body: unknown): MatchMovieInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const { tmdbType, tmdbId } = body;
  if (tmdbType !== 'movie' && tmdbType !== 'tv') return { error: 'invalid_type' };
  if (!isInRange(tmdbId, 2 ** 31 - 1) || tmdbId === 0) return { error: 'invalid_id' };
  return { tmdbType, tmdbId };
}

/** Seconds from the player have fractions; the database keeps whole ones. */
export function parseProgress(body: unknown): SaveProgressInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const [position, duration] = [body.position, body.duration].map((v) => (typeof v === 'number' ? Math.floor(v) : v));
  if (!isInRange(position, MAX_SECONDS)) return { error: 'invalid_position' };
  const { at } = body;
  if (at !== undefined && (typeof at !== 'number' || !(at > 0))) return { error: 'invalid_at' };
  const out: SaveProgressInput = { position, ...(at !== undefined && { at }) };
  if (duration === undefined) return out;
  if (!isInRange(duration, MAX_SECONDS) || duration < Math.max(position, 1)) return { error: 'invalid_duration' };
  return { ...out, duration };
}

// GET /api/movies — most recently touched first.
moviesRouter.get('/', async (c) => {
  const { data, error } = await createSupabase(c.env)
    .from('movies')
    .select(COLUMNS)
    .order('updated_at', { ascending: false });
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json((data ?? []).map(toMovie));
});

// POST /api/movies — add a film or an episode, or refresh the links when the
// page is already saved. A refresh keeps the status, the episode and the resume point.
moviesRouter.post('/', async (c) => {
  const input = parseSaveMovie(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const db = createSupabase(c.env);
  const saved = await db.rpc('save_movie_video', {
    p_title: input.title,
    p_page_url: input.pageUrl ?? null,
    p_embed_url: input.embedUrl ?? null,
    p_poster_url: input.posterUrl ?? null,
    p_season: input.season ?? null,
    p_episode: input.episode ?? null,
    p_movie_id: input.movieId ?? null,
  });
  if (saved.error?.code === FOREIGN_KEY_VIOLATION) return c.json({ error: 'not_found' }, 404);
  if (saved.error?.code === UNIQUE_VIOLATION) return c.json({ error: 'already_saved' }, 409);
  if (saved.error) return c.json({ error: 'db_error', detail: saved.error.message }, 500);

  const { data, error } = await db.from('movies').select(COLUMNS).eq('id', saved.data).single();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json(toMovie(data), 201);
});

// GET /api/movies/lookup?q=&year= — titles in TMDB to choose from.
moviesRouter.get('/lookup', async (c) => {
  const query = parseTitle(c.req.query('q'));
  if (!query) return c.json({ error: 'title_required' }, 400);
  return c.json(await searchTmdb(c.env, query, Number(c.req.query('year')) || undefined));
});

// PUT /api/movies/:id/match — the film is this title in TMDB: take its name and details.
moviesRouter.put('/:id/match', async (c) => {
  const input = parseMatch(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const { title, details } = await fetchDetails(c.env, input.tmdbType, input.tmdbId);
  const db = createSupabase(c.env);
  const { data, error } = await db
    .from('movies')
    .update({
      ...(title && { title: title.slice(0, MAX_TITLE) }),
      tmdb_type: input.tmdbType,
      tmdb_id: input.tmdbId,
      details,
      details_fetched_at: new Date().toISOString(),
    })
    .eq('id', c.req.param('id'))
    .select(COLUMNS)
    .maybeSingle();
  if (error?.code === UNIQUE_VIOLATION) return c.json({ error: 'already_saved' }, 409);
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  return c.json(toMovie(data));
});

// DELETE /api/movies/:id/match — it was the wrong title. The name stays.
moviesRouter.delete('/:id/match', async (c) => {
  const { data, error } = await createSupabase(c.env)
    .from('movies')
    .update({ tmdb_type: null, tmdb_id: null, details: null, details_fetched_at: null })
    .eq('id', c.req.param('id'))
    .select(COLUMNS)
    .maybeSingle();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  return c.json(toMovie(data));
});

// PATCH /api/movies/videos/:videoId/progress — where the user stopped.
moviesRouter.patch('/videos/:videoId/progress', async (c) => {
  const videoId = c.req.param('videoId');
  if (!UUID.test(videoId)) return c.json({ error: 'not_found' }, 404);
  const input = parseProgress(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const { position, duration } = input;
  const share = duration ? position / duration : undefined;
  // The opening, or a 0 s reading after an ad: keep what is saved.
  if (share !== undefined && share < STARTED) return c.body(null, 204);
  const finished = share !== undefined && share >= FINISHED;
  // A clock that is ahead must not block the saves from other devices.
  const now = new Date(Math.min(input.at ?? Infinity, Date.now())).toISOString();

  const db = createSupabase(c.env);
  const save = () =>
    db
      .from('movie_videos')
      .update({
        position_seconds: finished ? 0 : position,
        ...(duration && { duration_seconds: duration }),
        last_played_at: now,
        ...(finished && { watched_at: now }),
      })
      .eq('id', videoId);
  const columns = 'movie_id, season, episode, movies(tmdb_type, status)';
  // Played for the first time, or later than what is saved. Two requests, because
  // PostgREST applies or() to the updated row as well.
  let saved = await save().is('last_played_at', null).select(columns).maybeSingle();
  if (!saved.error && !saved.data) saved = await save().lt('last_played_at', now).select(columns).maybeSingle();
  if (saved.error) return c.json({ error: 'db_error', detail: saved.error.message }, 500);
  if (!saved.data) {
    const { data, error } = await db.from('movie_videos').select('id').eq('id', videoId).maybeSingle();
    if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
    // It is there, so something newer was saved.
    return data ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  }

  const { movie_id: movieId, season, episode } = saved.data;
  const film = saved.data.movies as unknown as { tmdb_type: string | null; status: MovieStatus };
  const isEpisode = film.tmdb_type === 'tv' || season !== null || episode !== null;
  // The end of one episode is not the end of the series.
  const status: MovieStatus = finished && !isEpisode ? 'watched' : 'watching';
  // "Watched" stays when the film is played again.
  if (film.status !== status && film.status !== 'watched') {
    const { error } = await db.from('movies').update({ status }).eq('id', movieId).eq('status', film.status);
    if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  }

  const { data, error } = await db.from('movies').select(COLUMNS).eq('id', movieId).single();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json(toMovie(data));
});

// PATCH /api/movies/:id — season and episode belong to the current video.
moviesRouter.patch('/:id', async (c) => {
  const input = parseUpdateMovie(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const db = createSupabase(c.env);
  const id = c.req.param('id');
  const updated = await db.rpc('update_movie', { p_id: id, p_changes: input });
  if (updated.error?.code === UNIQUE_VIOLATION) return c.json({ error: 'episode_exists' }, 409);
  if (updated.error) return c.json({ error: 'db_error', detail: updated.error.message }, 500);
  if (!updated.data) return c.json({ error: 'not_found' }, 404);
  if (input.status === 'watched') {
    // The time stops a save that is still on its way.
    const reset = await db
      .from('movie_videos')
      .update({ position_seconds: 0, last_played_at: new Date().toISOString() })
      .eq('movie_id', id)
      .gt('position_seconds', 0);
    if (reset.error) return c.json({ error: 'db_error', detail: reset.error.message }, 500);
  }

  const { data, error } = await db.from('movies').select(COLUMNS).eq('id', id).single();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json(toMovie(data));
});

// DELETE /api/movies/:id
moviesRouter.delete('/:id', async (c) => {
  const { error } = await createSupabase(c.env).from('movies').delete().eq('id', c.req.param('id'));
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.body(null, 204);
});
