import { Injectable, inject, signal } from '@angular/core';
import type {
  GoldAnalysisResult,
  GoldCheckResult,
  InvestmentChartPreferences,
  InvestmentPreset,
  InvestmentRange,
  MarketChartResponse,
  MyfundPortfolioSummary,
  MarketSymbolSearchResult,
} from '@life-os/shared-types';
import { finalize } from 'rxjs';
import { ApiService } from '../../core/api.service';

const STORAGE_KEY = 'life-os-investment-chart-preferences-v1';

export const DEFAULT_CHART_PREFERENCES: InvestmentChartPreferences = {
  activePreset: 'gold',
  range: '1y',
  chartType: 'line',
  normalized: false,
  showSma20: false,
  showSma50: false,
  selectedSymbols: {
    gold: ['GOLD_PLN'],
    'long-term': ['IUSQ.DE'],
    gem: ['IWDA.L', 'CNDX.L', 'EIMI.L', 'CBU0.L', 'IB01.L'],
    portfolios: [],
  },
};

@Injectable({ providedIn: 'root' })
export class InvestmentsService {
  private api = inject(ApiService);

  readonly preferences = signal<InvestmentChartPreferences>(this.readLocal());
  readonly market = signal<MarketChartResponse | null>(null);
  readonly marketLoading = signal(false);
  readonly goldCheck = signal<GoldCheckResult | null>(null);
  readonly goldChecking = signal(false);
  readonly goldAnalysis = signal<GoldAnalysisResult | null>(null);
  readonly goldAnalyzing = signal(false);
  readonly searchResults = signal<MarketSymbolSearchResult[]>([]);
  readonly searchLoading = signal(false);
  readonly searchCompleted = signal(false);
  readonly searchError = signal<string | null>(null);
  readonly saveStatus = signal<'saved' | 'saving' | 'local'>('local');
  readonly myfundSummary = signal<MyfundPortfolioSummary | null>(null);
  readonly myfundLoading = signal(false);

  loadPreferences(): void {
    this.api.get<InvestmentChartPreferences>('/api/investments/chart-preferences').subscribe({
      next: (value) => {
        const loaded = value.activePreset === 'gem' && ['1m', '3m', '6m', '1y'].includes(value.range)
          ? { ...value, range: '3y' as InvestmentRange }
          : value;
        this.preferences.set(loaded);
        this.writeLocal(loaded);
        this.saveStatus.set('saved');
        if (loaded.activePreset !== 'portfolios') this.loadSeries();
        else this.loadMyfund();
      },
      error: () => this.saveStatus.set('local'),
    });
  }

  savePreferences(): void {
    const value = this.preferences();
    this.writeLocal(value);
    this.saveStatus.set('saving');
    this.api.put<InvestmentChartPreferences>('/api/investments/chart-preferences', value).subscribe({
      next: (saved) => {
        this.preferences.set(saved);
        this.writeLocal(saved);
        this.saveStatus.set('saved');
      },
      error: () => this.saveStatus.set('local'),
    });
  }

  updatePreferences(patch: Partial<InvestmentChartPreferences>): void {
    this.preferences.update((current) => ({ ...current, ...patch }));
    this.savePreferences();
  }

  setPreset(preset: InvestmentPreset): void {
    this.preferences.update((current) => ({ ...current, activePreset: preset }));
    this.savePreferences();
  }

  setRange(range: InvestmentRange): void {
    this.updatePreferences({ range, customFrom: undefined, customTo: undefined });
    this.loadSeries();
  }

  loadSeries(): void {
    const prefs = this.preferences();
    const symbols = prefs.selectedSymbols[prefs.activePreset];
    if (!symbols.length) {
      this.market.set({ series: [], errors: [] });
      return;
    }
    this.marketLoading.set(true);
    this.api.get<MarketChartResponse>('/api/investments/market/series', {
      symbols: symbols.join(','),
      range: prefs.range,
      ...(prefs.customFrom ? { from: prefs.customFrom } : {}),
      ...(prefs.customTo ? { to: prefs.customTo } : {}),
    }).pipe(finalize(() => this.marketLoading.set(false))).subscribe({
      next: (value) => this.market.set(value),
      error: (error) => {
        const body = error?.error as { errors?: MarketChartResponse['errors']; error?: string } | undefined;
        this.market.set({ series: [], errors: body?.errors ?? symbols.map((symbol) => ({ symbol, error: body?.error ?? 'market_data_unavailable' })) });
      },
    });
  }

