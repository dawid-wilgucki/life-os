-- 0021: film details from TMDB, and one row per film or episode with its player
-- and resume point. Run it before deploying the Worker that needs it; whatever the
-- old Worker saves until then is copied by a trigger. Safe to run again.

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

-- The links move to movie_videos. Until the old columns are dropped, a trigger
-- copies what the old Worker still writes to them; the new Worker never does.
create or replace function public.copy_movie_links() returns trigger
language plpgsql set search_path = public as $$
begin
  update movie_videos
    set season = new.season, episode = new.episode, page_url = new.page_url, embed_url = new.embed_url
    where id = (select id from movie_videos where movie_id = new.id
                order by last_played_at desc nulls last, created_at desc limit 1);
  if not found then
    insert into movie_videos (movie_id, season, episode, page_url, embed_url, watched_at, created_at)
      values (new.id, new.season, new.episode, new.page_url, new.embed_url,
              case when new.status = 'watched' then new.updated_at end, new.created_at);
  end if;
  return null;
exception when unique_violation then
  return null; -- The new Worker already has this page or episode.
end $$;

do $$
begin
  -- Only the first time: later the old columns are out of date.
  if not exists (select 1 from pg_trigger where tgname = 'movies_copy_links') then
    insert into movie_videos (movie_id, created_at)
      select m.id, m.created_at from movies m
      where not exists (select 1 from movie_videos v where v.movie_id = m.id);
    update movie_videos v
      set season = m.season, episode = m.episode, page_url = m.page_url, embed_url = m.embed_url,
          watched_at = case when m.status = 'watched' then coalesce(v.watched_at, m.updated_at) end
      from movies m where m.id = v.movie_id;
    create trigger movies_copy_links
      after insert or update of page_url, embed_url, season, episode on movies
      for each row when (new.page_url is not null or new.embed_url is not null)
      execute function copy_movie_links();
  end if;
end $$;

-- "Watched" set by hand covers every episode, and so does taking it back.
create or replace function public.copy_movie_watched() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'watched' then
    update movie_videos set watched_at = now() where movie_id = new.id and watched_at is null;
  elsif old.status = 'watched' then
    update movie_videos set watched_at = null where movie_id = new.id;
  end if;
  return null;
end $$;

drop trigger if exists movies_copy_watched on public.movies;
create trigger movies_copy_watched
  after update of status on public.movies
  for each row when (old.status is distinct from new.status)
  execute function copy_movie_watched();

-- Save a link in one transaction. p_movie_id: add it to a film that is already there.
create or replace function public.save_movie_video(
  p_title text, p_page_url text, p_embed_url text, p_poster_url text,
  p_season integer, p_episode integer, p_movie_id uuid
) returns uuid language plpgsql set search_path = public as $$
declare
  v_movie uuid;
begin
  -- One save or merge at a time, so two requests cannot add the same film twice.
  perform pg_advisory_xact_lock(hashtext('movie_videos'));

  -- The same page (or player, when there is no page) again: refresh the links,
  -- keep the resume point and the episode.
  update movie_videos
    set embed_url = coalesce(p_embed_url, embed_url),
        season = coalesce(season, p_season), episode = coalesce(episode, p_episode)
    where id = (select id from movie_videos
                where (page_url = p_page_url or (p_page_url is null and embed_url = p_embed_url))
                  and (p_movie_id is null or movie_id = p_movie_id)
                order by created_at limit 1)
    returning movie_id into v_movie;
  if found then
    update movies set title = case when tmdb_id is null and p_movie_id is null then p_title else title end,
                      poster_url = coalesce(p_poster_url, poster_url)
      where id = v_movie;
    return v_movie;
  end if;

  if p_movie_id is null then
    insert into movies (title, poster_url) values (p_title, p_poster_url) returning id into v_movie;
  else
    v_movie := p_movie_id;
    update movies set updated_at = now() where id = v_movie;
  end if;
  insert into movie_videos (movie_id, season, episode, page_url, embed_url)
    values (v_movie, p_season, p_episode, p_page_url, p_embed_url)
  on conflict (movie_id, coalesce(season, -1), coalesce(episode, -1)) do update
    set page_url = coalesce(excluded.page_url, movie_videos.page_url),
        embed_url = coalesce(excluded.embed_url, movie_videos.embed_url);
  return v_movie;
end $$;

-- Change a film in one transaction. p_changes holds only the fields to change;
-- season and episode belong to the current video. False: there is no such film.
create or replace function public.update_movie(p_id uuid, p_changes jsonb)
returns boolean language plpgsql set search_path = public as $$
begin
  update movies set title = coalesce(p_changes->>'title', title), status = coalesce(p_changes->>'status', status)
    where id = p_id;
  if not found then return false; end if;
  if p_changes ?| array['season', 'episode'] then
    update movie_videos
      set season = case when p_changes ? 'season' then (p_changes->>'season')::integer else season end,
          episode = case when p_changes ? 'episode' then (p_changes->>'episode')::integer else episode end
      where id = (select id from movie_videos where movie_id = p_id
                  order by last_played_at desc nulls last, created_at desc limit 1);
  end if;
  return true;
end $$;

-- Join a film saved twice (or an episode saved on its own) into one entry.
create or replace function public.merge_movies(p_from uuid, p_into uuid)
returns void language plpgsql set search_path = public as $$
declare
  source movies;
  v movie_videos;
begin
  if p_from = p_into then raise exception 'same_movie'; end if;
  perform pg_advisory_xact_lock(hashtext('movie_videos'));
  perform 1 from movies where id in (p_from, p_into) order by id for update;
  select * into source from movies where id = p_from;
  if not found or not exists (select 1 from movies where id = p_into) then raise exception 'not_found'; end if;

  for v in delete from movie_videos where movie_id = p_from returning * loop
    insert into movie_videos values (v.id, p_into, v.season, v.episode, v.page_url, v.embed_url,
      v.position_seconds, v.duration_seconds, v.last_played_at, v.watched_at, v.created_at)
    on conflict (movie_id, coalesce(season, -1), coalesce(episode, -1)) do update set
      page_url = coalesce(excluded.page_url, movie_videos.page_url),
      embed_url = coalesce(excluded.embed_url, movie_videos.embed_url),
      position_seconds = greatest(movie_videos.position_seconds, excluded.position_seconds),
      duration_seconds = coalesce(movie_videos.duration_seconds, excluded.duration_seconds),
      last_played_at = greatest(movie_videos.last_played_at, excluded.last_played_at),
      watched_at = coalesce(movie_videos.watched_at, excluded.watched_at);
  end loop;
  delete from movies where id = p_from;

  -- The kept entry wins; the other one only fills in what is missing.
  update movies set
      poster_url = coalesce(poster_url, source.poster_url),
      status = case
        when status = 'watched'
          or not exists (select 1 from movie_videos where movie_id = p_into and watched_at is null) then 'watched'
        when source.status <> 'to_watch' then 'watching'
        else status end
    where id = p_into;
  update movies set tmdb_type = source.tmdb_type, tmdb_id = source.tmdb_id,
                    details = source.details, details_fetched_at = source.details_fetched_at
    where id = p_into and tmdb_id is null;
end $$;
