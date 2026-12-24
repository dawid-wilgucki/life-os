import { DecimalPipe, PercentPipe } from '@angular/common';
import { Component, ElementRef, OnDestroy, OnInit, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  CandlestickSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from 'lightweight-charts';
import type { GoldCheckResult, InvestmentPreset, InvestmentRange, MarketChartSeries, MyfundPortfolioValue } from '@life-os/shared-types';
import { GEM_STRATEGY_SYMBOLS, gemDecision, momentumRanking, type GemDecision, type MomentumRow } from './gem-rotation';
import { InvestmentsService } from './investments.service';
import { PortfolioAllocationComponent } from './portfolio-allocation.component';
import { PageBackgroundComponent } from '../../shared/page-background.component';

const COLORS = ['#38bdf8', '#a78bfa', '#fbbf24', '#34d399', '#fb7185', '#2dd4bf', '#f472b6', '#60a5fa', '#c084fc', '#a3e635', '#fb923c', '#22d3ee', '#e879f9', '#4ade80', '#f87171'];
const RANGES: Array<{ value: InvestmentRange; label: string }> = [
  { value: '1m', label: '1 mies.' }, { value: '3m', label: '3 mies.' }, { value: '6m', label: '6 mies.' },
  { value: '1y', label: '1 rok' }, { value: '3y', label: '3 lata' }, { value: '5y', label: '5 lat' }, { value: 'max', label: 'Max' },
];

@Component({
  selector: 'app-investments',
  standalone: true,
  imports: [DecimalPipe, PercentPipe, FormsModule, PageBackgroundComponent, PortfolioAllocationComponent],
  template: `
    <app-page-background theme="investments" />
    <main class="relative mx-auto max-w-7xl p-4 sm:p-6">
      <header class="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-2xl font-semibold">Inwestycje</h1>
          <p class="mt-1 text-sm text-slate-400">Wykresy cen, portfeli i momentum w jednym miejscu.</p>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-xs text-slate-500">{{ saveLabel() }}</span>
          <button class="lo-btn-ghost" [disabled]="inv.marketLoading() || inv.myfundLoading()" (click)="reload()">Odśwież</button>
        </div>
      </header>

      <section class="lo-card overflow-hidden">
        <nav class="flex gap-1 overflow-x-auto border-b border-white/5 p-2" aria-label="Widoki inwestycyjne">
          @for (preset of presets; track preset.value) {
            <button class="rounded-lg px-4 py-2 text-sm transition"
              [class.bg-surface-700]="activePreset() === preset.value"
              [class.text-white]="activePreset() === preset.value"
              [class.text-slate-400]="activePreset() !== preset.value"
              (click)="selectPreset(preset.value)">{{ preset.label }}</button>
          }
        </nav>

        @if (activePreset() === 'portfolios') {
          <div class="grid gap-5 p-5 lg:grid-cols-[1fr_320px]">
            <div>
              <p class="text-xs font-medium uppercase tracking-wide text-slate-500">Łączna wartość portfeli</p>
              @if (portfolioValues().length && portfolioCurrency() !== 'różne waluty') {
                <p class="mt-2 text-3xl font-semibold text-slate-200">{{ portfolioTotal() | number: '1.2-2' }} {{ portfolioCurrency() }}</p>
              } @else {
                <p class="mt-2 text-3xl font-semibold text-slate-500">—</p>
              }
              <p class="mt-2 text-sm text-slate-400">
                @if (inv.myfundLoading()) { Pobieram bieżące wartości z myfund… }
                @else if (inv.myfundFailed()) { Nie udało się połączyć z serwerem.{{ latestAsOf() ? ' Widoczne są dane z ' + latestAsOf() + '.' : '' }} Spróbuj ponownie przyciskiem „Odśwież”. }
                @else if (latestAsOf()) { Dane z {{ latestAsOf() }} · myfund }
                @else if (missingSecrets()) { Ustaw w Cloudflare Worker: {{ missingSecrets() }}. }
                @else { Bieżące wartości portfeli z myfund. }
              </p>
              <app-portfolio-allocation class="mt-5 block" [portfolios]="portfolioValues()" />
              @if (inv.myfundSummary()?.errors?.length) {
                <div class="mt-3 rounded-lg border border-amber-900/40 bg-amber-950/20 p-3 text-xs text-amber-200">
                  Nie udało się odczytać: {{ portfolioErrors() }}.
                </div>
              }
            </div>
            <aside class="rounded-xl bg-surface-900/45 p-4">
              <p class="font-medium">Integracja myfund</p>
              <p class="mt-2 text-sm leading-6 text-slate-400">Klucz API jest używany wyłącznie przez backend Workera. Aplikacja odczytuje bieżącą wartość każdego portfela, bez dostępu do operacji zapisu.</p>
              @if (inv.myfundSummary()?.configured) {
                <p class="mt-4 rounded-lg border border-emerald-900/40 bg-emerald-950/20 p-3 text-xs leading-5 text-emerald-300">Połączenie z myfund jest skonfigurowane.</p>
              } @else if (missingSecrets()) {
                <p class="mt-4 rounded-lg border border-surface-700 p-3 text-xs leading-5 text-slate-500">Brakuje sekretów Workera: {{ missingSecrets() }}. Po ich dodaniu pojawią się tu wartości rzeczywiste.</p>
              }
            </aside>
          </div>
        } @else {
          <div class="space-y-4 p-4 sm:p-5">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex flex-wrap gap-2">
                @for (symbol of selectedSymbols(); track symbol; let i = $index) {
                  <span class="inline-flex items-center gap-2 rounded-full border border-white/10 bg-surface-900/70 px-3 py-1.5 text-xs">
                    <span class="h-2 w-2 rounded-full" [style.background]="colorFor(symbol, i)"></span>{{ symbol }}
                    <button class="text-slate-500 hover:text-white" [attr.aria-label]="'Usuń ' + symbol" (click)="inv.removeSymbol(symbol)">×</button>
                  </span>
                }
              </div>
              <div class="text-xs text-slate-500">Do 15 aktywów · ustawienia zapisują się automatycznie</div>
            </div>

            <section class="rounded-xl bg-surface-900/45 p-3 sm:p-4">
              <label class="mb-2 block text-sm font-medium" for="ticker-search">Dodaj ticker do wykresu</label>
              <div class="relative flex max-w-3xl flex-wrap gap-2">
                <input id="ticker-search" class="lo-input min-w-48 flex-1" [(ngModel)]="query" (keyup.enter)="searchSymbols()"
                  placeholder="Np. IUSQ.DE, IWDA.L albo MSFT" aria-label="Wpisz ticker lub nazwę instrumentu" />
                <button class="lo-btn" [disabled]="inv.searchLoading() || !query.trim() || selectedSymbols().length >= 15" (click)="searchSymbols()">{{ inv.searchLoading() ? 'Szukam…' : 'Znajdź ticker' }}</button>
                <button class="lo-btn-ghost" [disabled]="!query.trim() || selectedSymbols().length >= 15" (click)="addRawTicker()">Dodaj symbol</button>
              </div>
              <p class="mt-2 text-xs text-slate-500">Wybierz wynik z giełdą i walutą. Jeśli wyszukiwarka go nie znajdzie, możesz dodać symbol ręcznie.</p>
              @if (inv.searchResults().length) {
                <div class="mt-2 max-h-72 max-w-3xl overflow-auto rounded-xl border border-surface-700 bg-surface-900 p-1 shadow-xl">
                  @for (result of inv.searchResults(); track result.symbol) {
                    <button class="flex w-full flex-wrap items-center justify-between gap-1 rounded-lg px-3 py-2 text-left hover:bg-surface-800" (click)="chooseResult(result.symbol)">
                      <span><strong class="text-sm">{{ result.symbol }}</strong><span class="ml-2 text-sm text-slate-400">{{ result.name }}</span></span>
                      <span class="text-xs text-slate-500">{{ result.exchange || 'Giełda niepodana' }} · {{ result.currency || 'Waluta niepodana' }}</span>
                    </button>
                  }
                </div>
              }
              @if (inv.searchCompleted() && !inv.searchResults().length && query.trim()) {
                <div class="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-700 px-3 py-2 text-sm">
                  <span class="text-slate-400">{{ inv.searchError() ?? 'Nie znaleziono pasującego instrumentu.' }}</span>
                </div>
              }
              @if (tickerMessage()) { <p class="mt-2 text-xs text-amber-300" role="status">{{ tickerMessage() }}</p> }
            </section>

            <section class="space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <span class="text-sm font-medium text-slate-300">Zakres wykresu</span>
                <div class="flex flex-wrap gap-1 rounded-lg bg-surface-900/70 p-1">
                @for (range of ranges; track range.value) {
                  <button class="rounded-md px-3 py-1.5 text-xs" [class.bg-surface-700]="prefs().range === range.value && !prefs().customFrom"
                    [class.text-white]="prefs().range === range.value && !prefs().customFrom" [class.text-slate-400]="prefs().range !== range.value || prefs().customFrom"
                    (click)="setRange(range.value)">{{ range.label }}</button>
                }
              </div>
              </div>
              <details class="rounded-lg border border-white/5 px-3 py-2">
                <summary class="cursor-pointer text-xs font-medium text-slate-400">Wybierz własne daty</summary>
                <div class="mt-3 flex flex-wrap items-end gap-3">
                  <label class="text-xs text-slate-400">Od<input type="date" class="lo-input mt-1 w-40" [ngModel]="prefs().customFrom ?? ''" (ngModelChange)="customFrom.set($event)" /></label>
                  <label class="text-xs text-slate-400">Do<input type="date" class="lo-input mt-1 w-40" [ngModel]="prefs().customTo ?? ''" (ngModelChange)="customTo.set($event)" /></label>
                  <button class="lo-btn-ghost" (click)="applyCustomRange()">Zastosuj zakres</button>
                </div>
              </details>
            </section>

            <details class="rounded-lg border border-white/5 px-3 py-2">
              <summary class="cursor-pointer text-xs font-medium text-slate-400">Ustawienia wykresu i narzędzia</summary>
              <div class="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3 text-xs">
                <label class="flex items-center gap-2 text-slate-300"><input type="checkbox" [ngModel]="prefs().normalized" (ngModelChange)="setDisplay({ normalized: $event })" /> Porównaj od 100</label>
                <label class="flex items-center gap-2 text-slate-300"><input type="checkbox" [ngModel]="prefs().showSma20" (ngModelChange)="setDisplay({ showSma20: $event })" /> Średnia 20 sesji</label>
                <label class="flex items-center gap-2 text-slate-300"><input type="checkbox" [ngModel]="prefs().showSma50" (ngModelChange)="setDisplay({ showSma50: $event })" /> Średnia 50 sesji</label>
                <label class="flex items-center gap-2 text-slate-400">Typ wykresu
                  <select class="lo-input w-36 py-1.5" [ngModel]="prefs().chartType" (ngModelChange)="setDisplay({ chartType: $event })">
                    <option value="line">Linia</option><option value="candlestick">Świece</option>
                  </select>
                </label>
                <button class="lo-btn-ghost" (click)="downloadCsv()">Pobierz CSV</button>
                @if (prefs().chartType === 'candlestick' && (selectedSymbols().length > 1 || prefs().normalized || activePreset() === 'gold')) {
                  <span class="text-[11px] text-slate-500">Świece działają dla jednego aktywa z danymi OHLC i wyłączonym porównaniem od 100.</span>
                }
              </div>
            </details>

            @if (inv.marketLoading()) { <p class="py-2 text-sm text-slate-500">Pobieram notowania…</p> }
            @if (inv.market()?.errors?.length) {
              <div class="rounded-lg border border-amber-900/40 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
                Nie udało się pobrać części notowań: {{ errorLabels() }}.
                @if (hasSymbolError()) { Sprawdź symbol giełdowy (np. IUSQ.DE) albo usuń go z listy. }
                @if (inv.market()?.series?.length) { Pozostałe serie nadal są wyświetlane. }
              </div>
            }
            @if (staleLabels(); as stale) {
              <div class="rounded-lg border border-amber-900/40 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">Dostawca notowań chwilowo nie odpowiada. Pokazuję ostatnie zapisane dane: {{ stale }}.</div>
            }
            <div #chartHost class="h-[340px] w-full sm:h-[430px]" aria-label="Interaktywny wykres inwestycyjny"></div>
            @if (!inv.marketLoading() && !(inv.market()?.series?.length) && inv.market()?.errors?.length) {
              <div class="-mt-3 rounded-lg border border-white/5 bg-surface-900/40 px-3 py-2 text-sm text-slate-400">Nie ma danych do narysowania. {{ hasSymbolError() ? 'Wyszukaj ticker, wybierz notowanie z właściwej giełdy lub dodaj poprawny symbol ręcznie.' : 'Spróbuj ponownie za chwilę przyciskiem „Odśwież”.' }}</div>
            }
            @if (hoverDetails(); as hover) {
              <div class="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-surface-900/50 px-3 py-2 text-xs">
                <strong class="text-slate-400">{{ hover.date }}</strong>
                @for (value of hover.values; track value.symbol) {
                  <span><i class="mr-1 inline-block h-2 w-2 rounded-full" [style.background]="value.color"></i>{{ value.symbol }} <strong>{{ value.value | number: '1.2-4' }}{{ prefs().normalized ? '' : ' ' + value.currency }}</strong></span>
                }
              </div>
            }
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>{{ sourceLabels() }}</span><span>Notowania opóźnione / dzienne · TradingView Lightweight Charts</span>
            </div>

            @if (activePreset() === 'gem') {
              <section class="border-t border-white/5 pt-4">
                <div class="mb-3 flex flex-wrap items-end justify-between gap-3">
                  <div><h2 class="font-medium">Ranking momentum 12m–1m</h2><p class="mt-1 text-xs text-slate-500">Domyślnie od pierwszego dnia miesiąca sprzed 12 miesięcy do pierwszego dnia poprzedniego miesiąca.</p></div>
                  <div class="flex flex-wrap gap-2 text-xs">
                    <label class="text-slate-400">Od <input type="date" class="lo-input ml-1 w-36 py-1.5" [ngModel]="momentumFrom()" (ngModelChange)="momentumFrom.set($event)" /></label>
                    <label class="text-slate-400">Do <input type="date" class="lo-input ml-1 w-36 py-1.5" [ngModel]="momentumTo()" (ngModelChange)="momentumTo.set($event)" /></label>
                    <button class="lo-btn-ghost" (click)="resetMomentumWindow()">Domyślne</button>
                  </div>
                </div>
                @if (gemRanking().length) {
                  <div class="overflow-x-auto"><table class="w-full text-sm">
                    <thead class="text-left text-[11px] uppercase text-slate-500"><tr><th class="py-2">#</th><th>ETF</th><th>Mam teraz</th><th>Okres danych</th><th class="text-right">Momentum</th></tr></thead>
                    <tbody>@for (row of gemRanking(); track row.symbol; let i = $index) {
                      <tr class="border-t border-white/5"><td class="py-2 text-slate-500">{{ i + 1 }}</td><td class="font-medium">{{ row.symbol }}</td>
                        <td>@if (inStrategy(row.symbol)) {
                          <label class="inline-flex min-h-8 min-w-8 cursor-pointer items-center"><input type="radio" name="gem-holding" class="h-4 w-4 accent-sky-500" [checked]="prefs().gemHolding === row.symbol" (change)="inv.updatePreferences({ gemHolding: row.symbol })" [attr.aria-label]="'Mam teraz ' + row.symbol" /></label>
                        } @else { <span class="text-xs text-slate-500">poza strategią</span> }</td>
                        <td class="text-xs text-slate-500">{{ row.from }} → {{ row.to }}</td><td class="text-right font-medium" [class.text-emerald-400]="row.return >= 0" [class.text-rose-400]="row.return < 0">{{ row.return | percent: '1.2-2' }}</td></tr>
                    }</tbody>
                  </table></div>
                }
                @if (rotation(); as decision) {
                  <div class="mt-3 rounded-lg border px-3 py-2 text-sm" role="status"
                    [class]="decision.kind === 'rotate' ? 'border-amber-900/40 bg-amber-950/20 text-amber-200' : decision.kind === 'hold' ? 'border-emerald-900/40 bg-emerald-950/20 text-emerald-300' : 'border-surface-700 text-slate-400'">
                    @switch (decision.kind) {
                      @case ('rotate') { <strong>Rotacja:</strong> sprzedaj {{ decision.holding }} i kup {{ decision.leader }}. }
                      @case ('hold') { <strong>Bez zmian:</strong> trzymaj {{ decision.leader }}, nadal prowadzi. }
                      @case ('no-holding') { Prowadzi <strong>{{ decision.leader }}</strong>. Zaznacz w tabeli ETF, który masz teraz, aby zobaczyć decyzję. }
                      @case ('incomplete') { Decyzja wymaga wszystkich ETF-ów strategii. Brakuje danych: <strong>{{ decision.missing.join(', ') }}</strong>. {{ incompleteHint(decision.missing) }} }
                    }
                    @if (decision.kind !== 'incomplete' && !isDefaultMomentumWindow()) { <span class="block text-xs text-slate-400">Liczone dla wybranych przez Ciebie dat, a nie domyślnego okna 12m–1m.</span> }
                  </div>
                }
              </section>
            }

            @if (analysisRows().length) {
              <section class="border-t border-white/5 pt-4">
                <h2 class="mb-2 font-medium">Podsumowanie serii</h2>
                <div class="overflow-x-auto"><table class="w-full text-xs">
                  <thead class="text-left uppercase text-slate-500"><tr><th class="py-2">Aktywo</th><th>Ostatnia cena</th><th>Waluta / jednostka</th><th class="text-right">Zmiana zakresu</th><th class="text-right">Max drawdown</th></tr></thead>
                  <tbody>@for (row of analysisRows(); track row.symbol; let i = $index) {
                    <tr class="border-t border-white/5"><td class="py-2"><span class="mr-2 inline-block h-2 w-2 rounded-full" [style.background]="colorFor(row.symbol, i)"></span>{{ row.symbol }}</td><td>{{ row.last | number: '1.2-4' }}</td><td class="text-slate-500">{{ row.currency }}{{ row.unit ? ' · ' + row.unit : '' }}</td><td class="text-right" [class.text-emerald-400]="row.change >= 0" [class.text-rose-400]="row.change < 0">{{ row.change | percent: '1.2-2' }}</td><td class="text-right text-slate-400">{{ row.drawdown | percent: '1.2-2' }}</td></tr>
                  }</tbody>
                </table></div>
              </section>
            }
          </div>
        }
      </section>
      <section class="lo-card mt-4 p-5">
        <h2 class="font-medium">Sprawdź oferty monet i sztabek złota</h2>
        <p class="mt-1 text-xs text-slate-500">Wyszukaj produkty według maksymalnej ceny i opcjonalnego limitu premii.</p>
        <div class="mt-3 flex flex-wrap items-end gap-3">
          <label class="text-sm"><span class="block text-xs text-slate-500">Max cena (PLN)</span><input type="number" min="1" class="lo-input mt-1 w-36" [(ngModel)]="amount" /></label>
          <label class="text-sm"><span class="block text-xs text-slate-500">Max premia % (opcjonalnie)</span><input type="number" step="0.1" class="lo-input mt-1 w-44" [(ngModel)]="premium" placeholder="np. 9" /></label>
          <button class="lo-btn" [disabled]="inv.goldChecking() || !amount" (click)="inv.checkGold(amount, premium)">{{ inv.goldChecking() ? 'Szukam…' : 'Sprawdź' }}</button>
        </div>
        @if (inv.goldError(); as error) { <p class="mt-3 rounded-lg border border-amber-900/40 bg-amber-950/20 p-3 text-sm text-amber-200" role="alert">{{ error }}</p> }
        @if (inv.goldCheck(); as r) {
          <div class="mt-4">
            <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{{ r.count }} pozycji | SPOT NBP: <strong>{{ r.spotPlnPerGram !== null ? (r.spotPlnPerGram | number: '1.2-2') + ' zł/g' : 'n/d' }}</strong></span>
              @if (r.count > 0) { <button class="lo-btn-ghost text-xs" (click)="downloadJson(r)">Pobierz pełny JSON</button> }
            </div>
            @if (r.count > 0) {
              <div class="mt-3 overflow-x-auto"><table class="w-full text-sm">
                <thead class="text-xs uppercase text-slate-500"><tr><th class="py-1 text-left">Produkt</th><th class="text-right">Waga</th><th class="text-right">Cena</th><th class="text-right">Premia</th><th class="text-left">Dealer</th></tr></thead>
                <tbody>@for (o of r.offers.slice(0, 12); track o.numiUrl) {
                  <tr class="border-t border-surface-800"><td class="py-2"><a class="text-sky-400 hover:underline" [href]="o.dealerUrl ?? o.numiUrl" target="_blank" rel="noopener">{{ o.title }}</a></td><td class="text-right text-slate-400">{{ o.grams !== null ? (o.grams | number: '1.0-2') + ' g' : '?' }}</td><td class="text-right">{{ o.price | number: '1.2-2' }} zł</td><td class="text-right text-amber-300">+{{ o.overSpot | number: '1.2-2' }}%</td><td class="text-slate-400">{{ o.dealer ?? '-' }}</td></tr>
                }</tbody>
              </table></div>
              @if (r.partial) { <p class="mt-2 text-xs text-amber-200">Lista jest niepełna: część ofert z wyższą premią się nie wczytała.</p> }
              @if (r.count > 12) { <p class="mt-2 text-xs text-slate-500">Pokazano 12 z {{ r.count }} ofert. Pełna lista jest w pliku JSON.</p> }
              <div class="mt-4 border-t border-surface-800 pt-4">
                <button class="lo-btn" [disabled]="inv.goldAnalyzing()" (click)="inv.analyzeGold(r)">{{ inv.goldAnalyzing() ? 'Analizuję…' : 'Zapytaj Gemini o okazję' }}</button>
                @if (inv.goldAnalyzing()) { <p class="mt-3 text-xs text-slate-500">Gemini analizuje {{ r.count }} ofert...</p> }
                @if (inv.goldAnalysis(); as analysis) { <div class="mt-3 rounded-lg bg-surface-800/70 p-4 text-sm leading-relaxed text-slate-200" style="white-space: pre-wrap"><p class="mb-3 text-[11px] font-medium uppercase tracking-wide text-slate-500">Analiza Gemini</p>{{ analysis.analysis }}</div> }
              </div>
            } @else { <p class="mt-3 text-sm text-slate-500">Brak wyników dla podanych kryteriów.</p> }
          </div>
        }
      </section>
      <p class="mt-3 text-[11px] leading-5 text-slate-600">Dane do prywatnego monitoringu, mogą być opóźnione i zależą od dostępności dostawców. Źródło i waluta są widoczne pod wykresem.</p>
    </main>
  `,
})
export class InvestmentsComponent implements OnInit, OnDestroy {
  readonly inv = inject(InvestmentsService);
  readonly ranges = RANGES;
  readonly presets: Array<{ value: InvestmentPreset; label: string }> = [
    { value: 'gold', label: 'Złoto' }, { value: 'long-term', label: 'Długoterminowy' },
    { value: 'gem', label: 'GEM' }, { value: 'portfolios', label: 'Portfele' },
  ];
  readonly customFrom = signal('');
  readonly customTo = signal('');
  readonly momentumFrom = signal('');
  readonly momentumTo = signal('');
  readonly tickerMessage = signal<string | null>(null);
  amount = 700;
  premium: number | null = null;
  readonly hoverDetails = signal<{ date: string; values: Array<{ symbol: string; value: number; currency: string; color: string }> } | null>(null);
  readonly prefs = this.inv.preferences;
  readonly activePreset = () => this.prefs().activePreset;
  query = '';

  /** Present only while a chart preset is shown; the portfolios view has no chart. */
  private readonly chartHost = viewChild<ElementRef<HTMLDivElement>>('chartHost');
  private chart: IChartApi | null = null;
  private resizeObserver?: ResizeObserver;
  private activeSeries: Array<ISeriesApi<'Line'> | ISeriesApi<'Candlestick'>> = [];
  private renderedSeries: Array<{ symbol: string; currency: string; color: string; series: ISeriesApi<'Line'> | ISeriesApi<'Candlestick'> }> = [];
  private crosshairHandler?: (param: MouseEventParams<Time>) => void;

  constructor() {
    // The chart follows its host element, whichever way the preset was changed.
    effect(() => {
      const host = this.chartHost()?.nativeElement;
      untracked(() => {
        this.destroyChart();
        if (host) this.initChart(host);
      });
    });
    // renderChart() writes signals, which effects reject unless the call is untracked.
    effect(() => {
      this.inv.market();
      this.prefs();
      untracked(() => this.renderChart());
    });
  }

  ngOnInit(): void {
    this.setDefaultMomentumDates();
    this.inv.loadPreferences();
  }

  ngOnDestroy(): void { this.destroyChart(); }

  selectPreset(preset: InvestmentPreset): void {
    const range = preset === 'gem' && ['1m', '3m', '6m', '1y'].includes(this.prefs().range) ? '3y' as InvestmentRange : this.prefs().range;
    this.inv.updatePreferences({ activePreset: preset, range });
    this.setDefaultMomentumDates();
    if (preset !== 'portfolios') this.inv.loadSeries();
    else this.inv.loadMyfund();
  }

  setRange(range: InvestmentRange): void {
    this.customFrom.set(''); this.customTo.set('');
    this.inv.setRange(range);
  }

  applyCustomRange(): void {
    const from = this.customFrom() || this.prefs().customFrom || ''; const to = this.customTo() || this.prefs().customTo || '';
    if (!from || !to || from > to) return;
    this.inv.updatePreferences({ customFrom: from, customTo: to });
    if (this.activePreset() === 'gem') { this.momentumFrom.set(from); this.momentumTo.set(to); }
    this.inv.loadSeries();
  }

  setDisplay(patch: { normalized?: boolean; showSma20?: boolean; showSma50?: boolean; chartType?: 'line' | 'candlestick' }): void {
    this.inv.updatePreferences(patch);
  }

  searchSymbols(): void { this.tickerMessage.set(null); this.inv.search(this.query); }
  chooseResult(symbol: string): void { this.addTicker(symbol); }
  addRawTicker(): void { this.addTicker(this.query); }
  private addTicker(value: string): void {
    const symbol = value.trim().toUpperCase();
    if (!symbol) return;
    if (!/^[A-Z0-9^=._-]{1,24}$/.test(symbol)) {
      this.tickerMessage.set('Nieprawidlowy symbol. Uzyj do 24 liter, cyfr lub znakow . _ - ^ =.');
      return;
    }
    if (this.selectedSymbols().includes(symbol)) {
      this.tickerMessage.set(`${symbol} jest juz na wykresie.`);
      return;
    }
    if (this.selectedSymbols().length >= 15) {
      this.tickerMessage.set('Mozesz porownac maksymalnie 15 aktywow naraz.');
      return;
    }
    this.inv.addSymbol(symbol);
    this.query = '';
    this.inv.searchResults.set([]);
    this.inv.searchCompleted.set(false);
    this.tickerMessage.set(`${symbol} dodano. Jesli brak danych, sprawdz oznaczenie gieldy.`);
  }
  reload(): void { if (this.activePreset() === 'portfolios') this.inv.loadMyfund(); else this.inv.loadSeries(); }

  selectedSymbols(): string[] { return this.prefs().selectedSymbols[this.activePreset()]; }
  portfolioValues(): MyfundPortfolioValue[] { return this.inv.myfundSummary()?.portfolios ?? []; }
  portfolioErrors(): string { return (this.inv.myfundSummary()?.errors ?? []).map((item) => `${item.name} (${this.portfolioErrorLabel(item.error)})`).join(', '); }
  missingSecrets(): string { return (this.inv.myfundSummary()?.missingSecrets ?? []).join(', '); }
  private portfolioErrorLabel(error: string): string {
    if (error === 'portfolio_not_found') return 'nie ma takiego portfela, sprawdź nazwę w MYFUND_PORTFOLIOS';
    if (error === 'myfund_api_error') return 'myfund odrzucił zapytanie, sprawdź klucz API';
    if (error === 'invalid_portfolio_response') return 'niepełna odpowiedź myfund';
    return 'myfund chwilowo nie odpowiada';
  }
  latestAsOf(): string { return this.portfolioValues().map((item) => item.asOf).sort().at(-1) ?? ''; }
  saveLabel(): string { return this.inv.saveStatus() === 'saved' ? 'Zapisano' : this.inv.saveStatus() === 'saving' ? 'Zapisuję…' : 'Zapis lokalny'; }
  portfolioTotal(): number | null {
    const portfolios = this.portfolioValues();
    if (new Set(portfolios.map((item) => item.currency)).size <= 1) return portfolios.reduce((sum, item) => sum + item.value, 0);
    if (portfolios.every((item) => item.valuePln != null)) return portfolios.reduce((sum, item) => sum + item.valuePln!, 0);
    return null;
  }
  portfolioCurrency(): string {
    const portfolios = this.portfolioValues();
    const currencies = new Set(portfolios.map((portfolio) => portfolio.currency));
    return currencies.size === 1 ? [...currencies][0] : portfolios.length && portfolios.every((item) => item.valuePln != null) ? 'PLN' : 'różne waluty';
  }
  colorFor(symbol: string, index = 0): string {
    const symbols = this.selectedSymbols();
    const i = symbols.indexOf(symbol);
    return COLORS[(i >= 0 ? i : index) % COLORS.length];
  }
  sourceLabels(): string {
    const sources = [...new Set((this.inv.market()?.series ?? []).map((series) => `${series.source} · ${series.unit ?? series.currency}`))];
    return sources.join('  |  ') || 'Brak załadowanych serii';
  }
  errorLabels(): string {
    const labels: Record<string, string> = {
      invalid_symbol: 'nieprawidłowy symbol', http_404: 'nie ma takiego symbolu', yahoo_no_data: 'brak notowań dla tego symbolu',
      no_data_for_range: 'brak notowań w wybranym okresie', market_data_unavailable: 'dostawca notowań jest chwilowo niedostępny',
      http_429: 'dostawca chwilowo odrzuca zapytania',
      http_401: 'dostawca odrzucił zapytanie',
      http_403: 'dostawca chwilowo blokuje dostęp do notowań',
    };
    return (this.inv.market()?.errors ?? []).map((error) => `${error.symbol}: ${labels[error.error] ?? 'nie udało się pobrać notowań'}`).join(', ');
  }
  /** Whether any failure can be fixed by correcting the ticker (as opposed to a provider outage). */
  hasSymbolError(): boolean {
    return (this.inv.market()?.errors ?? []).some((error) => ['invalid_symbol', 'http_404', 'yahoo_no_data'].includes(error.error));
  }
  staleLabels(): string {
    return (this.inv.market()?.series ?? []).filter((series) => this.inv.market()?.stale?.includes(series.symbol)).map((series) => `${series.symbol} (do ${series.points.at(-1)!.date})`).join(', ');
  }

  analysisRows(): Array<{ symbol: string; currency: string; unit?: string; last: number; change: number; drawdown: number }> {
    return (this.inv.market()?.series ?? []).map((series) => {
      const points = series.points;
      const first = points[0]; const latest = points.at(-1)!;
      const firstValue = first.adjustedClose ?? first.close;
      let peak = 0;
      let minDrawdown = 0;
      for (const point of points) {
        const price = point.adjustedClose ?? point.close;
        peak = Math.max(peak, price);
        if (peak > 0) minDrawdown = Math.min(minDrawdown, price / peak - 1);
      }
      return { symbol: series.symbol, currency: series.currency, unit: series.unit, last: latest.close, change: firstValue > 0 ? ((latest.adjustedClose ?? latest.close) / firstValue) - 1 : 0, drawdown: minDrawdown };
    }).filter((row) => Number.isFinite(row.last));
  }

  gemRanking(): MomentumRow[] {
    return momentumRanking(this.inv.market()?.series ?? [], this.momentumFrom(), this.momentumTo());
  }

  inStrategy(symbol: string): boolean { return GEM_STRATEGY_SYMBOLS.includes(symbol); }

  /** Nothing until quotes have loaded, so that a decision never flashes up from partial data. */
  rotation(): GemDecision | null {
    return this.inv.market() && !this.inv.marketLoading() ? gemDecision(this.gemRanking(), this.prefs().gemHolding) : null;
  }

  incompleteHint(missing: string[]): string {
    const removed = missing.filter((symbol) => !this.selectedSymbols().includes(symbol));
    if (removed.length) return `Dodaj do wykresu: ${removed.join(', ')}.`;
    if (this.inv.market()?.errors.some((error) => missing.includes(error.symbol))) return 'Spróbuj ponownie przyciskiem „Odśwież”.';
    return 'Zakres wykresu nie obejmuje dat rankingu, wybierz „3 lata”.';
  }

  isDefaultMomentumWindow(): boolean {
    const { from, to } = this.defaultMomentumWindow();
    return this.momentumFrom() === from && this.momentumTo() === to;
  }

  resetMomentumWindow(): void { this.setDefaultMomentumDates(); }

  downloadCsv(): void {
    const series = this.inv.market()?.series ?? [];
    if (!series.length) return;
    const dates = [...new Set(series.flatMap((item) => item.points.map((point) => point.date)))].sort();
    const rows = [['date', ...series.map((item) => item.symbol)].join(',')];
    for (const date of dates) rows.push([date, ...series.map((item) => item.points.find((point) => point.date === date)?.adjustedClose ?? item.points.find((point) => point.date === date)?.close ?? '')].join(','));
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'life-os-investments.csv'; link.click(); URL.revokeObjectURL(link.href);
  }

  downloadJson(result: GoldCheckResult): void {
    const blob = new Blob([JSON.stringify(result.offers, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `gold_${result.maxPrice}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  private destroyChart(): void {
    this.resizeObserver?.disconnect();
    this.chart?.remove();
    this.chart = null;
    this.activeSeries = [];
    this.renderedSeries = [];
    this.crosshairHandler = undefined;
  }

  private initChart(host: HTMLDivElement): void {
    this.chart = createChart(host, {
      width: host.clientWidth,
      height: host.clientHeight,
      layout: { background: { color: 'transparent' }, textColor: '#94a3b8', attributionLogo: true },
      grid: { vertLines: { color: 'rgba(148,163,184,0.07)' }, horzLines: { color: 'rgba(148,163,184,0.07)' } },
      rightPriceScale: { borderColor: 'rgba(148,163,184,0.15)' },
      timeScale: { borderColor: 'rgba(148,163,184,0.15)', timeVisible: false, rightOffset: 4 },
      crosshair: { vertLine: { color: 'rgba(148,163,184,0.4)' }, horzLine: { color: 'rgba(148,163,184,0.4)' } },
    });
    this.resizeObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && this.chart) this.chart.applyOptions({ width });
    });
    this.resizeObserver.observe(host);
    this.renderChart();
  }

  private renderChart(): void {
    if (!this.chart) return;
    this.clearChart();
    const seriesList = this.inv.market()?.series ?? [];
    const prefs = this.prefs();
    if (!seriesList.length) { this.chart.timeScale().fitContent(); return; }
    for (const [index, item] of seriesList.entries()) {
      const candleMode = prefs.chartType === 'candlestick' && seriesList.length === 1 && !prefs.normalized && item.points.every((point) => point.open != null && point.high != null && point.low != null);
      if (candleMode) {
        const candle = this.chart.addSeries(CandlestickSeries, {
          upColor: '#34d399', downColor: '#fb7185', borderVisible: false,
          wickUpColor: '#34d399', wickDownColor: '#fb7185',
        });
        candle.setData(item.points.map((point) => ({ time: point.date as Time, open: point.open!, high: point.high!, low: point.low!, close: point.close })));
        this.activeSeries.push(candle);
        this.renderedSeries.push({ symbol: item.symbol, currency: item.currency, color: COLORS[index % COLORS.length], series: candle });
        continue;
      }
      const sourceValues = item.points.map((point) => point.adjustedClose ?? point.close);
      const base = sourceValues[0] || 1;
      const chartSeries = this.chart.addSeries(LineSeries, { color: COLORS[index % COLORS.length], lineWidth: 2, priceLineVisible: true, lastValueVisible: true });
      chartSeries.setData(item.points.map((point, i) => ({ time: point.date as Time, value: prefs.normalized ? (sourceValues[i] / base) * 100 : sourceValues[i] })));
      this.activeSeries.push(chartSeries);
      this.renderedSeries.push({ symbol: item.symbol, currency: item.currency, color: COLORS[index % COLORS.length], series: chartSeries });
      if (index === 0 && !prefs.normalized) {
        if (prefs.showSma20) this.addSma(item, 20, '#facc15');
        if (prefs.showSma50) this.addSma(item, 50, '#f472b6');
      }
    }
    this.crosshairHandler = (param) => {
      if (!param.time) { this.hoverDetails.set(null); return; }
      const date = this.formatChartTime(param.time);
      const values = this.renderedSeries.flatMap((entry) => {
        const row = param.seriesData.get(entry.series) as { value?: number; close?: number } | undefined;
        const value = row?.value ?? row?.close;
        return value == null ? [] : [{ symbol: entry.symbol, value, currency: entry.currency, color: entry.color }];
      });
      this.hoverDetails.set(values.length ? { date, values } : null);
    };
    this.chart.subscribeCrosshairMove(this.crosshairHandler);
    this.chart.timeScale().fitContent();
  }

  private addSma(item: MarketChartSeries, period: number, color: string): void {
    const line = this.chart!.addSeries(LineSeries, { color, lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    const values = item.points.map((point) => point.adjustedClose ?? point.close);
    const data = item.points.flatMap((point, index) => index < period - 1 ? [] : [{ time: point.date as Time, value: values.slice(index - period + 1, index + 1).reduce((sum, value) => sum + value, 0) / period }]);
    line.setData(data);
    this.activeSeries.push(line);
  }

  private clearChart(): void {
    if (!this.chart) return;
    if (this.crosshairHandler) this.chart.unsubscribeCrosshairMove(this.crosshairHandler);
    this.crosshairHandler = undefined;
    this.renderedSeries = [];
    this.hoverDetails.set(null);
    for (const series of this.activeSeries) this.chart.removeSeries(series);
    this.activeSeries = [];
  }

  private formatChartTime(time: Time): string {
    if (typeof time === 'string') return time;
    if (typeof time === 'number') return new Date(time * 1000).toISOString().slice(0, 10);
    return `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}`;
  }

  private defaultMomentumWindow(): { from: string; to: string } {
    const firstOfMonth = (monthsAgo: number) => {
      const now = new Date();
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1)).toISOString().slice(0, 10);
    };
    return { from: firstOfMonth(12), to: firstOfMonth(1) };
  }

  private setDefaultMomentumDates(): void {
    const { from, to } = this.defaultMomentumWindow();
    this.momentumFrom.set(from);
    this.momentumTo.set(to);
  }
}
