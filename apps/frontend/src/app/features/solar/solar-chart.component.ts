import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, OnInit, computed, inject, input, signal } from '@angular/core';
import { type ChartData, niceMax, number } from './solar-data';

const LEFT = 44;
const RIGHT = 10;
const TOP = 10;
const BOTTOM = 22;
const GAP = 2;
const MAX_BAR = 24;
const LABEL_WIDTH = 34;

/** Lines (power through a day) or columns side by side (energy), one axis, one tooltip for all the series. */
@Component({
  selector: 'app-solar-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host { display: block; position: relative; min-width: 0; }
      svg { display: block; max-width: 100%; touch-action: pan-y; outline: none; }
      svg:focus-visible { outline: 2px solid var(--page-accent); border-radius: 6px; }
      text { font-size: 10px; fill: #94a3b8; font-variant-numeric: tabular-nums; }
    `,
  ],
  template: `
    <svg
      [attr.width]="width()"
      [attr.height]="height()"
      role="img"
      tabindex="0"
      [attr.aria-label]="label()"
      (pointermove)="point($event)"
      (pointerdown)="point($event)"
      (pointerleave)="leave($event)"
      (keydown.arrowleft)="step($event, -1)"
      (keydown.arrowright)="step($event, 1)"
      (blur)="active.set(null)"
    >
      @for (t of plot().grid; track t.y) {
        <line [attr.x1]="left" [attr.x2]="width() - right" [attr.y1]="t.y" [attr.y2]="t.y" stroke="rgba(148,163,184,0.16)" shape-rendering="crispEdges" />
        <text [attr.x]="left - 6" [attr.y]="t.y + 3" text-anchor="end">{{ t.text }}</text>
      }
      @for (t of plot().ticks; track t.x) {
        <text [attr.x]="t.x" [attr.y]="height() - 6" text-anchor="middle">{{ t.text }}</text>
      }
      @if (tip(); as t) {
        @if (data().kind === 'line') {
          <line [attr.x1]="t.x" [attr.x2]="t.x" [attr.y1]="top" [attr.y2]="plot().base" stroke="rgba(148,163,184,0.5)" />
        } @else {
          <rect [attr.x]="t.x - plot().slot / 2" [attr.y]="top" [attr.width]="plot().slot" [attr.height]="plot().base - top" fill="rgba(148,163,184,0.12)" />
        }
      }
      @for (s of plot().shapes; track $index) {
        @if (data().kind === 'line') {
          @if (plot().shapes.length === 1) {
            <path [attr.d]="s.area" [attr.fill]="s.color" fill-opacity="0.12" />
          }
          <path class="mark" [attr.d]="s.d" [attr.stroke]="s.color" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        } @else {
          <path class="mark" [attr.d]="s.d" [attr.fill]="s.color" />
        }
      }
      @if (data().kind === 'line') {
        @for (d of tip()?.dots ?? []; track $index) {
          <circle [attr.cx]="tip()!.x" [attr.cy]="d.y" r="4" [attr.fill]="d.color" stroke="#0f172a" stroke-width="2" />
        }
      }
    </svg>
    @if (tip(); as t) {
      <div
        class="tip pointer-events-none absolute z-10 whitespace-nowrap rounded-md border border-white/10 bg-slate-900/95 px-2.5 py-1.5 text-xs shadow-lg"
        [style.top.px]="top"
        [style.left.px]="t.x"
        [style.transform]="t.shift"
      >
        <div class="text-slate-400">{{ t.name }}</div>
        @for (r of t.rows; track $index) {
          <div class="mt-0.5 flex items-center gap-2">
            <span class="h-0.5 w-3 rounded" [style.background]="r.color"></span>
            <span class="font-semibold text-slate-100">{{ r.text }}</span>
            <span class="text-slate-400">{{ r.name }}</span>
          </div>
        }
      </div>
    }
  `,
})
export class SolarChartComponent implements OnInit, OnDestroy {
  data = input.required<ChartData>();
  height = input(260);
  label = input('Wykres produkcji');

  readonly left = LEFT;
  readonly right = RIGHT;
  readonly top = TOP;
  readonly width = signal(320);
  readonly active = signal<number | null>(null);

  private host: HTMLElement = inject(ElementRef).nativeElement;
  private observer = new ResizeObserver(([entry]) => this.width.set(Math.max(200, Math.floor(entry.contentRect.width))));

  ngOnInit(): void {
    this.observer.observe(this.host);
  }
  ngOnDestroy(): void {
    this.observer.disconnect();
  }

  readonly plot = computed(() => {
    const { kind, xs, series, ticks } = this.data();
    const base = this.height() - BOTTOM;
    const plotW = this.width() - LEFT - RIGHT;
    const slot = plotW / Math.max(1, xs.length);
    const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
    const x = (i: number) => LEFT + (i + 0.5) * slot;
    const y = (v: number) => base - (v / max) * (base - TOP);

    // Side by side: the bars of one x share its slot, with a gap between them.
    const bar = Math.max(1, Math.min(MAX_BAR, (slot * 0.8 - GAP * (series.length - 1)) / Math.max(1, series.length)));
    const group = bar * series.length + GAP * (series.length - 1);
    const column = (i: number, k: number, v: number) => {
      const from = x(i) - group / 2 + k * (bar + GAP);
      const tall = Math.max(1, base - y(v));
      const r = Math.min(4, bar / 2, tall);
      return `M${from},${base}v${r - tall}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}v${tall - r}z`;
    };

    const shapes = series.map((s, k) => {
      if (kind === 'bars') return { color: s.color, area: '', d: s.values.map((v, i) => (v ? column(i, k, v) : '')).join('') };
      const runs: number[][] = [];
      s.values.forEach((v, i) => {
        if (v === null) return;
        if (i > 0 && s.values[i - 1] !== null) runs[runs.length - 1].push(i);
        else runs.push([i]);
      });
      const line = (run: number[]) => run.map((i) => `${x(i).toFixed(1)},${y(s.values[i]!).toFixed(1)}`).join('L');
      return {
        color: s.color,
        d: runs.map((run) => `M${line(run)}`).join(''),
        area: runs.map((run) => `M${x(run[0])},${base}L${line(run)}L${x(run[run.length - 1])},${base}z`).join(''),
      };
    });

    const every = Math.max(1, Math.ceil((ticks.length * LABEL_WIDTH) / plotW));
    const digits = max < 0.1 ? 3 : 2;
    return {
      base,
      slot,
      x,
      y,
      shapes,
      grid: [0, 0.25, 0.5, 0.75, 1].map((part) => ({ y: y(max * part), text: number(max * part, digits) })),
      ticks: ticks.filter((_, n) => n % every === 0).map((t) => ({ x: x(t.i), text: t.text })),
    };
  });

  readonly tip = computed(() => {
    const i = this.active();
    const { series, names, unit } = this.data();
    if (i === null || i >= names.length) return null;
    const { x, y } = this.plot();
    const part = x(i) / this.width();
    // Beside the pointer; on a phone there is no room for that, so it slides along and never leaves the card.
    const beside = part < 0.5 ? 'translateX(12px)' : 'translateX(calc(-100% - 12px))';
    return {
      x: x(i),
      shift: this.width() < 480 ? `translateX(${-part * 100}%)` : beside,
      name: names[i],
      rows: series.map((s) => {
        const v = s.values[i];
        return { name: s.name, color: s.color, text: v === null ? 'brak danych' : `${number(v, 2)} ${unit}` };
      }),
      dots: series.flatMap((s) => (s.values[i] === null ? [] : [{ y: y(s.values[i]!), color: s.color }])),
    };
  });

  point(event: PointerEvent): void {
    const i = Math.floor((event.clientX - this.host.getBoundingClientRect().left - LEFT) / this.plot().slot);
    const last = this.data().xs.length - 1;
    this.active.set(last < 0 ? null : Math.min(last, Math.max(0, i)));
  }

  /** A finger that goes up leaves the tooltip open, to be read. */
  leave(event: PointerEvent): void {
    if (event.pointerType === 'mouse') this.active.set(null);
  }

  step(event: Event, by: number): void {
    event.preventDefault();
    const last = this.data().xs.length - 1;
    const from = this.active() ?? (by > 0 ? -1 : last + 1);
    if (last >= 0) this.active.set(Math.min(last, Math.max(0, from + by)));
  }
}
