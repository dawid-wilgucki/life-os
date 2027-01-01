import { Component, OnInit, computed, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import type { Movie, MovieStatus } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { tmdbImage } from './film-title';
import { toHttps } from './movie-link';
import { episodeOf, posterOf } from './movie-list';
import { MovieMatchComponent } from './movie-match.component';
import { MoviesService } from './movies.service';
import { TmdbNoticeComponent } from './tmdb-notice.component';

/** One film: the player (with ?play=1), the description and the cast. */
@Component({
  selector: 'app-movie-page',
  standalone: true,
  imports: [FormsModule, MovieMatchComponent, PageBackgroundComponent, RouterLink, TmdbNoticeComponent],
  styles: `
    /* The screen lights up the room a little. */
    .screen {
      box-shadow:
        0 30px 60px -20px rgba(0, 0, 0, 0.9),
        0 0 90px -10px rgba(139, 92, 246, 0.4);
    }
    .backdrop {
      mask-image: linear-gradient(#000 30%, transparent);
    }
  `,
  template: `
    <app-page-background theme="movies" />
    @if (movie(); as m) {
      @if (!playing() && backdrop(); as src) {
        <div class="pointer-events-none absolute inset-x-0 top-[var(--top-bar-h)] h-[22rem] overflow-hidden sm:h-[30rem] lg:left-60">
          <img class="backdrop h-full w-full object-cover opacity-50" [src]="src" alt="" referrerpolicy="no-referrer" />
        </div>
      }
      <div class="relative mx-auto max-w-5xl p-6">
        <div class="mb-4 flex items-center gap-3">
          @if (playing()) {
            <a class="lo-btn-ghost shrink-0" [routerLink]="[]">← Opis</a>
            <span class="min-w-0 truncate font-semibold">{{ m.title }}</span>
          } @else {
            <a class="lo-btn-ghost -ml-3 shrink-0" routerLink="/movies">← Filmy</a>
          }
        </div>

        @if (playing()) {
          @if (playerSrc(); as src) {
            <iframe
              class="screen aspect-video w-full rounded-lg bg-black"
              [src]="src"
              [title]="m.title"
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              allowfullscreen
              referrerpolicy="no-referrer"
            ></iframe>
          } @else {
            <p class="lo-card p-5 text-sm text-slate-300">
              Ten film nie ma zapisanego odtwarzacza. Obejrzysz go na stronie filmu.
            </p>
          }
          <div class="mt-4 flex flex-wrap items-center gap-3">
            <span class="flex-1"></span>
            @if (m.pageUrl) {
              <a class="lo-btn-ghost" [href]="m.pageUrl" target="_blank" rel="noopener noreferrer">Otwórz stronę filmu ↗</a>
            }
            @if (m.status !== 'watched') {
              <button class="lo-btn" (click)="markWatched(m)">✓ Obejrzane</button>
            }
          </div>
          @if (m.pageUrl && playerSrc()) {
            <p class="mt-3 text-xs text-slate-500">
              Film się nie ładuje? Adres odtwarzacza mógł wygasnąć. Otwórz stronę filmu i zapisz go ponownie.
            </p>
          }
        } @else {
          <section class="flex flex-col gap-6 pt-4 sm:flex-row sm:pt-36">
            <span class="relative flex aspect-[2/3] w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-800 text-5xl shadow-2xl sm:w-56 sm:self-start">
              🎬
              @if (poster(); as src) {
                <img
                  class="absolute inset-0 h-full w-full object-cover" [src]="src" alt=""
                  referrerpolicy="no-referrer" (error)="hide($event)"
                />
              }
            </span>
            <div class="min-w-0 flex-1">
              <h1 class="text-3xl font-bold sm:text-4xl">{{ m.title }}</h1>
              @if (original(); as title) { <p class="mt-1 text-slate-400">{{ title }}</p> }
              @if (facts()) { <p class="mt-3 text-sm text-slate-200">{{ facts() }}</p> }
              @if (m.details?.genres?.length) {
                <p class="mt-1 text-sm text-violet-300">{{ m.details!.genres.join(', ') }}</p>
              }

              <div class="mt-5 flex flex-wrap items-center gap-2">
                <a class="lo-btn px-6" [routerLink]="[]" [queryParams]="{ play: 1 }">▶ {{ m.status === 'watching' ? 'Oglądaj dalej' : 'Odtwórz' }}</a>
                @if (m.status === 'watched') {
                  <button class="lo-btn-ghost" (click)="svc.update(m.id, { status: 'to_watch' })">Cofnij „Obejrzane”</button>
                } @else {
                  <button class="lo-btn-ghost" (click)="markWatched(m)">✓ Obejrzane</button>
                }
                @if (m.pageUrl) {
                  <a class="lo-btn-ghost" [href]="m.pageUrl" target="_blank" rel="noopener noreferrer">Strona filmu ↗</a>
                }
              </div>

              @if (m.details; as d) {
                <p class="mt-5 leading-relaxed text-slate-200">{{ d.overview ?? 'TMDB nie ma opisu tego tytułu.' }}</p>
                @if (d.directors.length) {
                  <p class="mt-3 text-sm text-slate-400">
                    {{ m.tmdbType === 'tv' ? 'Twórcy' : 'Reżyseria' }}: <span class="text-slate-200">{{ d.directors.join(', ') }}</span>
                  </p>
                }
              } @else {
                <p class="mt-5 text-sm text-slate-400">Ten film nie ma jeszcze opisu.</p>
              }

              @if (isSeries()) {
                <div class="mt-5 flex flex-wrap gap-3">
                  <label class="flex items-center gap-2 text-sm text-slate-400">
                    Sezon
                    <input
                      class="lo-input w-20" type="number" min="0" max="999" name="season"
                      [ngModel]="m.season" (change)="setNumber(m, 'season', $event)"
                    />
                  </label>
                  <label class="flex items-center gap-2 text-sm text-slate-400">
                    Odcinek
                    <input
                      class="lo-input w-20" type="number" min="0" max="9999" name="episode"
                      [ngModel]="m.episode" (change)="setNumber(m, 'episode', $event)"
                    />
                  </label>
                </div>
              }
            </div>
          </section>

          @if (cast().length) {
            <h2 class="mb-3 mt-10 text-lg font-semibold">Obsada</h2>
            <ul class="flex gap-4 overflow-x-auto pb-2">
              @for (person of cast(); track $index) {
                <li class="w-28 shrink-0">
                  <span class="flex aspect-[2/3] items-center justify-center overflow-hidden rounded-lg bg-slate-800 text-3xl">
                    @if (person.src) {
                      <img class="h-full w-full object-cover" [src]="person.src" alt="" loading="lazy" referrerpolicy="no-referrer" />
                    } @else { 👤 }
                  </span>
                  <span class="mt-2 block text-sm font-medium">{{ person.name }}</span>
                  <span class="block text-xs text-slate-400">{{ person.character }}</span>
                </li>
              }
            </ul>
          }

          <div class="mt-8 flex flex-wrap gap-2 border-t border-white/5 pt-3">
            <button class="lo-btn-ghost" [disabled]="svc.unmatching()" (click)="matching.set(true)">
              {{ m.details ? 'To nie ten tytuł? Popraw' : 'Znajdź opis i obsadę' }}
            </button>
            @if (m.details) {
              <button class="lo-btn-ghost" [disabled]="svc.unmatching()" (click)="svc.unmatch(m.id)">Usuń opis</button>
            }
            <button class="lo-btn-ghost hover:text-red-400" (click)="remove(m)">Usuń z listy</button>
          </div>
        }
        <app-tmdb-notice />
      </div>

      @if (matching()) {
        <app-movie-match
          [movie]="m" (matched)="matching.set(false)" (skipped)="matching.set(false)" (closed)="matching.set(false)"
        />
      }
    } @else {
      <div class="mx-auto max-w-5xl p-6 text-slate-300">
        @if (svc.failed()) {
          Nie udało się wczytać filmu.
          <button class="lo-btn-ghost ml-2" (click)="svc.load()">Spróbuj ponownie</button>
        } @else if (!svc.loaded()) {
          Wczytuję…
        } @else {
          Tego filmu nie ma już na liście.
          <a class="lo-btn-ghost ml-2" routerLink="/movies">← Filmy</a>
        }
      </div>
    }
  `,
})
export class MoviePageComponent implements OnInit {
  svc = inject(MoviesService);
  private router = inject(Router);
  private sanitizer = inject(DomSanitizer);
  private toast = inject(ToastService);

  /** From the address: /movies/:id?play=1 */
  id = input.required<string>();
  play = input<string>();

  movie = computed(() => this.svc.movies().find((m) => m.id === this.id()));
  playing = computed(() => this.play() === '1');
  matching = signal(false);

  // Goes through a plain string first: saving an episode replaces the movie
  // object, and a new SafeResourceUrl would reload the player mid-film.
  private playerUrl = computed(() => toHttps(this.movie()?.embedUrl ?? ''));
  playerSrc = computed(() => {
    const url = this.playerUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

  poster = computed(() => posterOf(this.movie()!));
  backdrop = computed(() => tmdbImage(this.movie()?.details?.backdrop, 'w1280'));
  cast = computed(() => (this.movie()?.details?.cast ?? []).map((p) => ({ ...p, src: tmdbImage(p.photo, 'w185') })));
  original = computed(() => {
    const m = this.movie();
    return m?.details?.originalTitle !== m?.title ? m?.details?.originalTitle : undefined;
  });
  /** Without a match it may be a series too. */
  isSeries = computed(() => this.movie()?.tmdbType !== 'movie' || !!episodeOf(this.movie()!));
  facts = computed(() => {
    const { year, runtime, rating, seasons } = this.movie()?.details ?? {};
    return [
      year,
      runtime &&
        [runtime >= 60 && `${Math.floor(runtime / 60)} godz.`, runtime % 60 && `${runtime % 60} min`].filter(Boolean).join(' '),
      // Season 0 holds the extras.
      seasons && `Sezony: ${seasons.filter((s) => s.number > 0).length}`,
      rating !== undefined && `★ ${rating.toLocaleString('pl-PL')}`,
    ].filter(Boolean).join(' · ');
  });

  constructor() {
    // Starting the player moves the film to "W trakcie", once per start.
    let started = '';
    effect(
      () => {
        const m = this.movie();
        if (!this.playing()) started = '';
        else if (m && this.playerSrc() && started !== m.id) {
          started = m.id;
          window.scrollTo(0, 0);
          if (m.status === 'to_watch') this.svc.update(m.id, { status: 'watching' });
        }
      },
      { allowSignalWrites: true },
    );
  }

  ngOnInit(): void {
    window.scrollTo(0, 0);
    if (!this.svc.loaded()) this.svc.load();
  }

  markWatched(m: Movie): void {
    this.svc.update(m.id, { status: 'watched' satisfies MovieStatus });
    if (this.playing()) this.router.navigate(['/movies', m.id], { replaceUrl: true });
  }

  setNumber(m: Movie, key: 'season' | 'episode', event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.checkValidity()) return this.toast.error('Podaj liczbę całkowitą.');
    this.svc.update(m.id, { [key]: input.value === '' ? null : input.valueAsNumber });
  }

  remove(m: Movie): void {
    if (!confirm(`Usunąć „${m.title}” z listy?`)) return;
    this.svc.remove(m.id);
    this.router.navigate(['/movies'], { replaceUrl: true });
  }

  hide(event: Event): void {
    (event.target as HTMLElement).style.display = 'none';
  }
}
