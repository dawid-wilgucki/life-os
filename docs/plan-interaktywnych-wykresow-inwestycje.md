# Plan: interaktywne wykresy w Inwestycjach

Stan repozytorium i przegląd możliwości na 21.12.2026.

## Cel

Rozbudować górną część zakładki **Inwestycje** o narzędzie do oglądania złota, ETF-u IUSQ.DE i portfela z myfund oraz porównywania ETF-ów strategii GEM. Widok ma pozwalać dopisywać tickery, zapamiętywać zestawy i zmieniać zakres oraz sposób analizy bez utraty prostoty obecnej strony.

## Proponowany układ

Jedna przestrzeń wykresów z trzema presetami/zakładkami: **Złoto**, **Portfel**, **GEM**. Każdy preset wypełnia ten sam wykres i zestaw narzędzi; użytkownik może dodać lub usunąć serie w każdym widoku. To daje wspólne sterowanie oraz możliwość porównania wielu aktywów, bez trzech niezależnych implementacji wykresu.

Na stronie Inwestycje nowy moduł jest jedyną sekcją inwestycyjną. Dotychczasowy podgląd NBP, sprawdzanie ofert złota i stara analiza GEM są do usunięcia z interfejsu. Funkcjonalność GEM zostaje w nowym wspólnym module wykresu.

### Presety początkowe

- **Złoto:** cena spot w PLN/g (oraz przełącznik PLN/oz, USD/oz, EUR/oz), okresy 1M/3M/6M/1R/5L/max, benchmark cenowy oraz opcjonalne serie wartości monet.
- **Portfel:** IUSQ.DE (ISIN IE00B6R52259) i wybrany portfel myfund; połączenie wyceny całego portfela z indeksem IUSQ wymaga wspólnej waluty/normalizacji.
- **GEM:** IWDA.L, CNDX.L, EIMI.L, CBU0.L, IB01.L. Dodać wyszukiwany ticker i ograniczyć preset do 15 serii naraz. Stan początkowy powinien odzwierciedlać faktycznie wybrany wariant strategii, a nie po cichu podstawiać inne aktywa.

## Możliwości wykresu

Zakres dat i interwał (dzienny/tygodniowy/miesięczny), gotowe zakresy, zoom i przewijanie, crosshair z tooltipem dla wszystkich widocznych aktywów, legenda z ukrywaniem serii oraz przełącznik wykres liniowy/OHLC/świece. Przy wielu seriach domyślnie pokazywać **stopę zwrotu od początku zakresu (100%)**; osobny tryb ceny nominalnej i wspólnej osi logarytmicznej. Walutę wyświetlać jawnie, a przeliczenie do PLN oferować jako osobny tryb z użyciem historycznego FX.

W fazie pierwszej dodać: średnie kroczące (np. 50/200 sesji), RSI, drawdown, stopę zwrotu dla własnego zakresu, zmienność, tabelę rankingu i eksport CSV. Rysowanie linii/poziomów i notatki można dodać później. TradingView Lightweight Charts jest renderującą biblioteką, nie dostawcą danych ani gotowym zestawem wskaźników; wskaźniki i narzędzia kreślarskie trzeba zbudować po stronie aplikacji.

## Źródła notowań — warianty

| Wariant | Zalety | Ograniczenia | Ocena |
| --- | --- | --- | --- |
| **Stooq** (CSV/historyczne serie) | Bezpłatne dane znane użytkownikowi; proste okresowe notowania | Brak stabilnego, oficjalnego API dla aplikacji; zakres tickera/giełdy i warunki użycia trzeba potwierdzić; brak gwarancji jakości i ciągłości | Dobre do ręcznej kontroli/eksportu, ryzykowne jako jedyna integracja produkcyjna |
| **Yahoo Finance chart endpoint** | Już używany przez `apps/api/src/lib/gem.ts`; szeroki ticker coverage i adjusted close przy szeregu ETF | Endpoint nieoficjalny, brak kontraktu/limitu SLA, może przestać działać; nie używać jako jedynego trwałego źródła | Najszybszy prototyp, wymaga adaptera i awaryjności |
| **Twelve Data Basic** | Udokumentowany REST/series, wyszukiwanie symboli, ETF-y i historyczne OHLC, limit 800 kredytów/dzień | Darmowy Basic to użytek osobisty/wewnętrzny, nie komercyjna dystrybucja; 8 kredytów/min i tylko wybrane rynki — należy sprawdzić pokrycie IUSQ.DE oraz tickerów LSE | Najlepszy kandydat na uporządkowany feed do prywatnej instancji, jeśli wszystkie symbole są objęte |
| **Alpha Vantage** | Oficjalne API dla ETF-ów, metali i szeregów historycznych | Zwykły limit bezpłatny 25 zapytań/dzień; może być za mały przy 5 ETF-ach plus wyszukiwaniu i wielu zakresach | Alternatywa do małego cache dziennego, nie do częstego odświeżania |
| **API metali (np. Gold API)** | Spot oraz endpoint history/OHLC; jasno podane limity, wybrane API udostępnia CORS | Historyczne/OHLC może wymagać klucza i mieć 10 żądań/godz.; inna waluta/źródło niż NBP; regulamin atrybucji zależny od dostawcy | Kandydat na dzienny/spot wykres po walidacji jakości i warunków |
| **NBP** | Już używane w aplikacji, publiczny i bezkluczowy kurs PLN/g złota z datą notowania | To referencyjna cena NBP, nie intraday spot ani pełna seria OHLC; interwał jest dzienny/roboczy | Najbezpieczniejsza podstawa darmowego polskiego wykresu historycznego; dodać niezależny feed tylko gdy potrzeba częstszych cen |

