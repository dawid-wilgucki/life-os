# Supabase migrations

Plain SQL, applied in numeric order. RLS is enabled on every table with **no
policies**, so only the Worker's service-role key can read/write them.

## Apply

**Option A — Supabase SQL editor:** paste each file in order (0001 → 0022) and run.

**Option B — Supabase CLI:**

```bash
supabase db push           # if using the CLI migration workflow
# or apply directly:
psql "$SUPABASE_DB_URL" -f 0001_google_accounts.sql
# ...through 0022
```

## Notes

- `0001` also creates the shared `set_updated_at()` trigger function and the
  `pgcrypto` extension (for `gen_random_uuid()`).
- `google_accounts.tasks_sync_cursor` is a **timestamp**, not an opaque token —
  the Google Tasks API has no syncToken, so we page by `updatedMin`.
- `0015_shelly.sql` creates the Shelly tables and seeds the pump and the garden
  lights; `0016_shelly_functions.sql` adds the SQL aggregations the Worker calls
  via `supabase.rpc` (`shelly_energy_between`, `shelly_energy_series`,
  `shelly_activity_series`). Both are idempotent (safe to re-run).
- `0017_investment_chart_preferences.sql` stores the chart selection, tickers,
  range and display settings for the single Life.OS owner.
- `0018_movies.sql` creates the watchlist (titles and links only). Idempotent.
- `0019_books.sql` creates the bookshelf (details and small covers; the files are
  on Google Drive) and adds `google_accounts.books_refresh_token`. Idempotent.
- `0020_book_progress.sql` adds the reading progress to the books. Idempotent.
- `0021_movie_videos.sql` gives every film and episode its own row (player, resume
  point), prepares the films for TMDB details and adds the functions
  `save_movie_video`, `update_movie` and `merge_movies`. Run it **before**
  deploying the Worker that needs it. Idempotent until 0022.
- `0022_drop_movie_links.sql` drops the old link columns that 0021 copied. It stops
  by itself when a film has not been copied. Idempotent. After it the Worker from
  before 0021 no longer works, so roll back only to later versions.
