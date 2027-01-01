-- 0022: drop the links that 0021 moved to movie_videos. Nothing reads them since
-- the Worker that came with 0021. Safe to run again; after it, do not run 0021 again.

-- One statement, so a refusal changes nothing even where psql goes on after an error.
do $$
begin
  if exists (select 1 from movies m where not exists (select 1 from movie_videos v where v.movie_id = m.id)) then
    raise exception 'Some films have no row in movie_videos: run 0021 first.';
  end if;

  drop trigger if exists movies_copy_links on public.movies;
  drop function if exists public.copy_movie_links();
  alter table public.movies
    drop column if exists page_url,
    drop column if exists embed_url,
    drop column if exists season,
    drop column if exists episode;
end $$;
