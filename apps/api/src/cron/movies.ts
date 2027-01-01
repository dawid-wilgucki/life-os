import type { Env } from '../types';
import { createSupabase } from '../lib/supabase';
import { TmdbError, fetchDetails } from '../lib/tmdb';

const DAY_MS = 86_400_000;
/** TMDB data may be kept for 6 months at most: refresh earlier, drop it when that keeps failing. */
const REFRESH_AFTER_DAYS = 150;
const DROP_AFTER_DAYS = 180;
/** Two requests per film, and a run of the free Worker may make 50. */
const PER_RUN = 10;

export async function refreshMovieDetails(env: Env): Promise<void> {
  const db = createSupabase(env);
  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

  if (env.TMDB_READ_TOKEN) {
    const { data, error } = await db
      .from('movies')
      .select('id, tmdb_type, tmdb_id')
      .not('tmdb_id', 'is', null)
      // Dropped ones wait for the user, so they cannot block the others.
      .not('details', 'is', null)
      .lt('details_fetched_at', daysAgo(REFRESH_AFTER_DAYS))
      .order('details_fetched_at')
      .limit(PER_RUN);
    if (error) throw new Error(error.message);
    for (const row of data) {
      try {
        const details = await fetchDetails(env, row.tmdb_type, row.tmdb_id).then(
          (found) => found.details,
          (err) => {
            if (err instanceof TmdbError && err.code === 'tmdb_not_found') return null;
            throw err;
          },
        );
        const saved = await db
          .from('movies')
          .update({ details, details_fetched_at: new Date().toISOString() })
          .eq('id', row.id)
          // The match may have changed in the meantime.
          .eq('tmdb_type', row.tmdb_type)
          .eq('tmdb_id', row.tmdb_id);
        if (saved.error) throw new Error(saved.error.message);
      } catch (err) {
        console.warn(`movies: refresh of ${row.tmdb_type}/${row.tmdb_id} failed`, err);
      }
    }
  }

  const { error } = await db
    .from('movies')
    .update({ details: null })
    .not('details', 'is', null)
    .lt('details_fetched_at', daysAgo(DROP_AFTER_DAYS));
  if (error) throw new Error(error.message);
}
