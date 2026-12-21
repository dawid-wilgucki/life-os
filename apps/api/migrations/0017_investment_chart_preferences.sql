-- 0017: saved investment chart presets for the single Life.OS owner.
create table if not exists public.investment_chart_preferences (
  id text primary key check (id = 'default'),
  preferences jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.investment_chart_preferences enable row level security;
