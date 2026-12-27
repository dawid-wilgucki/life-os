import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import type { SolarHistory, SolarInverterData, SolarRange } from '@life-os/shared-types';
import { catchError, map, of, switchMap } from 'rxjs';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { SolarChartComponent } from './solar-chart.component';
import { COLORS, type SolarView, energyText, moveDay, number, periodName, periodOf, polishToday, toChart } from './solar-data';
import { SolarService } from './solar.service';

const REFRESH_MS = 5 * 60 * 1000;
const RING = 2 * Math.PI * 42;

const STATUS = {
  online: { text: '🟢 Online', css: 'text-emerald-400' },
  alarm: { text: '🟡 Alarm', css: 'text-amber-400' },
  offline: { text: '🔴 Offline', css: 'text-red-400' },
  unknown: { text: '⚪ Stan nieznany', css: 'text-slate-400' },
};

@Component({
  selector: 'app-solar',
  standalone: true,
  imports: [DatePipe, PageBackgroundComponent, SolarChartComponent],
  styles: [
    `
      .seg { @apply rounded-md px-3 py-1.5 text-sm text-slate-300 transition hover:text-white; }
      .seg.on { background: var(--page-accent); color: white; }
    `,
  ],
  template: `
    <app-page-background theme="solar" />
    <div class="relative mx-auto max-w-6xl p-4 sm:p-6">
      <header class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-2xl font-semibold">Fotowoltaika</h1>
          <p class="text-sm text-slate-400">Dane z Solarmana, odświeżane co 5 minut.</p>
        </div>
        <div class="flex gap-2">
          <button class="lo-btn-ghost border border-surface-700" (click)="refresh(true)">↻ Odśwież</button>
          <button
            class="lo-btn-ghost border border-surface-700"
            title="Loguje life-os do Solarmana od nowa. Przydaje się, gdy dane przestały przychodzić."
            [disabled]="svc.tokenRefreshing()"
            (click)="svc.refreshToken(reload)"
          >{{ svc.tokenRefreshing() ? '⏳ Odświeżanie…' : '🔑 Odśwież token' }}</button>
        </div>
      </header>

      @if (svc.failed()) {
        <div class="lo-card mb-4 p-4 text-sm text-amber-300" role="alert">
          Solarman nie odpowiada.
          {{ svc.current() ? 'Pokazuję ostatni odczyt.' : 'Spróbuj za chwilę albo użyj przycisku „Odśwież token”.' }}
        </div>
      }

      @if (svc.current(); as now) {
        <section class="lo-card mb-4 grid grid-cols-2 gap-4 p-5 sm:grid-cols-5" aria-label="Obie instalacje razem">
          @for (t of totals(); track t.label) {
            <div class="total">
              <div class="text-xs text-slate-400">{{ t.label }}</div>
              <div class="text-xl font-semibold text-slate-100">{{ t.value }}</div>
            </div>
          }
          @if (unread(); as names) {
            <p class="col-span-full text-xs text-amber-300">Suma bez: {{ names }} (brak odczytu).</p>
          }
        </section>

        <div class="grid gap-4 lg:grid-cols-2">
          @for (p of panels(); track p.inv.id) {
            <section class="panel lo-card min-w-0 p-5">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <h2 class="flex items-center gap-2 text-lg font-semibold">
                    <span class="h-2.5 w-2.5 shrink-0 rounded-full" [style.background]="p.color"></span>
                    <span class="truncate">{{ p.name }}</span>
                  </h2>
                  @if (p.inv.ok) {
                    <p class="text-xs text-slate-400">Odczyt: {{ p.inv.updatedAt | date: 'dd.MM.yyyy HH:mm' }}</p>
                  }
                </div>
                <span class="shrink-0 text-sm" [class]="p.status.css">{{ p.status.text }}</span>
              </div>

              <div class="mt-4 flex flex-wrap items-center gap-6">
                <div class="relative h-28 w-28 shrink-0" role="img" [attr.aria-label]="'Moc: ' + p.percent + ' mocy zainstalowanej'">
                  <svg viewBox="0 0 100 100" class="h-full w-full -rotate-90">
                    <circle cx="50" cy="50" r="42" fill="none" [attr.stroke]="p.color" stroke-opacity="0.2" stroke-width="8" />
                    @if (p.share > 0) {
                      <circle
                        cx="50" cy="50" r="42" fill="none" stroke-width="8" stroke-linecap="round"
                        [attr.stroke]="p.color"
                        [attr.stroke-dasharray]="p.share * ring + ' ' + ring"
                      />
                    }
                  </svg>
                  <div class="absolute inset-0 flex items-center justify-center font-semibold">{{ p.percent }}</div>
                </div>
                <dl class="grid flex-1 grid-cols-2 gap-x-4 gap-y-3 text-sm">
                  @for (s of p.stats; track s.label) {
                    <div>
                      <dt class="text-xs text-slate-400">{{ s.label }}</dt>
                      <dd class="font-semibold text-slate-100">{{ s.value }}</dd>
                    </div>
                  }
                </dl>
              </div>

              <h3 class="mb-1 mt-5 text-sm text-slate-300">Moc dzisiaj (kW)</h3>
              @if (p.chart) {
                <app-solar-chart [data]="p.chart" [height]="150" [label]="'Moc dzisiaj: ' + p.name" />
              } @else {
                <p class="flex h-[150px] items-center justify-center text-sm text-slate-500">
                  {{ todayFailed() ? 'Nie udało się wczytać wykresu.' : today() ? 'Brak odczytów z dzisiaj.' : 'Wczytuję…' }}
                </p>
              }
            </section>
          }
        </div>
      } @else if (!svc.failed()) {
        <div class="lo-card p-5 text-sm text-slate-400">Wczytuję dane z Solarmana…</div>
      }

      <section class="history lo-card mt-4 p-5">
        <h2 class="text-lg font-semibold">Produkcja</h2>
        <div class="mt-3 flex flex-wrap items-center gap-3">
          <div class="flex rounded-lg border border-surface-700 p-0.5" role="group" aria-label="Zakres">
            @for (r of ranges; track r.id) {
              <button class="seg" [class.on]="range() === r.id" [attr.aria-pressed]="range() === r.id" (click)="range.set(r.id)">{{ r.label }}</button>
            }
          </div>
          @if (range() !== 'total') {
            <div class="flex items-center gap-1">
              <button class="lo-btn-ghost" aria-label="Wcześniej" (click)="move(-1)">‹</button>
              <span class="min-w-[9rem] text-center text-sm text-slate-200">{{ title() }}</span>
              <button class="lo-btn-ghost" aria-label="Później" [disabled]="isNow()" (click)="move(1)">›</button>
              @if (!isNow()) {
                <button class="lo-btn-ghost" (click)="day.set(todayDate())">Teraz</button>
              }
            </div>
          }
          <div class="flex max-w-full flex-wrap rounded-lg border border-surface-700 p-0.5" role="group" aria-label="Instalacje">
            @for (v of views(); track v.id) {
              <button class="seg" [class.on]="view() === v.id" [attr.aria-pressed]="view() === v.id" (click)="view.set(v.id)">{{ v.label }}</button>
            }
          </div>
        </div>

        @if (shown(); as h) {
          <div class="transition-opacity" [class.opacity-40]="loading()">
            <ul class="legend mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
              @for (l of legend(); track l.name) {
                <li class="flex items-center gap-2">
                  <span class="h-2.5 w-2.5 rounded-sm" [style.background]="l.color"></span>
                  <span class="text-slate-400">{{ l.name }}</span>
                  <span class="font-semibold text-slate-100">{{ l.energy }}</span>
                </li>
              }
            </ul>
            @if (missing(); as names) {
              <p class="mt-2 text-xs text-amber-300">Nie udało się wczytać: {{ names }}.</p>
            }
            @if (hasData()) {
              <p class="mb-1 mt-3 text-xs text-slate-400">{{ h.range === 'day' ? 'Moc (kW)' : 'Energia (kWh)' }}</p>
              <app-solar-chart [data]="chart()!" [height]="280" [label]="'Produkcja: ' + title()" />
              <details class="mt-3 text-sm">
                <summary class="cursor-pointer text-slate-400">Pokaż liczby w tabeli</summary>
                <div class="mt-2 max-h-80 overflow-auto">
                  <table class="w-full text-left tabular-nums">
                    <thead class="text-xs text-slate-400">
                      <tr>
                        <th class="py-1 pr-4 font-medium">Kiedy</th>
                        @for (s of chart()!.series; track s.name) { <th class="py-1 pr-4 font-medium">{{ s.name }} ({{ chart()!.unit }})</th> }
                      </tr>
                    </thead>
                    <tbody>
                      @for (r of rows(); track r.name) {
                        <tr class="border-t border-surface-800">
                          <td class="py-1 pr-4 text-slate-300">{{ r.name }}</td>
                          @for (v of r.values; track $index) { <td class="py-1 pr-4">{{ v }}</td> }
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </details>
            } @else {
              <p class="py-16 text-center text-sm text-slate-500">Brak danych za ten okres.</p>
            }
          </div>
        } @else {
          <p class="py-16 text-center text-sm text-slate-500">
            @if (loading()) { Wczytuję… } @else {
              Nie udało się wczytać wykresu. <button class="lo-btn-ghost" (click)="tick.set(tick() + 1)">Spróbuj ponownie</button>
            }
          </p>
        }
      </section>
    </div>
  `,
})
export class SolarComponent implements OnInit, OnDestroy {
  svc = inject(SolarService);