Nie obiecywać notowań giełdowych w czasie rzeczywistym przy darmowym planie. W UI pokazywać dostawcę, walutę, timestamp, opóźnienie i ewentualny fallback. Cache po stronie Worker ograniczy limity i ukryje klucze API. Dla tej jednoosobowej aplikacji dane z prywatnego planu dostawcy pozostają wewnętrzne; publiczne udostępnienie aplikacji zmienia warunki licencji.

## myfund i monety

Oficjalny endpoint użytkownika ma postać `getPortfel.php?portfel=...&apiKey=...&format=json`. Wymaga wygenerowanego klucza z ustawień myfund. Odpowiedź udostępnia bieżące tickery/skład i serie portfela takie jak wartość, wkład, zysk oraz stopa zwrotu w czasie; oficjalne wpisy zaznaczają cache około 5 minut. API dotyczy własnych portfeli, nie publicznych.

**Integracja rekomendowana:** klucz wyłącznie jako sekret Cloudflare Worker; nazwa portfela w konfiguracji użytkownika; endpoint backendu pośredniczący, walidujący odpowiedź i buforujący ją. Interfejs nie powinien wysyłać ani przechowywać klucza. Głównym celem tej części jest bieżąca wartość każdego portfela i wykres kołowy udziałów procentowych portfeli; historię/analizę aktywów pominąć. Pokazać odświeżenie i datę danych.

Do wyceny monet: jeśli bieżący skład myfund zawiera ilości oraz identyfikowalne pozycje, skonfigurować mapę pozycji → czyste gramy złota/stopa. Wtedy seria orientacyjnej wartości = czyste gramy × spot PLN/g, a koszt nabycia/stopa zwrotu wymaga danych o koszcie z API lub ręcznej konfiguracji. Zweryfikować schemat aktualnej odpowiedzi na rzeczywistym portfelu przed implementacją. Nie zakładać, że API podaje pełną historię transakcji/ilości per dzień. Jeśli brak historycznych ilości: pokazać wartość obecną i zapisywać okresowe snapshoty od daty integracji albo dodać ręczny import CSV. To rozróżnia „historyczną cenę złota” od „historycznej wartości posiadanych monet”.

## GEM i definicja momentum

Domyślne okno 12m–1m wyklucza ostatni miesiąc: używa pierwszego dnia miesiąca sprzed 12 miesięcy jako daty początkowej i pierwszego dnia poprzedniego miesiąca jako daty końcowej. Dla przykładu 1.12.2026 oznacza 1.12.2025–1.11.2026. Interfejs pokazuje faktyczne daty notowań użyte w obliczeniu, bo ETF może nie mieć notowania w dniu granicznym. Użytkownik może ustawić własne daty. Dla ETF-ów akumulujących stosowana jest skorygowana cena (total return), jeżeli dostawca ją udostępnia.

Widok GEM ma mieć równocześnie:

1. overlay znormalizowanych serii 5 ETF-ów i obliczonym oknem momentum;
2. tabelę rankingu z wartością procentową, datami próby, tickerem źródłowym i statusem danych;
3. pole zakresu „od / do” oraz skrót „12m–1m”, zgodny z narzędziem `runGem`.

Obecny `gem.ts` mapuje CBUO.L na IUS3.DE i zawiera równocześnie IUSQ.DE. Wymaga to weryfikacji z użytkownikiem/regułami oryginalnego GEM, bo użytkownik podał CBU0.L (zero), a w tej notacji nazwa ETF może wymagać innego ticker/exchange. Zachować ticker żądany przez użytkownika oraz pokazać ticker rozpoznany przez dostawcę; nie podmieniać instrumentu bez jawnej informacji.

## Zapamiętywanie tickerów i widoków

Zachowywać symbole, ich rozpoznaną giełdę/ISIN, kolejność, kolor, walutę, tryb normalizacji, zakres i wskaźniki. Proponowane presety to: „Moje”, „Złoto”, „Długoterminowy”, „GEM”. Dla pojedynczego właściciela ustawienia mogą trafić do Supabase i być dostępne na różnych urządzeniach; `localStorage` może być cache/UI fallbackiem. Ticker wpisany ręcznie przechodzi przez wyszukiwarkę symboli i wybór instrumentu (ticker + rynek + waluta + nazwa), a dopiero potwierdzony instrument zapisuje się. Dodać możliwość przypięcia do wykresu i usunięcia.