  loadMyfund(): void {
    this.myfundLoading.set(true);
    this.api.get<MyfundPortfolioSummary>('/api/investments/myfund/summary')
      .pipe(finalize(() => this.myfundLoading.set(false)))
      .subscribe({
        next: (summary) => this.myfundSummary.set(summary),
        error: (error) => {
          const body = error?.error as MyfundPortfolioSummary | undefined;
          this.myfundSummary.set(body && typeof body.configured === 'boolean'
            ? body
            : { configured: false, portfolios: [], source: null, errors: [] });
        },
      });
  }

  checkGold(maxPrice: number, maxPremium: number | null): void {
    this.goldChecking.set(true);
    this.goldAnalysis.set(null);
    this.api.post<GoldCheckResult>('/api/investments/gold/check', { maxPrice, maxPremium })
      .pipe(finalize(() => this.goldChecking.set(false)))
      .subscribe({ next: (result) => this.goldCheck.set(result) });
  }

  analyzeGold(check: GoldCheckResult): void {
    this.goldAnalyzing.set(true);
    this.api.post<GoldAnalysisResult>('/api/investments/gold/analyze', {
      offers: check.offers,
      spotPlnPerGram: check.spotPlnPerGram,
    }).pipe(finalize(() => this.goldAnalyzing.set(false)))
      .subscribe({ next: (result) => this.goldAnalysis.set(result) });
  }

  search(query: string): void {
    if (!query.trim()) {
      this.searchResults.set([]);
      this.searchCompleted.set(false);
      this.searchError.set(null);
      return;
    }
    this.searchLoading.set(true);
    this.searchCompleted.set(false);
    this.searchError.set(null);
    this.api.get<{ results: MarketSymbolSearchResult[] }>('/api/investments/market/search', { q: query.trim() })
      .pipe(finalize(() => this.searchLoading.set(false))).subscribe({
      next: (value) => {
        this.searchResults.set(value.results);
        this.searchCompleted.set(true);
      },
      error: () => {
        this.searchResults.set([]);
        this.searchCompleted.set(true);
        this.searchError.set('Nie udało się połączyć z wyszukiwarką symboli. Możesz dodać ticker ręcznie.');
      },
    });
  }

  addSymbol(symbol: string): boolean {
    const normalized = symbol.trim().toUpperCase();
    if (!normalized || !/^[A-Z0-9^=._-]{1,24}$/.test(normalized)) return false;
    const prefs = this.preferences();
    const preset = prefs.activePreset;
    const current = prefs.selectedSymbols[preset];
    if (current.includes(normalized)) return true;
    if (current.length >= 15) return false;
    this.preferences.update((value) => ({
      ...value,
      selectedSymbols: { ...value.selectedSymbols, [preset]: [...current, normalized] },
    }));
    this.savePreferences();
    this.searchResults.set([]);
    this.searchCompleted.set(false);
    this.searchError.set(null);
    this.loadSeries();
    return true;
  }

  removeSymbol(symbol: string): void {
    const prefs = this.preferences();
    const preset = prefs.activePreset;
    this.preferences.update((value) => ({
      ...value,
      selectedSymbols: { ...value.selectedSymbols, [preset]: value.selectedSymbols[preset].filter((item) => item !== symbol) },
    }));
    this.savePreferences();
    this.loadSeries();
  }

  private readLocal(): InvestmentChartPreferences {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? { ...DEFAULT_CHART_PREFERENCES, ...JSON.parse(raw) } : DEFAULT_CHART_PREFERENCES;
    } catch {
      return DEFAULT_CHART_PREFERENCES;
    }
  }

  private writeLocal(value: InvestmentChartPreferences): void {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch { /* private browsing can disable storage */ }
  }
}
