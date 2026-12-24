import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { AfterViewInit, Component, ElementRef, HostListener, OnDestroy, computed, inject, signal, viewChild } from '@angular/core';
import type { CameraSession } from '@life-os/shared-types';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { CameraControl, NO_CONTROL, type CameraDirection, type ControlState } from './camera-control';
import { CameraStream, canPlay, type CameraProblem, type CameraQuality, type CameraStatus } from './camera-stream';
import { FULL_VIEW, ZOOM_STEP, panBy, zoomTo, zoomTransform } from './camera-zoom';

const SETTINGS_KEY = 'life-os-camera-v1';
/** A quick look at another tab should not cost a reconnect. */
const HIDDEN_GRACE_MS = 30_000;
/** Video and steering connect at the same time and can share one token. */
const SESSION_REUSE_MS = 30_000;
const FULLSCREEN_PANEL_MS = 3_000;

const ARROW_KEYS: Record<string, CameraDirection> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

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
        <button class="lo-btn-ghost" [attr.aria-expanded]="panelVisible()" (click)="togglePanel()">{{ panelVisible() ? 'Ukryj panel' : 'Sterowanie' }}</button>
      </header>

      @if (!configured()) {
        <section class="lo-card p-5 text-sm text-slate-400">
          Kamera nie jest jeszcze skonfigurowana. Ustaw w Cloudflare Worker sekrety CAMERA_BASE_URL i CAMERA_BRIDGE_SECRET.
        </section>
      }

      <div #stage [class]="fullscreen() ? 'relative h-full w-full bg-black' : 'grid gap-4' + (panelVisible() ? ' lg:grid-cols-[1fr_260px]' : '')"
        [class.hidden]="!configured()" (pointermove)="showFullscreenPanel()" (pointerdown)="showFullscreenPanel()">
        <div #frame class="relative flex w-full select-none items-center overflow-hidden bg-black"
          [class]="fullscreen() ? 'h-full' : 'aspect-video rounded-xl'"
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

        @if (panelVisible()) {
          <aside class="lo-card space-y-5 p-4" [class]="fullscreen() ? 'absolute inset-y-0 right-0 w-64 overflow-y-auto rounded-none bg-black/80' : 'h-fit lg:max-h-[calc(100vh-7.5rem)] lg:overflow-y-auto'"
            (pointerenter)="overPanel = true" (pointerleave)="overPanel = false">
            <section>
              <h2 class="text-xs font-medium uppercase tracking-wide text-slate-500">Ruch kamery</h2>
              <div class="mx-auto mt-2 grid w-48 grid-cols-3 gap-2">
                @for (cell of pad; track $index) {
                  @if (cell === null) { <span></span> }
                  @else if (cell === 'stop') {
                    <button class="h-14 rounded-lg border border-red-500/60 text-sm font-medium text-red-200 hover:bg-red-500/10 disabled:opacity-40"
                      [disabled]="!control().ready" (click)="controller.stopCamera()">Stop</button>
                  } @else {
                    <button class="h-14 select-none rounded-lg border border-surface-700 text-xl text-slate-200 hover:bg-white/5 active:border-sky-500 active:bg-sky-500/20 disabled:opacity-40"
                      style="touch-action: none; -webkit-touch-callout: none" [attr.aria-label]="cell.label" [disabled]="!control().ready"
                      (pointerdown)="onArrowDown($event, cell.direction)" (pointerup)="controller.release()" (pointercancel)="controller.release()"
                      (lostpointercapture)="controller.release()" (contextmenu)="$event.preventDefault()">{{ cell.icon }}</button>
                  }
                }
              </div>
              @if (!control().ready) { <p class="mt-2 text-xs text-slate-500">Łączenie ze sterowaniem…</p> }
              @if (controlError()) { <p class="mt-2 text-xs text-amber-300" role="alert">{{ controlError() }}</p> }
            </section>
            <section>
              <h2 class="text-xs font-medium uppercase tracking-wide text-slate-500">Presety</h2>
              <div class="mt-2 grid gap-2">
                <select class="lo-input min-h-11" aria-label="Preset" [disabled]="!control().presets.length" (change)="selectedPreset.set($any($event.target).value)">
                  @for (preset of control().presets; track preset.token) {
                    <option [value]="preset.token" [selected]="preset.token === currentPreset()">{{ preset.name }}</option>
                  } @empty { <option value="">Brak presetów</option> }
                </select>
                <button class="lo-btn-ghost min-h-11 border border-surface-700" [disabled]="!currentPreset()" (click)="controller.goTo(currentPreset())">Przejdź do presetu</button>
                @if (naming()) {
                  <form class="grid gap-2" (submit)="savePreset($event, presetName.value)">
                    <input #presetName class="lo-input min-h-11" maxlength="64" required placeholder="Nazwa nowego presetu" aria-label="Nazwa nowego presetu" />
                    <div class="grid grid-cols-2 gap-2">
                      <button type="submit" class="lo-btn min-h-11">Zapisz</button>
                      <button type="button" class="lo-btn-ghost min-h-11 border border-surface-700" (click)="naming.set(false)">Anuluj</button>
                    </div>
                  </form>
                } @else {
                  <button class="lo-btn-ghost min-h-11 border border-surface-700" [disabled]="!control().freeSlots" (click)="naming.set(true)">Zapisz pozycję jako nowy…</button>
                }
                <button class="lo-btn-ghost min-h-11 border border-surface-700" [disabled]="!control().ready" (click)="controller.refresh()">Odśwież presety</button>
                @if (control().ready) { <p class="text-xs text-slate-500">Wolne miejsca: {{ control().freeSlots }} z 8. Istniejące presety nie są nadpisywane.</p> }
              </div>
            </section>
            <section>
              <h2 class="text-xs font-medium uppercase tracking-wide text-slate-500">Patrol</h2>
              @if (control().patrol.length) {
                <p class="mt-2 text-xs text-slate-400">Patrol działa. Po ręcznym ruchu czeka 60 s.</p>
                <button class="lo-btn-ghost mt-2 min-h-11 w-full border border-surface-700" (click)="controller.patrol([])">Zakończ patrol</button>
              } @else {
                <div class="mt-2 space-y-1">
                  @for (preset of control().presets; track preset.token) {
                    <label class="flex min-h-9 items-center gap-2 text-sm text-slate-300">
                      <input type="checkbox" [checked]="patrolChoice().includes(preset.token)" (change)="togglePatrolPreset(preset.token)" /> {{ preset.name }}
                    </label>
                  }
                </div>
                <button class="lo-btn-ghost mt-2 min-h-11 w-full border border-surface-700" [disabled]="!patrolTokens().length" (click)="controller.patrol(patrolTokens())">Rozpocznij patrol</button>
              }
            </section>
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
            <p class="hidden text-xs leading-5 text-slate-500 lg:block">Kółko: zoom. Przeciąganie: przesunięcie. Dwuklik lub F: pełny ekran. Dwuklik środkowym: reset zoomu. P: panel. Strzałki: ruch kamery. Spacja: Stop.</p>
          </aside>
        }
      </div>
    </main>
  `,
})
export class CameraComponent implements AfterViewInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly stage = viewChild.required<ElementRef<HTMLElement>>('stage');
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

  readonly pad: (null | 'stop' | { direction: CameraDirection; icon: string; label: string })[] = [
    null, { direction: 'up', icon: '↑', label: 'Kamera w górę' }, null,
    { direction: 'left', icon: '←', label: 'Kamera w lewo' }, 'stop', { direction: 'right', icon: '→', label: 'Kamera w prawo' },
    null, { direction: 'down', icon: '↓', label: 'Kamera w dół' }, null,
  ];
  readonly control = signal<ControlState>(NO_CONTROL);
  readonly controlError = signal('');
  readonly naming = signal(false);
  readonly selectedPreset = signal('');
  readonly currentPreset = computed(() => {
    const { presets } = this.control();
    return (presets.find((preset) => preset.token === this.selectedPreset()) ?? presets[0])?.token ?? '';
  });
  readonly patrolChoice = signal<string[]>([]);
  /** In the order of the list; a preset removed in the meantime does not count. */
  readonly patrolTokens = computed(() =>
    this.control().presets.map((preset) => preset.token).filter((token) => this.patrolChoice().includes(token)),
  );
  readonly controller = new CameraControl(() => this.openSession(), (state) => this.control.set(state), (message) => this.showControlError(message));

  readonly fullscreen = signal(false);
  private readonly fullscreenPanel = signal(false);
  readonly panelVisible = computed(() => (this.fullscreen() ? this.fullscreenPanel() : this.panelOpen()));
  overPanel = false;
  private panelTimer?: ReturnType<typeof setTimeout>;
  private errorTimer?: ReturnType<typeof setTimeout>;
  private session?: { opened: Promise<CameraSession>; at: number };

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
    queueMicrotask(() => this.connect());
  }

  ngOnDestroy(): void {
    clearTimeout(this.hiddenTimer);
    clearTimeout(this.panelTimer);
    clearTimeout(this.errorTimer);
    this.disconnect();
  }

  private connect(): void {
    this.stream.start(this.quality());
    this.controller.start();
  }

  private disconnect(): void {
    this.stream.stop();
    this.controller.stop();
  }

  private openSession(): Promise<CameraSession> {
    if (!this.session || Date.now() - this.session.at > SESSION_REUSE_MS) {
      this.session = { opened: this.requestSession(), at: Date.now() };
    }
    return this.session.opened;
  }

  private async requestSession(): Promise<CameraSession> {
    try {
      return await firstValueFrom(this.api.get<CameraSession>('/api/camera'));
    } catch (error) {
      this.session = undefined;
      if (error instanceof HttpErrorResponse && error.error?.error === 'camera_not_configured') {
        this.configured.set(false);
        this.disconnect();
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
    this.controller.release();
    if (this.fullscreen()) {
      if (this.fullscreenPanel()) this.fullscreenPanel.set(false);
      else this.showFullscreenPanel();
      return;
    }
    this.panelOpen.update((open) => !open);
    this.saveSettings();
  }

  toggleFullscreen(): void {
    this.controller.release();
    const stage = this.stage().nativeElement;
    const video = this.video().nativeElement as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (stage.requestFullscreen) stage.requestFullscreen().catch(() => undefined);
    else video.webkitEnterFullscreen?.();
  }

  @HostListener('document:fullscreenchange')
  onFullscreenChange(): void {
    this.controller.release();
    this.fullscreen.set(document.fullscreenElement === this.stage().nativeElement);
    this.fullscreenPanel.set(false);
  }

  /** In full screen the panel shows up when the pointer moves and hides again when it is not used. */
  showFullscreenPanel(): void {
    if (!this.fullscreen()) return;
    this.fullscreenPanel.set(true);
    clearTimeout(this.panelTimer);
    this.panelTimer = setTimeout(() => {
      if (this.overPanel || this.naming()) return this.showFullscreenPanel();
      this.overPanel = false;
      this.controller.release();
      this.fullscreenPanel.set(false);
    }, FULLSCREEN_PANEL_MS);
  }

  onArrowDown(event: PointerEvent, direction: CameraDirection): void {
    if (event.button !== 0) return;
    // Letting go outside the button must stop the camera too.
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.controller.hold(direction);
  }

  savePreset(event: Event, name: string): void {
    event.preventDefault();
    if (!name.trim()) return;
    this.controller.savePreset(name.trim());
    this.naming.set(false);
  }

  togglePatrolPreset(token: string): void {
    this.patrolChoice.update((chosen) => (chosen.includes(token) ? chosen.filter((other) => other !== token) : [...chosen, token]));
  }

  private showControlError(message: string): void {
    this.controlError.set(message);
    clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => this.controlError.set(''), 8_000);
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
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || target?.closest?.('input, textarea, select')) return;
    const direction = ARROW_KEYS[event.key];
    if (this.control().ready && (direction || event.key === ' ')) {
      event.preventDefault();
      if (event.repeat) return;
      if (direction) this.controller.hold(direction);
      else this.controller.stopCamera();
      return;
    }
    if (event.repeat) return;
    const key = event.key.toLowerCase();
    if (key === 'f') this.toggleFullscreen();
    else if (key === 'p') this.togglePanel();
  }

  @HostListener('window:keyup', ['$event'])
  onKeyUp(event: KeyboardEvent): void {
    if (ARROW_KEYS[event.key]) this.controller.release();
    // Space means Stop here, so it must not also press the focused button.
    if (event.key === ' ' && (event.target as HTMLElement | null)?.closest?.('button')) event.preventDefault();
  }

  @HostListener('window:blur')
  onBlur(): void {
    this.controller.release();
  }

  @HostListener('document:visibilitychange')
  onVisibility(): void {
    if (document.hidden) this.controller.release();
    clearTimeout(this.hiddenTimer);
    if (document.hidden) this.hiddenTimer = setTimeout(() => this.disconnect(), HIDDEN_GRACE_MS);
    else if (this.status().state === 'stopped' && this.configured()) this.connect();
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ quality: this.quality(), panelOpen: this.panelOpen() }));
    } catch {
      // Private mode: the choice lasts until the page is closed.
    }
  }
}
