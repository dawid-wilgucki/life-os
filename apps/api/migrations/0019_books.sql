-- 0019: books — the bookshelf. The files live on Google Drive; here are only
-- the details and a small JPEG cover (base64).

create table if not exists public.books (
  id            uuid        primary key default gen_random_uuid(),
  title         text        not null,
  format        text        not null check (format in ('pdf', 'epub', 'mobi')),
  size_bytes    bigint      not null check (size_bytes > 0),
  drive_file_id text        not null unique,
  cover         text        check (length(cover) <= 200000),
  -- Lets the list tell which books have a cover without loading the covers.
  has_cover     boolean     generated always as (cover is not null) stored,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Every book belongs to the account whose Drive holds the file. Added apart
-- from the table, so running this file again upgrades an earlier version of it.
alter table public.books add column if not exists account_id uuid not null
  references public.google_accounts (id);

-- RLS on, no policies: only the service-role key (the Worker) can touch it.
alter table public.books enable row level security;

drop trigger if exists books_set_updated_at on public.books;
create trigger books_set_updated_at
  before update on public.books
  for each row execute function set_updated_at();

-- A separate Google grant (drive.file only) for the bookshelf. The main
-- refresh_token has the full drive scope, which books do not need.
alter table public.google_accounts add column if not exists books_refresh_token text;
