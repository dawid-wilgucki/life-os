import { Component, OnInit, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import type { Movie, MovieStatus, MovieVideo } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { tmdbImage } from './film-title';
import { toHttps } from './movie-link';
import { episodeOf, posterOf } from './movie-list';
import { MovieEpisodesComponent } from './movie-episodes.component';
import { MovieMatchComponent } from './movie-match.component';
import { MoviePlayerComponent } from './movie-player.component';
import { MoviesService } from './movies.service';
import { formatTime } from './player-link';
import { episodeAfter, nextEpisode } from './series';
import { TmdbNoticeComponent } from './tmdb-notice.component';

/** One film: the player (with ?play=), the description and the cast. */
@Component({
  selector: 'app-movie-page',
  standalone: true,
  imports: [FormsModule, MovieEpisodesComponent, MovieMatchComponent, MoviePlayerComponent, PageBackgroundComponent, RouterLink, TmdbNoticeComponent],
  styles: `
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
            <span class="min-w-0 truncate font-semibold">{{ m.title }} {{ episode(playing()!) }}</span>
          } @else {
            <a class="lo-btn-ghost -ml-3 shrink-0" routerLink="/movies">← Filmy</a>
          }
        </div>

        @if (playing()) {
          <!-- A new player for every episode, not for every saved position. -->
          @for (v of [playing()!]; track v.id) {
            <app-movie-player #player [movie]="m" [video]="v" [fromStart]="from() === '0'">
              @if (v.pageUrl) {
                <a class="lo-btn-ghost" [href]="v.pageUrl" target="_blank" rel="noopener noreferrer">Otwórz stronę filmu ↗</a>
              }
              @if (following()?.video; as next) {
                <a class="lo-btn-ghost" [routerLink]="[]" [queryParams]="{ play: next.id }" replaceUrl>Następny odcinek ▶</a>
              }
              @if (isEpisode(m, v)) {
                @if (!v.watchedAt || v.position) {
                  <button class="lo-btn" (click)="player.stop(); markEpisode(m, v)">✓ Odcinek obejrzany</button>
                }
              } @else if (m.status !== 'watched') {
                <button class="lo-btn" (click)="player.stop(); markWatched(m)">✓ Obejrzane</button>
              }
            </app-movie-player>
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
                @if (next(); as n) {
                  @if (n.video) {
                    <a class="lo-btn px-6" [routerLink]="[]" [queryParams]="{ play: n.video.id }">▶ Następny: {{ episode(n) }}</a>
                  } @else {
                    <span class="mr-2 text-sm text-slate-300">Następny odcinek: {{ episode(n) }}. Dodaj do niego link na liście niżej.</span>
                  }
                } @else {
                  @if (m.videos[0]; as v) {
                    <a class="lo-btn px-6" [routerLink]="[]" [queryParams]="{ play: v.id }">
                      ▶ {{ v.position ? 'Wznów od ' + time(v.position) : m.status === 'watching' ? 'Oglądaj dalej' : 'Odtwórz' }}
                      {{ m.tmdbType === 'tv' ? episode(v) : '' }}
                    </a>
                    @if (v.position) {
                      <a class="lo-btn-ghost" [routerLink]="[]" [queryParams]="{ play: v.id, from: 0 }">Od początku</a>
                    }
                  }
                }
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

          @if (m.tmdbType === 'tv') {
            <app-movie-episodes [movie]="m" />
          }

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
          [movie]="m" (matched)="onMatched($event)" (skipped)="matching.set(false)" (closed)="matching.set(false)"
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
  private toast = inject(ToastService);

  /** From the address: /movies/:id?play=<video id>&from=0 */
  id = input.required<string>();
  play = input<string>();
  from = input<string>();

  movie = computed(() => this.svc.movies().find((m) => m.id === this.id()));
  playing = computed(() => this.movie()?.videos.find((v) => v.id === this.play()));
  /** After the one being played; and what to watch when it is finished. */
  following = computed(() => this.playing() && episodeAfter(this.movie()!, this.playing()!));
  next = computed(() => nextEpisode(this.movie()!));
  readonly episode = episodeOf;
  readonly time = formatTime;
  matching = signal(false);

  poster = computed(() => posterOf(this.movie()!));
  backdrop = computed(() => tmdbImage(this.movie()?.details?.backdrop, 'w1280'));
  cast = computed(() => (this.movie()?.details?.cast ?? []).map((p) => ({ ...p, src: tmdbImage(p.photo, 'w185') })));
  original = computed(() => {
    const m = this.movie();
    return m?.details?.originalTitle !== m?.title ? m?.details?.originalTitle : undefined;
  });
  /** Without a match it may be a series too; a matched one has the list of episodes. */
  isSeries = computed(() => !this.movie()?.tmdbType || (this.movie()?.tmdbType === 'movie' && !!episodeOf(this.movie()!)));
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
        else if (m && toHttps(this.playing()?.embedUrl ?? '') && started !== m.id) {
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

  isEpisode(m: Movie, v: MovieVideo): boolean {
    return m.tmdbType === 'tv' || v.season !== undefined || v.episode !== undefined;
  }

  markEpisode(m: Movie, v: MovieVideo): void {
    this.svc.updateVideo(v.id, { watched: true }).subscribe({
      error: () => this.toast.error('Nie udało się zapisać zmiany.'),
    });
    this.router.navigate(['/movies', m.id], { replaceUrl: true });
  }

  /** The film may have joined another entry. */
  onMatched(id: string): void {
    this.matching.set(false);
    if (id !== this.id()) this.router.navigate(['/movies', id], { replaceUrl: true });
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