  readonly ring = RING;
  readonly ranges: { id: SolarRange; label: string }[] = [
    { id: 'day', label: 'Dzień' },
    { id: 'month', label: 'Miesiąc' },
    { id: 'year', label: 'Rok' },
    { id: 'total', label: 'Lata' },
  ];

  todayDate = signal(polishToday());
  /** Today's power of both installations, and this year month by month. */
  today = signal<SolarHistory | null>(null);
  todayFailed = signal(false);
  year = signal<SolarHistory | null>(null);

  range = signal<SolarRange>('day');
  /** Any day of the period on the chart. */
  day = signal(this.todayDate());
  view = signal<SolarView>('both');
  tick = signal(0);
  shown = signal<SolarHistory | null>(null);
  loading = signal(true);

  private period = computed(() => ({ range: this.range(), date: periodOf(this.range(), this.day()), tick: this.tick() }));
  title = computed(() => periodName(this.range(), this.period().date));
  isNow = computed(() => this.period().date === periodOf(this.range(), this.todayDate()));

  /** Names given to the plants in Solarman. */
  private names = computed(() => {
    const series = (this.shown() ?? this.today())?.series ?? [];
    return new Map(series.map((s) => [s.id, s.name]));
  });
  private nameOf = (inv: SolarInverterData) => this.names().get(inv.id) ?? inv.label;

