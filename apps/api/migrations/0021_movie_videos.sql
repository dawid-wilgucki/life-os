-- 0021: film details from TMDB, and one row per film or episode with its player
-- and resume point. Safe to run again: run it once before the deploy and once
-- after, to pick up films that the old Worker saved in between.

alter table public.movies
  add column if not exists tmdb_type text check (tmdb_type in ('movie', 'tv')),
  add column if not exists tmdb_id integer,
  add column if not exists details jsonb,
  add column if not exists details_fetched_at timestamptz;

create unique index if not exists movies_tmdb_key on public.movies (tmdb_type, tmdb_id);

-- Refreshing the details must not move the film to the top of the list.
drop trigger if exists movies_set_updated_at on public.movies;
create trigger movies_set_updated_at
  before update of title, status on public.movies
  for each row execute function set_updated_at();

create table if not exists public.movie_videos (
  id               uuid        primary key default gen_random_uuid(),
  movie_id         uuid        not null references public.movies (id) on delete cascade,
  -- Both null for a film.
  season           integer     check (season between 0 and 999),
  episode          integer     check (episode between 0 and 9999),
  page_url         text        unique,
  embed_url        text,
  position_seconds integer     not null default 0 check (position_seconds >= 0),
  duration_seconds integer     check (duration_seconds > 0),
  last_played_at   timestamptz,
  watched_at       timestamptz,
  created_at       timestamptz not null default now()
);
-- One row per episode: a new link replaces the old one and keeps the resume point.
create unique index if not exists movie_videos_episode_key
  on public.movie_videos (movie_id, coalesce(season, -1), coalesce(episode, -1));
create index if not exists movie_videos_last_played_idx on public.movie_videos (last_played_at desc);
alter table public.movie_videos enable row level security;

-- The links move here. The old columns stay for now, so the Worker can be rolled back.
insert into public.movie_videos (movie_id, season, episode, page_url, embed_url, watched_at, created_at)
select m.id, m.season, m.episode, m.page_url, m.embed_url,
       case when m.status = 'watched' then m.updated_at end, m.created_at
from public.movies m
where not exists (select 1 from public.movie_videos v where v.movie_id = m.id);

-- Save a link in one transaction. p_movie_id: add it to a film that is already there.
create or replace function public.save_movie_video(
  p_title text, p_page_url text, p_embed_url text, p_poster_url text,
  p_season integer, p_episode integer, p_movie_id uuid
) returns uuid language plpgsql set search_path = public as $$
declare
  v_movie uuid := p_movie_id;
begin
  -- The same page again: refresh its links, keep the resume point and the episode.
  update movie_videos set embed_url = coalesce(p_embed_url, embed_url),
                          season = coalesce(season, p_season),
                          episode = coalesce(episode, p_episode)
    where page_url = p_page_url and (p_movie_id is null or movie_id = p_movie_id)
    returning movie_id into v_movie;
  if found then
    update movies set title = case when tmdb_id is null then p_title else title end,
                      poster_url = coalesce(p_poster_url, poster_url)
      where id = v_movie;
    return v_movie;
  end if;

  v_movie := p_movie_id;
  if v_movie is null then
    insert into movies (title, poster_url) values (p_title, p_poster_url) returning id into v_movie;
  end if;
  insert into movie_videos (movie_id, season, episode, page_url, embed_url)
    values (v_movie, p_season, p_episode, p_page_url, p_embed_url)
  on conflict (movie_id, coalesce(season, -1), coalesce(episode, -1)) do update
    set page_url = excluded.page_url, embed_url = excluded.embed_url;
  return v_movie;
end $$;

-- Join a film saved twice (or an episode saved on its own) into one entry.
create or replace function public.merge_movies(p_from uuid, p_into uuid)
returns void language plpgsql set search_path = public as $$
declare
  v movie_videos;
begin
  if p_from = p_into then raise exception 'same_movie'; end if;
  perform 1 from movies where id = p_into for update;
  if not found then raise exception 'not_found'; end if;
  for v in select * from movie_videos where movie_id = p_from loop
    delete from movie_videos where id = v.id;
    insert into movie_videos values (v.id, p_into, v.season, v.episode, v.page_url, v.embed_url,
      v.position_seconds, v.duration_seconds, v.last_played_at, v.watched_at, v.created_at)
    on conflict (movie_id, coalesce(season, -1), coalesce(episode, -1)) do update set
      page_url = excluded.page_url, embed_url = excluded.embed_url,
      position_seconds = greatest(movie_videos.position_seconds, excluded.position_seconds),
      duration_seconds = coalesce(movie_videos.duration_seconds, excluded.duration_seconds),
      last_played_at = greatest(movie_videos.last_played_at, excluded.last_played_at),
      watched_at = coalesce(movie_videos.watched_at, excluded.watched_at);
  end loop;
  delete from movies where id = p_from;
end $$;
