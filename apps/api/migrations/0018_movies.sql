-- 0018: personal watchlist. Only titles and links are stored, never the videos.
create table if not exists public.movies (
  id         uuid        primary key default gen_random_uuid(),
  title      text        not null,
  status     text        not null default 'to_watch'
    check (status in ('to_watch', 'watching', 'watched')),
  -- Page the film was saved from. Saving the same page again refreshes the row.
  page_url   text        unique,
  -- Address of the player shown in an iframe.
  embed_url  text,
  poster_url text,
  season     integer     check (season between 0 and 999),
  episode    integer     check (episode between 0 and 9999),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.movies enable row level security;

drop trigger if exists movies_set_updated_at on public.movies;
create trigger movies_set_updated_at
  before update on public.movies
  for each row execute function set_updated_at();
