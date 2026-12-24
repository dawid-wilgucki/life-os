import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { AfterViewInit, Component, ElementRef, HostListener, OnDestroy, computed, inject, signal, viewChild } from '@angular/core';
import type { CameraSession } from '@life-os/shared-types';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { CameraStream, canPlay, type CameraProblem, type CameraQuality, type CameraStatus } from './camera-stream';
import { FULL_VIEW, ZOOM_STEP, panBy, zoomTo, zoomTransform } from './camera-zoom';

const SETTINGS_KEY = 'life-os-camera-v1';
/** A quick look at another tab should not cost a reconnect. */
const HIDDEN_GRACE_MS = 30_000;

const PROBLEMS: Record<CameraProblem, string> = {
  bridge_unreachable: 'Nie ma połączenia z komputerem, do którego podłączona jest kamera. Sprawdź, czy jest włączony i czy na tym urządzeniu działa Tailscale.',
  permission_denied: 'Przeglądarka blokuje dostęp do sieci lokalnej. Kliknij ikonę obok adresu strony i zezwól na „Sieć lokalna”.',
  camera_unavailable: 'Komputer odpowiada, ale kamera nie. Sprawdź, czy jest włączona i ma Wi-Fi.',
  stalled: 'Obraz się zatrzymał.',
  session_failed: 'Life.OS nie odpowiada. Sprawdź połączenie z internetem.',
};

