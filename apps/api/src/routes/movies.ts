import { Hono } from 'hono';
import type { Movie, MovieStatus, SaveMovieInput, UpdateMovieInput } from '@life-os/shared-types';
import type { AppContext } from '../types';
import { requireAuth } from '../middleware/auth';
import { createSupabase } from '../lib/supabase';

export const moviesRouter = new Hono<AppContext>();
moviesRouter.use('*', requireAuth);

const STATUSES: MovieStatus[] = ['to_watch', 'watching', 'watched'];
const MAX_TITLE = 300;
const MAX_URL = 2000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMovie(row: any): Movie {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    pageUrl: row.page_url ?? undefined,
    embedUrl: row.embed_url ?? undefined,
    posterUrl: row.poster_url ?? undefined,
    season: row.season ?? undefined,
    episode: row.episode ?? undefined,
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
  return { title, pageUrl, embedUrl, posterUrl };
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
  for (const [key, max] of [['season', 999], ['episode', 9999]] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && (!Number.isInteger(value) || (value as number) < 0 || (value as number) > max)) {
      return { error: `invalid_${key}` };
    }
    out[key] = value as number | null;
  }
  return Object.keys(out).length ? out : { error: 'nothing_to_update' };
}

// GET /api/movies — most recently touched first.
moviesRouter.get('/', async (c) => {
  const { data, error } = await createSupabase(c.env)
    .from('movies')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json((data ?? []).map(toMovie));
});

// POST /api/movies — add, or refresh the links when the page is already saved.
// Status and episode are left out on purpose, so a refresh keeps them.
moviesRouter.post('/', async (c) => {
  const input = parseSaveMovie(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const row: Record<string, string> = { title: input.title };
  if (input.pageUrl) row.page_url = input.pageUrl;
  if (input.embedUrl) row.embed_url = input.embedUrl;
  if (input.posterUrl) row.poster_url = input.posterUrl;

  const { data, error } = await createSupabase(c.env)
    .from('movies')
    .upsert(row, { onConflict: 'page_url' })
    .select()
    .single();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json(toMovie(data), 201);
});

// PATCH /api/movies/:id
moviesRouter.patch('/:id', async (c) => {
  const input = parseUpdateMovie(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const { data, error } = await createSupabase(c.env)
    .from('movies')
    .update(input)
    .eq('id', c.req.param('id'))
    .select()
    .maybeSingle();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  return c.json(toMovie(data));
});

// DELETE /api/movies/:id
moviesRouter.delete('/:id', async (c) => {
  const { error } = await createSupabase(c.env).from('movies').delete().eq('id', c.req.param('id'));
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.body(null, 204);
});
