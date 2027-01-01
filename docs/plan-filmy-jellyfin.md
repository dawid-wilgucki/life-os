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

## 4. Baza: `0021_movie_videos.sql`

Gotowa migracja: [`apps/api/migrations/0021_movie_videos.sql`](../apps/api/migrations/0021_movie_videos.sql).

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
| `GET /api/movies/lookup?q=&year=` | do 10 trafień: typ, id, tytuł, rok, plakat; `q` może być też linkiem do IMDb |
| `PUT /api/movies/:id/match` | przypisuje `{ tmdbType, tmdbId }` i pobiera dane; gdy tytuł już jest, `409 already_saved` |
| `DELETE /api/movies/:id/match` | usuwa złe dopasowanie |
| `POST /api/movies/:id/merge` | `{ into }`, łączy wpisy |
| `GET /api/movies/:id/seasons/:n` | odcinki z TMDB, `Cache-Control: private, max-age=86400`, bez zapisu w bazie |
| `PATCH /api/movies/videos/:videoId` | `{ season, episode, watched }`, zmiana numeru odcinka albo „obejrzany” |
| `PATCH /api/movies/videos/:videoId/progress` | `{ position, duration }` z odtwarzacza albo samo `{ position }` wpisane ręcznie |

**TMDB**
- Sekret `TMDB_READ_TOKEN` tylko w Workerze. Bez niego trasy zwracają `503 tmdb_not_configured`, a reszta działa.
- Film: `/movie/{id}?language=pl-PL&append_to_response=credits,translations`, serial: `/tv/{id}` z tymi samymi dodatkami. Pusty polski opis zastępuje angielski z `translations`.
- `search/multi` nie przyjmuje roku, więc rok tylko podnosi pasujące trafienia na górę. Osoby odrzucamy.
- Do bazy trafia wycinek: 15 osób obsady, reżyser lub twórcy, opis, gatunki, czas, ocena, ścieżki obrazów, lista sezonów. Obrazy ładują się z `image.tmdb.org`.
- Limit 8 s na zapytanie. Kod 429 pokazujemy jako „spróbuj za chwilę”, bez ponawiania w pętli.

**Warunki TMDB**
- Dane wolno trzymać najwyżej 6 miesięcy. Zadanie w istniejącym cronie o 08 UTC odświeża do 5 filmów starszych niż 150 dni i do 5 seriali starszych niż 7 dni (dochodzą im odcinki), a starsze niż 180 dni czyści. Nowy trigger nie jest potrzebny (limit konta to 5).
- Wymagane logo TMDB i nota „This product uses the TMDB API but is not endorsed or certified by TMDB.” Trafią do sekcji „Źródła” na dole zakładki.
- Warunki zabraniają łączenia ich danych z AI, więc czat Life.OS nie dostaje danych filmów.

**Zasady postępu** (czysta funkcja z testami, progi jak domyślnie w Jellyfin)

| Pozycja | Skutek |
| --- | --- |
| poniżej 5% | nic nie zapisujemy |
| od 5% do 90% | zapis pozycji, status „W trakcie”; film już obejrzany zostaje obejrzany |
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

Sprawdzony prototyp jest w załączniku.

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
| 0 | Próba skryptu z załącznika na Twoim prawdziwym odtwarzaczu | film wraca do 10. minuty po odświeżeniu |
| 1 (wdrożony 31.12.2026) | Migracja 0021, nowe API zapisu, obecny wygląd bez zmian | stare filmy są, dodawanie działa z obu miejsc |
| 2 (wdrożony 01.01.2027) | TMDB: wyszukiwanie, dopasowanie, odświeżanie, nota | nowy film ma plakat, opis i obsadę |
| 3 (wdrożony 01.01.2027) | Start i strona filmu | działa na telefonie i komputerze, wstecz też |
| 4 (wdrożony 01.01.2027; rozszerzenie czeka na etap 0) | Postęp: API, `player-link.ts`, rozszerzenie | zamknięcie karty i powrót wznawia film |
| 5 (wdrożony 01.01.2027) | Seriale: sezony, następny odcinek, łączenie wpisów | trzy odcinki tworzą jeden serial |
| 6 (kod gotowy, czeka na uruchomienie `0022_drop_movie_links.sql`) | Usunięcie starych kolumn, README | nic ich nie czyta |

Etap 0 można robić równolegle z 1, 2 i 3. **Jeśli się nie uda**, odpada automat z etapu 4, a zostaje ręczny zapis czasu. Reszta planu się nie zmienia.

**Kolejność wdrożenia etapu 1:** najpierw cały SQL w Supabase, potem scalenie (Worker wdraża się sam po scaleniu do `main`). Zmiany, które stary Worker zapisze w międzyczasie, przenosi wyzwalacz w bazie.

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

Migracja na Postgres 16: 18 sprawdzeń, w tym trzykrotne uruchomienie, zachowanie pozycji po zmianie linku, łączenie wpisów i brak zmiany kolejności po odświeżeniu opisu. Rozbiór tytułu: 12 przykładów, w tym „1917”, „2012 (2009)” i „Blade Runner 2049”.

**Niesprawdzone:** prawdziwy odtwarzacz i kod rozszerzenia (są poza tym repozytorium), odpowiedzi TMDB na żywo (brak klucza), wersja Postgresa w Twoim Supabase, Firefox.

## 11. Co jest potrzebne od Ciebie

1. Darmowe konto TMDB i „API Read Access Token”. Ustawiasz go sam: `npx wrangler secret put TMDB_READ_TOKEN` w `apps/api`. Nie wklejaj go na czacie ani do repozytorium.
2. Kod rozszerzenia w osobnym, prywatnym repozytorium.
3. Uruchomienie migracji w Supabase przy etapie 1.

## Źródła

- TMDB: [FAQ i atrybucja](https://developer.themoviedb.org/docs/faq), [warunki API](https://www.themoviedb.org/api-terms-of-use), [limity](https://developer.themoviedb.org/docs/rate-limiting), [search/multi](https://developer.themoviedb.org/reference/search-multi), [append_to_response](https://developer.themoviedb.org/docs/append-to-response)
- Chrome: [content scripts](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts), [wiadomości](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)
- Jellyfin: [progi 5% i 90%](https://forum.jellyfin.org/t-resuming-play-how) (wątek na forum)

## Załącznik: prototyp skryptu rozszerzenia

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
