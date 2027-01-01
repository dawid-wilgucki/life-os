-- 0022: drop the links that 0021 moved to movie_videos. Nothing reads them since
-- the Worker that came with 0021. Safe to run again; after it, do not run 0021 again.

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'movies' and column_name = 'page_url')
     and exists (select 1 from movies m
                 where (to_jsonb(m)->>'page_url' is not null or to_jsonb(m)->>'embed_url' is not null)
                   and not exists (select 1 from movie_videos v where v.movie_id = m.id)) then
    raise exception 'Some films have no row in movie_videos: run 0021 first.';
  end if;
end $$;

drop trigger if exists movies_copy_links on public.movies;
drop function if exists public.copy_movie_links();
alter table public.movies
  drop column if exists page_url,
  drop column if exists embed_url,
  drop column if exists season,
  drop column if exists episode;
