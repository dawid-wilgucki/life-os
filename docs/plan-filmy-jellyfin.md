# Plan: zakładka Filmy w stylu Jellyfin

Stan repozytorium i dokumentacji na 31.12.2026. Wariant A: zostają obecne linki i odtwarzacze, a Life.OS dostaje funkcje i układ znane z Jellyfin. Serwer Jellyfin nie jest potrzebny.

## 1. Co powstanie

| Funkcja | Jak | Pewność |
| --- | --- | --- |
| Plakat, tło, opis, obsada, gatunki, rok, czas, ocena | TMDB przez Worker | wysoka, polskie opisy do sprawdzenia na kluczu |
| Wyszukiwanie po tytule | TMDB `search/multi` i wybór z listy | wysoka |
| Rozpoznanie po linku | tylko gdy rozszerzenie znajdzie na stronie identyfikator IMDb (`tt...`) | średnia |
| Kontynuuj oglądanie, wznawianie | rozszerzenie i baza | sprawdzone na prototypie, nie na prawdziwym odtwarzaczu |
| Przyciski −10 s, +30 s, pauza w Life.OS | rozszerzenie | jak wyżej |
| Serial: sezony, odcinki, następny odcinek | nowa tabela i TMDB | wysoka, ale odtworzysz tylko odcinki z zapisanym linkiem |
| Dodawanie z rozszerzenia i z zakładki | obecny format `#add=` bez zmian | wysoka |

Czego nie będzie: wyboru jakości, napisów i ścieżki dźwiękowej w Life.OS (zostają w odtwarzaczu strony), pobierania, aplikacji na TV, wznawiania tam, gdzie nie ma rozszerzenia (zwykle telefon). Na telefonie Life.OS pokaże zapisany czas, a Ty przewiniesz ręcznie.

## 2. Jak to działa

```
rozszerzenie na stronie filmu --#add=--> formularz w Life.OS --> Worker --> Supabase
                                                                  |
                                                                  +--> TMDB (opis, obsada, obrazy)

Life.OS (strona) <---- postMessage ----> skrypt rozszerzenia w iframe odtwarzacza (<video>)
        |
        +--> Worker: zapis pozycji co 15 s
```

Przeglądarka nie pozwala stronie zajrzeć do iframe z innej domeny (zasada same origin). Rozszerzenie może wstawić swój skrypt także do takiej ramki. Skrypt czyta czas z `<video>` i rozmawia z Life.OS przez `postMessage`, czyli wiadomości między oknami.

Zalety: nie trzeba znać identyfikatora rozszerzenia, nie trzeba dawać mu tokenu logowania, a bez rozszerzenia zakładka działa tak jak dziś.

## 3. Decyzje

1. **Dwa poziomy danych.** `movies` to film lub serial. Nowa `movie_videos` to jeden film albo jeden odcinek: link, pozycja, data obejrzenia. Dziś każdy odcinek zapisany z innej strony tworzy osobny film na liście.
2. **Jeden odcinek to jeden wiersz.** Nowy link do tego samego odcinka podmienia stary i zachowuje pozycję. To ważne, bo adresy odtwarzaczy wygasają.
3. **Dopasowanie zatwierdza człowiek.** Tytuł bywa niejednoznaczny, więc Life.OS pokazuje trafienia, a Ty wybierasz. Można też pominąć, wtedy film działa jak dziś.
4. **Film nie zależy od TMDB.** Gdy TMDB nie odpowiada, zapis i tak się udaje, a dane można dociągnąć później.
5. **Własny kod widoku.** Układ wzorujemy na Jellyfin, ale nie kopiujemy jego kodu ani logo, bo to repozytorium jest publiczne i ma licencję MIT.
6. **Szklane półki zostają** jako widok „Biblioteka”. Nad nimi dochodzą rzędy.

## 4. Baza: `0021_movie_details.sql`

Pełny, sprawdzony szkic jest w załączniku A.

- `movies`: `tmdb_type`, `tmdb_id` (razem unikalne), `details` (JSON), `details_fetched_at`.
- `movie_videos`: opis wyżej, usuwane razem z filmem.
- Wyzwalacz `updated_at` reaguje tylko na tytuł i status. Inaczej odświeżenie opisu przestawiałoby kolejność listy (ten sam problem rozwiązała już migracja 0020).
- `save_movie_video` zapisuje film i link w jednej transakcji.
- `merge_movies` łączy film zapisany dwa razy albo odcinek zapisany jako osobny film.
- Stare kolumny zostają do etapu 6, żeby można było cofnąć wdrożenie.

## 5. API (`apps/api/src/routes/movies.ts`, nowy `lib/tmdb.ts`)