  views = computed(() => [
    { id: 'both', label: 'Osobno' },
    { id: 'sum', label: 'Łącznie' },
    ...[...this.names()].map(([id, label]) => ({ id, label })),
  ]);

  private produced(id: string): { month: number | null; year: number | null } {
    const s = this.year()?.series.find((x) => x.id === id && x.ok);
    const month = Number(this.todayDate().slice(5, 7));
    return s ? { month: s.points.find((p) => p.x === month)?.value ?? 0, year: s.energy } : { month: null, year: null };
  }

  panels = computed(() =>
    (this.svc.current()?.inverters ?? []).map((inv, i) => {
      const share = inv.powerNow / (inv.ratedKwp * 1000);
      const { month, year } = this.produced(inv.id);
      const today = this.today();
      const measured = today?.series.some((s) => s.id === inv.id && s.points.length);
      return {
        inv,
        name: this.nameOf(inv),
        color: COLORS[i % COLORS.length],
        status: inv.ok ? STATUS[inv.status] : { text: 'Brak odczytu', css: 'text-slate-400' },
        share: Math.min(1, share),
        percent: inv.ok ? `${number(share * 100, 1)}%` : '—',
        stats: [
          { label: 'Moc teraz', value: inv.ok ? `${number(inv.powerNow, 0)} W` : '—' },
          { label: 'Moc zainstalowana', value: `${number(inv.ratedKwp, 2)} kWp` },
          { label: 'Dziś', value: energyText(inv.ok ? inv.energyToday : null) },
          { label: 'W tym miesiącu', value: energyText(month) },
          { label: 'W tym roku', value: energyText(year) },
          { label: 'Całkowita', value: energyText(inv.ok ? inv.energyTotal : null) },
        ],
        chart: today && measured ? toChart(today, inv.id, this.todayDate()) : null,
      };
    }),
  );

