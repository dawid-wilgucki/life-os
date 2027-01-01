import { Component, ElementRef, HostListener, OnDestroy, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import type { Movie, MovieVideo } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { toHttps } from './movie-link';
import { MoviesService } from './movies.service';
import { PlayerLink, PlayerState, SaveSchedule, formatTime, parseTime } from './player-link';

/**
 * The player with its controls. The browser extension reports the time, so the
 * film resumes by itself; without it the time can be typed in.
 */
@Component({
  selector: 'app-movie-player',
  standalone: true,
  imports: [FormsModule],
  styles: `
    /* The screen lights up the room a little. */
    .screen {
      box-shadow:
        0 30px 60px -20px rgba(0, 0, 0, 0.9),
        0 0 90px -10px rgba(139, 92, 246, 0.4);
    }
  `,
  template: `
    @if (src(); as address) {
      <iframe
        #frame
        class="screen aspect-video w-full rounded-lg bg-black"
        [src]="address"
        [title]="movie().title"
        allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
        allowfullscreen
        referrerpolicy="no-referrer"
      ></iframe>
    } @else {
      <p class="lo-card p-5 text-sm text-slate-300">
        Ten film nie ma zapisanego odtwarzacza. Obejrzysz go na stronie filmu.
      </p>
    }
    <div class="mt-4 flex flex-wrap items-center gap-2">
      @if (state(); as s) {
        <button class="lo-btn-ghost" aria-label="Cofnij o 10 sekund" (click)="link.send('seek', -10)">−10 s</button>
        <button class="lo-btn-ghost w-24" (click)="link.send('toggle')">{{ s.paused ? 'Odtwórz' : 'Pauza' }}</button>
        <button class="lo-btn-ghost" aria-label="Przewiń o 30 sekund" (click)="link.send('seek', 30)">+30 s</button>
        <span class="text-sm tabular-nums text-slate-400">{{ time(s.position) }} / {{ time(s.duration) }}</span>
      } @else {
        <form class="flex items-center gap-2 text-sm text-slate-400" (ngSubmit)="saveTyped()">
          <label for="stopped">Zatrzymano na</label>
          <input
            id="stopped" class="lo-input w-24" name="stopped" placeholder="1:12:05" inputmode="text" autocomplete="off"
            [(ngModel)]="typed"
          />
          <button type="submit" class="lo-btn-ghost">Zapisz</button>
        </form>
      }
      <span class="flex-1"></span>
      <ng-content />
    </div>
    @if (video().pageUrl && src()) {
      <p class="mt-3 text-xs text-slate-500">
        Film się nie ładuje? Adres odtwarzacza mógł wygasnąć. Otwórz stronę filmu i zapisz go ponownie.
      </p>
    }
  `,
})
export class MoviePlayerComponent implements OnInit, OnDestroy {
  private svc = inject(MoviesService);
  private toast = inject(ToastService);
  private sanitizer = inject(DomSanitizer);

  movie = input.required<Movie>();
  video = input.required<MovieVideo>();
  fromStart = input(false);

  private frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  // Goes through a plain string first: every save replaces the movie object,
  // and a new SafeResourceUrl would reload the player mid-film.
  private address = computed(() => toHttps(this.video().embedUrl ?? ''));
  src = computed(() => {
    const url = this.address();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

  /** Empty until the extension answers. */
  state = signal<PlayerState | null>(null);
  typed = '';
  link!: PlayerLink;
  private schedule = new SaveSchedule();
  private stopped = false;
  private warned = false;
  readonly time = formatTime;

  ngOnInit(): void {
    const { position } = this.video();
    if (position) this.typed = formatTime(position);
    this.link = new PlayerLink(
      () => this.frame()?.nativeElement.contentWindow,
      this.fromStart() ? 0 : position,
      (state) => {
        this.state.set(state);
        this.save(state);
      },
    );
  }

  /** "Watched" was clicked: the position must not come back. */
  stop(): void {
    this.stopped = true;
  }

  @HostListener('window:message', ['$event'])
  onMessage(event: MessageEvent): void {
    this.link.receive(event);
  }

  @HostListener('window:pagehide')
  ngOnDestroy(): void {
    const state = this.state();
    if (state) this.save(state, true);
  }

  private save(state: PlayerState, closing = false): void {
    if (this.stopped || !this.schedule.due(state, Date.now(), closing)) return;
    this.svc.saveProgress(this.video().id, state, closing).then(
      () => this.schedule.settle(true, Date.now()),
      (err) => {
        console.warn('Saving the position failed', err);
        this.schedule.settle(false, Date.now());
        if (!this.warned) this.toast.error('Nie udało się zapisać czasu filmu. Próbuję dalej.');
        this.warned = true;
      },
    );
  }

  saveTyped(): void {
    const position = parseTime(this.typed);
    if (position === null) return this.toast.error('Wpisz czas, na przykład 1:12:05.');
    this.svc.saveProgress(this.video().id, { position }).then(
      () => this.toast.success('Zapisano czas.'),
      () => this.toast.error('Nie udało się zapisać czasu.'),
    );
  }
}