| Trasa | Działanie |
| --- | --- |
| `GET /api/movies` | jak dziś plus `details` i `videos`; dotychczasowe `pageUrl`, `embedUrl`, `season`, `episode` zostają i pochodzą z ostatnio oglądanego wideo |
| `POST /api/movies` | jak dziś plus opcjonalne `season`, `episode`, `movieId` |
| `GET /api/movies/lookup?q=&year=&imdbId=` | do 10 trafień: typ, id, tytuł, rok, plakat |
| `PUT /api/movies/:id/match` | przypisuje `{ tmdbType, tmdbId }` i pobiera dane; gdy tytuł już jest, `409 already_saved` z `movieId` |
| `DELETE /api/movies/:id/match` | usuwa złe dopasowanie |
| `POST /api/movies/:id/merge` | `{ into }`, łączy wpisy |
| `GET /api/movies/:id/seasons/:n` | odcinki z TMDB, `Cache-Control: private, max-age=86400`, bez zapisu w bazie |
| `PATCH /api/movies/videos/:videoId/progress` | `{ position, duration }` albo `{ watched }` |

**TMDB**
- Sekret `TMDB_READ_TOKEN` tylko w Workerze. Bez niego trasy zwracają `503 tmdb_not_configured`, a reszta działa.
- Film: `/movie/{id}?language=pl-PL&append_to_response=credits,translations`, serial: `/tv/{id}` z tymi samymi dodatkami. Pusty polski opis zastępuje angielski z `translations`.
- `search/multi` nie przyjmuje roku, więc rok tylko podnosi pasujące trafienia na górę. Osoby odrzucamy.
- Do bazy trafia wycinek: 15 osób obsady, reżyser lub twórcy, opis, gatunki, czas, ocena, ścieżki obrazów, lista sezonów. Obrazy ładują się z `image.tmdb.org`.
- Limit 8 s na zapytanie. Kod 429 pokazujemy jako „spróbuj za chwilę”, bez ponawiania w pętli.

**Warunki TMDB**
- Dane wolno trzymać najwyżej 6 miesięcy. Zadanie w istniejącym cronie o 08 UTC odświeża do 10 wpisów starszych niż 150 dni, a starsze niż 180 dni czyści. Nowy trigger nie jest potrzebny (limit konta to 5).
- Wymagane logo TMDB i nota „This product uses the TMDB API but is not endorsed or certified by TMDB.” Trafią do sekcji „Źródła” na dole zakładki.
- Warunki zabraniają łączenia ich danych z AI, więc czat Life.OS nie dostaje danych filmów.

**Zasady postępu** (czysta funkcja z testami, progi jak domyślnie w Jellyfin)

| Pozycja | Skutek |
| --- | --- |
| poniżej 5% | nic nie zapisujemy |
| od 5% do 90% | zapis pozycji, status „W trakcie” |
| od 90% | obejrzane, pozycja 0; film dostaje status „Obejrzane”, serial proponuje następny odcinek |

Reguła 5% chroni też przed chwilowym odczytem 0 s po reklamie, który wyszedł w teście.

## 6. Widoki

Trasy: `/movies` (start) i `/movies/:id` (strona filmu z odtwarzaczem). Dzięki osobnej trasie działa przycisk wstecz w telefonie. `#add=` nadal otwiera `/movies`.

- **Start:** „Kontynuuj oglądanie” (kafle 16:9 z paskiem postępu), „Następny odcinek”, „Ostatnio dodane”, potem Biblioteka z półkami i obecnymi zakładkami statusu. Sortowanie i filtr gatunku.
- **Strona filmu:** tło, plakat, tytuł, rok, czas, ocena, gatunki, opis, „Wznów od 1:12:05” i „Od początku”, obsada ze zdjęciami, „Popraw dopasowanie”.
- **Serial:** wybór sezonu, odcinki z opisem i kadrem. Odcinek bez linku jest wyszarzony i ma „Dodaj link”.
- **Odtwarzacz:** obecny iframe, pod nim −10 s, pauza, +30 s i czas. Bez rozszerzenia przyciski znikają i zostaje zapisany czas z polem do ręcznej poprawki.
- **Dodawanie:** wklejasz link do odtwarzacza i tytuł, Life.OS odczytuje rok, sezon i odcinek z tytułu, pokazuje trafienia, wybierasz, zapisujesz.

Pliki w `features/movies/`: `movies.component` (start), `movie-page.component`, `movie-form.component`, `player-link.ts` (rozmowa z rozszerzeniem), `film-title.ts` (rozbiór tytułu). Ostatnie dwa bez Angulara, z testami vitest.

## 7. Rozszerzenie

Sprawdzony prototyp jest w załączniku B.