## Architektura zgodna z repo

- Frontend: Angular standalone component w `apps/frontend/src/app/features/investments`; wspólna karta wykresu, formularze i tabela GEM.
- Wykres: `lightweight-charts` (Apache 2.0) z obowiązkową atrybucją TradingView; obliczenia wskaźników w wydzielonej warstwie TypeScript.
- Backend: adapter dostawcy w `apps/api/src/lib/market-data.ts`, trasy pod `/api/investments/market/*`, walidacja tickerów, timeouty, cache i normalizacja odpowiedzi do wspólnego OHLCV.
- Dane prywatne: tajne klucze w Worker secrets; trwałe preferencje/wybrane tickery w Supabase po migracji; żadnych kluczy w SPA.
- Wspólny typ danych: `packages/shared-types`, m.in. symbol resolution, OHLCV, source metadata, chart preset, GEM window/ranking.

## Warianty realizacji

### A — darmowe i minimalne (prototyp)

NBP dla złota, obecny Yahoo Finance dla ETF-ów/GEM, Lightweight Charts, presety i konfiguracja w `localStorage`. Najszybsze, bez dodatkowego konta, ale Yahoo pozostaje krytycznym nieoficjalnym zależnym źródłem i nie daje wspólnej gwarancji jakości.

### B — rekomendowany (wewnętrzny produkt)

Jeden interfejs chartów, NBP + sprawdzony feed dzienny dla ETF-ów (Twelve Data Basic, o ile pokrywa konkretne tickery; fallback/adapter do dotychczasowego Yahoo), myfund przez Worker, cache, zapisywanie presetów w Supabase, świeżość i źródła jawne. Koszt feedu może wynosić zero dla prywatnego użytku, ale wymaga klucza i sprawdzenia zasad oraz pokrycia rynków.

### C — większa niezawodność i bogatsze dane

Provider z formalnym pokryciem giełd, OHLC i prawami do wyświetlania danych (np. płatny plan/umowa). Oddzielne feedy metali, ETF-ów i FX; monitoring limitów, backfill, snapshoty myfund, eksport/rysowanie i rozszerzone wskaźniki. Największy koszt/konfiguracja, najlepsza ciągłość.

## Rekomendacja wdrożeniowa

Wdrożyć wariant B, ale rozbić go na małe kroki:

1. Potwierdzić mapowanie tickera CBU0.L i rzeczywiste symbole GEM; zbadać schemat API myfund na koncie użytkownika.
2. Dodać presetowy wykres Light Charts z NBP (PLN/g) i odczytem historycznych serii; włączyć IUSQ.DE oraz do 15 serii z wyborem tickera.
3. Dodać normalizację stóp zwrotu, zakresy, ranking i jednoznaczne momentum 12m–1m z kontrolą zakresu.
4. Dodać myfund przez bezpieczny Worker, najpierw serię wartości portfela; następnie opcjonalną wycenę monet po ręcznym mapowaniu czystej wagi.
5. Dodać zapisywanie presetów do Supabase, cache i wskaźniki/eksport; sprawdzić limity, błędy feedów i licencję przed udostępnieniem poza prywatną instancją.

## Aktualizacja repo przed planem

Lokalny checkout został zaktualizowany z `origin/main` fast-forward z `511d736` do `8838b838` (4 commity; stan zdalnej gałęzi z 17.12.2026). Repozytorium nie ma gałęzi `master`, więc pobrana została właściwa gałąź `main`. Aktualizacja dodała między innymi obsługę urządzeń Shelly i migracje `0015`–`0016`. Plik tego planu jest nowym, nieśledzonym plikiem w `docs/`.

## Źródła

- [TradingView Lightweight Charts — biblioteka, licencja i ograniczenia wskaźników](https://www.tradingview.com/lightweight-charts/)
- [Dokumentacja Lightweight Charts](https://tradingview.github.io/lightweight-charts/docs/5.0)
- [myfund: oficjalny wątek API i opis danych getPortfel](https://www.myfund.pl/index.php?forum=6&limit=100&raport=forum&topic=847)
- [myfund: nowe endpointy API (beta)](https://www.myfund.pl/index.php?forum=2&post=last&raport=forum&topic=7372)
- [Twelve Data — plany, limity i zakres Basic](https://twelvedata.com/pricing)
- [Twelve Data — API ETF-ów](https://twelvedata.com/etf)
- [Twelve Data — warunki użycia danych](https://support.twelvedata.com/en/articles/18932660-how-you-can-use-the-data)
- [Alpha Vantage — limity darmowego użycia](https://www.alphavantage.co/premium/)
- [Gold API — limity historii i OHLC planu bezpłatnego](https://gold-api.com/faqs)
- [NBP API](https://api.nbp.pl/)
- [iShares — IUSQ.DE, giełdy i ISIN IE00B6R52259](https://www.ishares.com/de/privatanleger/de/produkte/251850/ishares-msci-acwi-ucits-etf)
- [myfund MCP — niezależny przykład mapowania szeregu API](https://github.com/piontec/myfund-mcp)
