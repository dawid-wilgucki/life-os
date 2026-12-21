import { DecimalPipe, PercentPipe } from '@angular/common';
import { Component, Input } from '@angular/core';
import type { MyfundPortfolioValue } from '@life-os/shared-types';

const COLORS = ['#38bdf8', '#a78bfa', '#fbbf24', '#34d399', '#fb7185', '#2dd4bf', '#f472b6', '#60a5fa', '#c084fc', '#a3e635'];

@Component({
  selector: 'app-portfolio-allocation',
  standalone: true,
  imports: [DecimalPipe, PercentPipe],
  template: `
    @if (portfolios.length && mixedCurrencies()) {
      <div class="rounded-xl border border-amber-900/40 bg-amber-950/20 p-4 text-sm text-amber-200">
        Wartości są w różnych walutach. Wykres udziałów pojawi się po przeliczeniu ich na wspólną walutę.
      </div>
    } @else if (portfolios.length) {
      <div class="grid gap-5 sm:grid-cols-[minmax(190px,240px)_1fr] sm:items-center">
        <div class="mx-auto aspect-square w-full max-w-[230px] rounded-full" [style.background]="pieBackground()" role="img" [attr.aria-label]="'Udział ' + portfolios.length + ' portfeli'">
          <div class="m-[18%] flex aspect-square flex-col items-center justify-center rounded-full bg-surface-900 text-center shadow-inner">
            <span class="text-[10px] uppercase tracking-wide text-slate-500">Wartość razem</span>
            <strong class="mt-1 text-lg text-slate-100">{{ total() | number: '1.0-0' }}</strong>
            <span class="text-xs text-slate-500">{{ commonCurrency() }}</span>
          </div>
        </div>
        <ul class="space-y-2">
          @for (portfolio of portfolios; track portfolio.name; let i = $index) {
            <li class="flex items-center justify-between gap-3 rounded-lg bg-surface-900/50 px-3 py-2 text-sm">
              <span class="flex min-w-0 items-center gap-2"><i class="h-2.5 w-2.5 shrink-0 rounded-full" [style.background]="COLORS[i % COLORS.length]"></i><span class="truncate">{{ portfolio.name }}</span></span>
              <span class="shrink-0 text-right"><strong>{{ portfolio.value | number: '1.2-2' }} {{ portfolio.currency }}</strong><small class="ml-2 text-slate-500">{{ share(portfolio) | percent: '1.0-1' }}</small></span>
            </li>
          }
        </ul>
      </div>
    } @else {
      <div class="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-surface-700 bg-surface-900/30 p-5 text-center">
        <span class="text-4xl text-slate-600">◔</span>
        <p class="mt-3 font-medium text-slate-300">Udział procentowy portfeli</p>
        <p class="mt-1 max-w-sm text-sm text-slate-500">Wykres kołowy pokaże udział każdego portfela, gdy skonfigurujemy dostęp do myfund.</p>
      </div>
    }
  `,
})
export class PortfolioAllocationComponent {
  @Input() portfolios: MyfundPortfolioValue[] = [];
  readonly COLORS = COLORS;

  total(): number {
    return new Set(this.portfolios.map((item) => item.currency)).size > 1
      ? this.portfolios.reduce((sum, item) => sum + (item.valuePln ?? 0), 0)
      : this.portfolios.reduce((sum, item) => sum + item.value, 0);
  }
  mixedCurrencies(): boolean {
    return new Set(this.portfolios.map((item) => item.currency)).size > 1 && this.portfolios.some((item) => item.valuePln == null);
  }
  commonCurrency(): string {
    const currencies = new Set(this.portfolios.map((item) => item.currency));
    return currencies.size === 1 ? [...currencies][0] : this.portfolios.every((item) => item.valuePln != null) ? 'PLN' : 'różne waluty';
  }
  share(portfolio: MyfundPortfolioValue): number { return this.total() > 0 ? (this.commonCurrency() === 'PLN' ? (portfolio.valuePln ?? portfolio.value) : portfolio.value) / this.total() : 0; }
  pieBackground(): string {
    const total = this.total();
    let start = 0;
    const stops = this.portfolios.map((portfolio, index) => {
      const value = this.commonCurrency() === 'PLN' ? (portfolio.valuePln ?? portfolio.value) : portfolio.value;
      const end = start + (total > 0 ? value / total : 0) * 100;
      const stop = `${COLORS[index % COLORS.length]} ${start}% ${end}%`;
      start = end;
      return stop;
    });
    return `conic-gradient(${stops.join(', ')})`;
  }
}