1. Skrypt działa tylko na wymienionych domenach odtwarzaczy, z `all_frames` i `match_origin_as_fallback`, i tylko gdy najwyższą stroną jest Life.OS.
2. Znajduje `<video>` dłuższe niż 5 minut (krótsze to reklamy) i zgłasza `ready` co 500 ms, aż Life.OS odpowie.
3. Life.OS odsyła `start` z zapisaną pozycją. **Dopiero potem** skrypt raportuje czas. Inaczej początkowe 0 s nadpisałoby zapis.
4. Life.OS zapisuje co 15 s, przy pauzie, przewinięciu i zamykaniu strony (`keepalive`, jak w książkach).
5. Life.OS przyjmuje wiadomości tylko z wnętrza swojego iframe, a skrypt tylko z adresu Life.OS.
6. Do `#add=` można dodać `season`, `episode`, `year`, `imdbId`. Stare rozszerzenie dalej działa.

Kod rozszerzenia i lista domen **nie trafiają do tego repozytorium**, bo jest publiczne.

## 8. Etapy

Każdy etap to osobny PR i działająca aplikacja.

| Etap | Zakres | Gotowe, gdy |
| --- | --- | --- |
| 0 | Próba skryptu z załącznika B na Twoim prawdziwym odtwarzaczu | film wraca do 10. minuty po odświeżeniu |
| 1 | Migracja 0021, nowe API zapisu, obecny wygląd bez zmian | stare filmy są, dodawanie działa z obu miejsc |
| 2 | TMDB: wyszukiwanie, dopasowanie, odświeżanie, nota | nowy film ma plakat, opis i obsadę |
| 3 | Start i strona filmu | działa na telefonie i komputerze, wstecz też |
| 4 | Postęp: API, `player-link.ts`, rozszerzenie | zamknięcie karty i powrót wznawia film |
| 5 | Seriale: sezony, następny odcinek, łączenie wpisów | trzy odcinki tworzą jeden serial |
| 6 | Usunięcie starych kolumn, README | nic ich nie czyta |

Etap 0 można robić równolegle z 1, 2 i 3. **Jeśli się nie uda**, odpada automat z etapu 4, a zostaje ręczny zapis czasu. Reszta planu się nie zmienia.

**Kolejność wdrożenia etapu 1:** najpierw SQL w Supabase, potem scalenie (Worker wdraża się sam po scaleniu do `main`), na końcu ten sam SQL jeszcze raz. Drugi przebieg przenosi filmy dodane w międzyczasie i jest bezpieczny.

## 9. Ryzyka

| Ryzyko | Co robimy |
| --- | --- |
| Odtwarzacz nie używa zwykłego `<video>` | wykryje to etap 0 |
| Odtwarzacz sam przewija po starcie | etap 0; w razie potrzeby ponowne przewinięcie po 2 s |
| Adres odtwarzacza wygasł | „Podmień link”, pozycja zostaje |
| Ramka z `sandbox` bez własnej domeny | niesprawdzone i nieobsługiwane, zostaje ręczny czas |
| Firefox | prototyp sprawdzony tylko w Chromium |
| Złe dopasowanie | wybór z listy i „Popraw dopasowanie” |
| Stara wersja aplikacji w telefonie | API zachowuje dotychczasowe pola do etapu 6 |

## 10. Trzy weryfikacje

**1. Z kodem repozytorium.** Obecne testy przechodzą (91 API, 31 frontend). Wynik zmienił plan: brak nowego crona, zawężony wyzwalacz `updated_at`, zgodność `#add=` i odpowiedzi API, kolejność wdrożenia, rozszerzenie poza publicznym repozytorium.

**2. Z oficjalną dokumentacją.** Sprawdzone: parametry `search/multi`, `movie`, `find`, `season`, limity, nota i warunki TMDB, zasady skryptów w Chrome. Wynik zmienił plan: limit 6 miesięcy, zakaz łączenia z AI, brak parametru roku.

**3. Uruchomieniem.**

| Test w Chromium, odtwarzacz na innej domenie | Wynik |
| --- | --- |
| Bez rozszerzenia | brak dostępu (`SecurityError`), strona działa |
| Zwykły odtwarzacz | wznowienie od 600 s, −10 s i pauza działają |
| Iframe w iframe na trzeciej domenie, reklama, film dodany później | działa |
| Reklama i film w tym samym `<video>`, ścisłe CSP | działa |
| Ramka `srcdoc` | najpierw nie działała, poprawione przez `match_origin_as_fallback` |
| Zamknięty shadow DOM | najpierw nie działał, poprawione przez `chrome.dom` |
| Reklama w środku filmu | jeden odczyt 0 s, stąd reguła 5% |
| Fałszywa wiadomość spoza iframe | odrzucona |

