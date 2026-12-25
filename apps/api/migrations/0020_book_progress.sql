-- 0020: reading progress on the bookshelf. 100 = finished.

alter table public.books add column if not exists progress smallint not null default 0
  check (progress between 0 and 100);

-- Where to open the book next time: {"index": section or page, "anchor": 0..1}.
alter table public.books add column if not exists reading_position jsonb;

-- updated_at is part of the cover's address, so turning pages must not touch
-- it: the browser would load the cover again after every reading.
drop trigger if exists books_set_updated_at on public.books;
create trigger books_set_updated_at
  before update of title, cover on public.books
  for each row execute function set_updated_at();