  totals = computed(() => {
    const now = this.svc.current()!;
    const parts = now.inverters.map((inv) => this.produced(inv.id));
    const sum = (key: 'month' | 'year') =>
      parts.some((p) => p[key] === null) ? null : parts.reduce((total, p) => total + p[key]!, 0);
    const read = now.inverters.some((inv) => inv.ok);
    return [
      { label: 'Moc teraz, razem', value: read ? `${number(now.total.powerNow, 0)} W` : '—' },
      { label: 'Dziś', value: energyText(read ? now.total.energyToday : null) },
      { label: 'W tym miesiącu', value: energyText(sum('month')) },
      { label: 'W tym roku', value: energyText(sum('year')) },
      { label: 'Całkowita', value: energyText(read ? now.total.energyTotal : null) },
    ];
  });
  unread = computed(() => this.svc.current()?.inverters.filter((inv) => !inv.ok).map(this.nameOf).join(', '));

  chart = computed(() => {
    const history = this.shown();
    return history && toChart(history, this.view(), this.todayDate());
  });
  hasData = computed(() => this.chart()?.series.some((s) => s.values.some((v) => v !== null)));
  missing = computed(() => this.shown()?.series.filter((s) => !s.ok).map((s) => s.name).join(', '));

  legend = computed(() => {
    const [history, chart] = [this.shown(), this.chart()];
    if (!history || !chart) return [];
    return chart.series.map(({ name, color }) => {
      const one = this.view() !== 'sum' && history.series.find((s) => s.name === name);
      const parts = one ? [one] : history.series.filter((s) => s.ok);
      const known = parts.every((s) => s.energy !== null || !s.points.length);
      return { name, color, energy: energyText(known ? parts.reduce((sum, s) => sum + (s.energy ?? 0), 0) : null) };
    });
  });

  /** A day is listed hour by hour. */
  rows = computed(() => {
    const chart = this.chart();
    if (!chart) return [];
    return chart.names
      .map((name, i) => ({ name, i, values: chart.series.map((s) => (s.values[i] === null ? '—' : number(s.values[i]!, 2))) }))
      .filter(({ i }) => chart.kind === 'bars' || chart.xs[i] % 60 === 0);
  });

  private timer?: ReturnType<typeof setInterval>;

  constructor() {
    toObservable(this.period)
      .pipe(
        switchMap(({ range, date }) => {
          this.loading.set(true);
          return this.svc.readHistory(range, date).pipe(
            map((history): SolarHistory | null => history),
            catchError(() => of(null)),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((history) => {
        this.shown.set(history);
        this.loading.set(false);
      });
  }

  ngOnInit(): void {
    this.refresh(true);
    this.timer = setInterval(() => {
      if (!document.hidden) this.refresh(false);
    }, REFRESH_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  readonly reload = () => this.refresh(true);

  /** Only the day changes minute by minute, so the timer leaves the longer periods alone. */
  refresh(everything: boolean): void {
    this.svc.forget(everything ? undefined : 'day');
    const date = polishToday();
    if (date !== this.todayDate()) {
      if (this.day() === this.todayDate()) this.day.set(date);
      this.todayDate.set(date);
    }
    this.svc.load();
    this.tick.set(this.tick() + 1);
    this.svc.readHistory('day', date).subscribe({
      next: (history) => {
        this.today.set(history);
        this.todayFailed.set(false);
        this.loadYear();
      },
      error: () => {
        this.todayFailed.set(true);
        this.loadYear();
      },
    });
  }

  /** After the day, not with it: Solarman refuses calls that come too often. */
  private loadYear(): void {
    this.svc.readHistory('year', this.todayDate().slice(0, 4)).subscribe({ next: (h) => this.year.set(h), error: () => {} });
  }

  move(by: number): void {
    const day = moveDay(this.range(), this.day(), by);
    this.day.set(day > this.todayDate() ? this.todayDate() : day);
  }
}