Migracja na Postgres 16: 12 sprawdzeń, w tym trzykrotne uruchomienie, zachowanie pozycji po zmianie linku, łączenie wpisów i brak zmiany kolejności po odświeżeniu opisu. Rozbiór tytułu: 12 przykładów, w tym „1917”, „2012 (2009)” i „Blade Runner 2049”.

**Niesprawdzone:** prawdziwy odtwarzacz i kod rozszerzenia (są poza tym repozytorium), odpowiedzi TMDB na żywo (brak klucza), wersja Postgresa w Twoim Supabase, Firefox.

## 11. Co jest potrzebne od Ciebie

1. Darmowe konto TMDB i „API Read Access Token”. Ustawiasz go sam: `npx wrangler secret put TMDB_READ_TOKEN` w `apps/api`. Nie wklejaj go na czacie ani do repozytorium.
2. Kod rozszerzenia w osobnym, prywatnym repozytorium.
3. Uruchomienie migracji w Supabase przy etapie 1.

## Źródła

- TMDB: [FAQ i atrybucja](https://developer.themoviedb.org/docs/faq), [warunki API](https://www.themoviedb.org/api-terms-of-use), [limity](https://developer.themoviedb.org/docs/rate-limiting), [search/multi](https://developer.themoviedb.org/reference/search-multi), [append_to_response](https://developer.themoviedb.org/docs/append-to-response)
- Chrome: [content scripts](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts), [wiadomości](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)
- Jellyfin: [progi 5% i 90%](https://forum.jellyfin.org/t-resuming-play-how) (wątek na forum)

## Załącznik A: szkic migracji

```sql
-- 0021: film details from TMDB and one row per film or episode with its player and resume point.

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

insert into public.movie_videos (movie_id, season, episode, page_url, embed_url, watched_at)
select m.id, m.season, m.episode, m.page_url, m.embed_url,
       case when m.status = 'watched' then m.updated_at end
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
  -- The same page again: only refresh its links.
  update movie_videos set embed_url = coalesce(p_embed_url, embed_url)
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

revoke execute on function public.save_movie_video, public.merge_movies from public;
```

## Załącznik B: prototyp skryptu rozszerzenia

W `manifest.json` (Manifest V3); domeny są przykładowe:

```json
"content_scripts": [{
  "matches": ["https://player.example/*"],
  "js": ["player.js"],
  "all_frames": true,
  "match_origin_as_fallback": true,
  "run_at": "document_start"
}]
```

`player.js` (w testach `APP` wskazywał na localhost):

```js
const APP = 'https://life-os-5qd.pages.dev';
const MIN_FILM_S = 300; // shorter clips are ads
let film = null, session = false, last = 0, length = 0;
// Only inside Life.OS: the outermost ancestor has to be the app.
const tops = location.ancestorOrigins;
if (tops.length && tops[tops.length - 1] === APP) {
  const send = (type) => film && top.postMessage({ source: 'life-os-player', v: 1, type,
    position: film.currentTime, duration: film.duration, paused: film.paused }, APP);
  const adopt = (v) => {
    if (!(v instanceof HTMLVideoElement) || !(v.duration >= MIN_FILM_S) || !isFinite(v.duration) || v === film) return;
    film = v; length = v.duration; session = false; hello();
  };
  const hello = () => { if (film && !session) { send('ready'); setTimeout(hello, 500); } };
  const watch = (root) => { for (const ev of ['loadedmetadata', 'durationchange', 'timeupdate', 'playing', 'pause', 'seeked', 'ended'])
    root.addEventListener(ev, (e) => {
      adopt(e.target);
      if (e.target !== film || !session || Math.abs(film.duration - length) > 2) return; // an ad in the same <video>
      if (ev === 'timeupdate') { if (Date.now() - last < 1000) return; last = Date.now(); return send('progress'); }
      if (ev === 'pause' || ev === 'seeked') send('progress');
      if (ev === 'ended') send('ended');
    }, true); };
  watch(document);
  const seen = new WeakSet();
  const scan = (root) => { for (const el of root.querySelectorAll('*')) {
    if (el instanceof HTMLVideoElement) { adopt(el); continue; }
    const inner = el instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(el);
    if (inner) { if (!seen.has(inner)) { seen.add(inner); watch(inner); } scan(inner); } } };
  const poll = setInterval(() => film ? clearInterval(poll) : scan(document), 1000);
  addEventListener('message', (e) => {
    if (e.origin !== APP || e.source !== top || e.data?.source !== 'life-os' || !film) return;
    const { type, value } = e.data;
    if (type === 'start') { session = true; if (value > 0) film.currentTime = value; send('progress'); }
    if (type === 'seek') film.currentTime = Math.max(0, Math.min(film.duration, film.currentTime + value));
    if (type === 'toggle') film.paused ? film.play() : film.pause();
  });
}
```