@Component({
  selector: 'app-camera',
  standalone: true,
  imports: [DecimalPipe, PageBackgroundComponent],
  template: `
    <app-page-background theme="devices" />
    <main class="mx-auto max-w-7xl p-4 sm:p-6">
      <header class="mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 class="text-2xl font-semibold">Kamera</h1>
          <p class="mt-1 text-sm text-slate-500">Podgląd na żywo z domu.</p>
        </div>
        <button class="lo-btn-ghost" [attr.aria-expanded]="panelOpen()" (click)="togglePanel()">{{ panelOpen() ? 'Ukryj panel' : 'Sterowanie' }}</button>
      </header>

      @if (!configured()) {
        <section class="lo-card p-5 text-sm text-slate-400">
          Kamera nie jest jeszcze skonfigurowana. Ustaw w Cloudflare Worker sekrety CAMERA_BASE_URL i CAMERA_BRIDGE_SECRET.
        </section>
      }

      <div class="grid gap-4" [class.hidden]="!configured()" [class.lg:grid-cols-[1fr_260px]]="panelOpen()">
        <div #frame class="relative flex aspect-video w-full select-none items-center overflow-hidden rounded-xl bg-black"
          [style.touch-action]="view().zoom > 1 ? 'none' : 'pan-y'"
          [style.cursor]="view().zoom > 1 ? 'grab' : 'default'"
          (wheel)="onWheel($event)" (dblclick)="toggleFullscreen()" (mousedown)="onMouseDown($event)"
          (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)"
          (pointerup)="onPointerEnd($event)" (pointercancel)="onPointerEnd($event)">
          <video #video class="h-full w-full object-contain" style="transform-origin: 0 0" [style.transform]="transform()"
            [class.opacity-40]="status().state !== 'playing'" [muted]="muted()" playsinline autoplay aria-label="Obraz z kamery"></video>
          @if (status().state !== 'playing') {
            <div class="absolute inset-0 flex items-center justify-center p-6 text-center" role="status">
              <p class="max-w-md rounded-lg bg-black/60 px-4 py-3 text-sm text-slate-200">{{ message() }}</p>
            </div>
          }
          @if (view().zoom > 1) {
            <span class="pointer-events-none absolute left-3 top-3 rounded bg-black/60 px-2 py-1 text-xs text-slate-200">{{ view().zoom | number: '1.0-2' }}×</span>
          }
        </div>

        @if (panelOpen()) {
          <aside class="lo-card h-fit space-y-5 p-4">
            <section>
              <h2 class="text-xs font-medium uppercase tracking-wide text-slate-500">Jakość</h2>
              <div class="mt-2 grid grid-cols-2 gap-2">
                @for (option of qualities; track option) {
                  <button class="min-h-11 rounded-lg border text-sm font-medium disabled:opacity-40"
                    [class]="quality() === option ? 'border-sky-500 bg-sky-500/20 text-sky-200' : 'border-surface-700 text-slate-300 hover:bg-white/5'"
                    [attr.aria-pressed]="quality() === option" [disabled]="option === 'hd' && !hdSupported" (click)="setQuality(option)">{{ option === 'hd' ? 'HD' : 'SD' }}</button>
                }
              </div>
              @if (!hdSupported) { <p class="mt-2 text-xs text-slate-500">Ta przeglądarka nie odtwarza HD z kamery (H.265).</p> }
            </section>
            <section>
              <h2 class="text-xs font-medium uppercase tracking-wide text-slate-500">Dźwięk i ekran</h2>
              <div class="mt-2 grid gap-2">
                <button class="lo-btn-ghost min-h-11 border border-surface-700" (click)="muted.set(!muted())">{{ muted() ? '🔇 Włącz dźwięk' : '🔊 Wycisz' }}</button>
                <button class="lo-btn-ghost min-h-11 border border-surface-700" (click)="toggleFullscreen()">⛶ Pełny ekran</button>
              </div>
            </section>
            <section>
              <h2 class="text-xs font-medium uppercase tracking-wide text-slate-500">Zoom cyfrowy</h2>
              <div class="mt-2 grid grid-cols-3 gap-2">
                <button class="lo-btn-ghost min-h-11 border border-surface-700" aria-label="Oddal" [disabled]="view().zoom <= 1" (click)="changeZoom(-1)">−</button>
                <button class="lo-btn-ghost min-h-11 border border-surface-700" aria-label="Resetuj zoom" (click)="resetZoom()">{{ view().zoom | number: '1.0-2' }}×</button>
                <button class="lo-btn-ghost min-h-11 border border-surface-700" aria-label="Przybliż" [disabled]="view().zoom >= 4" (click)="changeZoom(1)">+</button>
              </div>
            </section>
            <p class="hidden text-xs leading-5 text-slate-500 lg:block">Kółko: zoom. Przeciąganie: przesunięcie. Dwuklik lub F: pełny ekran. Dwuklik środkowym: reset zoomu. P: panel.</p>
          </aside>
        }
      </div>
    </main>
  `,
})
export class CameraComponent implements AfterViewInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');
  private readonly video = viewChild.required<ElementRef<HTMLVideoElement>>('video');

  readonly qualities: CameraQuality[] = ['sd', 'hd'];
  readonly hdSupported = canPlay('hd');
  readonly configured = signal(true);
  readonly status = signal<CameraStatus>({ state: 'connecting' });
  readonly quality = signal<CameraQuality>('sd');
  readonly panelOpen = signal(true);
  readonly muted = signal(true);
  readonly view = signal(FULL_VIEW);
  readonly transform = computed(() => zoomTransform(this.view()));
  readonly message = computed(() => {
    const status = this.status();
    if (status.state === 'waiting') return `${PROBLEMS[status.problem]} Ponowna próba za ${status.retrySeconds} s.`;
    if (status.state === 'stopped') return 'Podgląd zatrzymany.';
    return status.state === 'connecting' && status.permission ? 'Zezwól przeglądarce na dostęp do sieci lokalnej. Bez tego strona nie połączy się z kamerą.' : 'Łączenie…';
  });

  private stream!: CameraStream;
  private hiddenTimer?: ReturnType<typeof setTimeout>;
  private readonly pointers = new Map<number, { x: number; y: number }>();

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as { quality?: CameraQuality; panelOpen?: boolean };
      if (saved.quality === 'hd' && this.hdSupported) this.quality.set('hd');
      if (saved.panelOpen === false) this.panelOpen.set(false);
    } catch {
      // Broken or blocked storage: keep the defaults.
    }
  }

  ngAfterViewInit(): void {
    this.stream = new CameraStream(this.video().nativeElement, () => this.openSession(), (status) => this.status.set(status));
    // After this change detection pass, because start() reports a status at once.
    queueMicrotask(() => this.stream.start(this.quality()));
  }

  ngOnDestroy(): void {
    clearTimeout(this.hiddenTimer);
    this.stream.stop();
  }

  private async openSession(): Promise<CameraSession> {
    try {
      return await firstValueFrom(this.api.get<CameraSession>('/api/camera'));
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.error?.error === 'camera_not_configured') {
        this.configured.set(false);
        this.stream.stop();
      }
      throw error;
    }
  }

  setQuality(quality: CameraQuality): void {
    if (quality === this.quality()) return;
    this.quality.set(quality);
    this.saveSettings();
    this.stream.start(quality);
  }

  togglePanel(): void {
    this.panelOpen.update((open) => !open);
    this.saveSettings();
  }

  toggleFullscreen(): void {
    const frame = this.frame().nativeElement;
    const video = this.video().nativeElement as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (frame.requestFullscreen) frame.requestFullscreen().catch(() => undefined);
    else video.webkitEnterFullscreen?.();
  }

  changeZoom(direction: 1 | -1): void {
    this.view.update((view) => zoomTo(view, view.zoom + direction * ZOOM_STEP));
  }

  resetZoom(): void {
    this.view.set(FULL_VIEW);
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault();
    if (event.deltaY) this.changeZoom(event.deltaY < 0 ? 1 : -1);
  }

  onMouseDown(event: MouseEvent): void {
    if (event.button !== 1) return;
    event.preventDefault();
    if (event.detail === 2) this.resetZoom();
  }

  onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.view().zoom > 1) this.frame().nativeElement.setPointerCapture(event.pointerId);
  }

  onPointerMove(event: PointerEvent): void {
    const before = this.pointers.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const other = [...this.pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const distance = (point: { x: number; y: number }) => Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
      this.view.update((view) => zoomTo(view, (view.zoom * distance(now)) / distance(before)));
    } else {
      const { clientWidth, clientHeight } = this.frame().nativeElement;
      this.view.update((view) => panBy(view, (now.x - before.x) / clientWidth, (now.y - before.y) / clientHeight));
    }
    this.pointers.set(event.pointerId, now);
  }

  onPointerEnd(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
  }

  @HostListener('window:keydown', ['$event'])
  onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || target?.closest?.('input, textarea, select')) return;
    const key = event.key.toLowerCase();
    if (key === 'f') this.toggleFullscreen();
    else if (key === 'p') this.togglePanel();
  }

  @HostListener('document:visibilitychange')
  onVisibility(): void {
    clearTimeout(this.hiddenTimer);
    if (document.hidden) this.hiddenTimer = setTimeout(() => this.stream.stop(), HIDDEN_GRACE_MS);
    else if (this.status().state === 'stopped' && this.configured()) this.stream.start(this.quality());
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ quality: this.quality(), panelOpen: this.panelOpen() }));
    } catch {
      // Private mode: the choice lasts until the page is closed.
    }
  }
}
