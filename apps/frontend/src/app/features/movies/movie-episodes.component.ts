import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { Episode, Movie, MovieVideo } from '@life-os/shared-types';
import { type Observable, type Subscription, of, switchMap } from 'rxjs';
import { ToastService } from '../../core/toast.service';
import { tmdbImage } from './film-title';
import { parseEmbed } from './movie-link';
import { MoviesService } from './movies.service';
import { nextEpisode, seasonOf } from './series';

interface Row extends Partial<Episode> {
  key: string;
  video?: MovieVideo;
}

/** Seasons and episodes of a series. An episode without a player is greyed out and takes a link. */
@Component({
  selector: 'app-movie-episodes',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="mb-3 mt-10 flex flex-wrap items-center gap-3">
      <h2 class="text-lg font-semibold">Odcinki</h2>
      <select class="lo-input w-auto" aria-label="Sezon" [ngModel]="season()" (ngModelChange)="show($event)">
        @for (s of seasons(); track s.number) { <option [ngValue]="s.number">{{ s.name }}</option> }
      </select>
      @if (loading()) { <span class="text-sm text-slate-400">Wczytuję…</span> }
    </div>
    @if (failed()) {
      <p class="mb-3 text-sm text-slate-300">
        Nie udało się wczytać opisów odcinków.
        <button class="lo-btn-ghost ml-2" (click)="load()">Spróbuj ponownie</button>
      </p>
    }
    <ul class="grid gap-2">
      @for (row of rows(); track row.key) {
        <li class="rounded-lg bg-white/5 p-3">
          <div class="flex flex-wrap items-start gap-x-4 gap-y-3 sm:flex-nowrap">
            <a
              class="relative flex aspect-video w-32 shrink-0 items-center justify-center overflow-hidden rounded bg-slate-800 text-2xl sm:w-44"
              [class.opacity-40]="!row.video" [routerLink]="row.video ? [] : null" [queryParams]="{ play: row.video?.id }"
              [attr.aria-label]="row.video ? 'Odtwórz: ' + name(row) : null"
            >
              🎬
              @if (image(row); as src) {
                <img class="absolute inset-0 h-full w-full object-cover" [src]="src" alt="" loading="lazy" referrerpolicy="no-referrer" />
              }
              @if (row.video) {
                <span class="absolute flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-base">▶</span>
              }
              @if (percent(row); as done) {
                <span class="absolute inset-x-0 bottom-0 h-1 bg-black/60"><span class="block h-full bg-violet-400" [style.width.%]="done"></span></span>
              }
            </a>
            <div class="min-w-0 flex-1 basis-40">
              <p class="font-medium" [class.text-slate-400]="!row.video">{{ name(row) }}</p>
              <p class="text-xs text-slate-400">{{ facts(row) }}</p>
              @if (row.overview) { <p class="mt-1 line-clamp-3 text-sm text-slate-300">{{ row.overview }}</p> }
            </div>
            <div class="flex shrink-0 gap-1">
              @if (row.video; as v) {
                <button
                  class="lo-btn-ghost" [class.text-emerald-400]="v.watchedAt" [attr.aria-pressed]="!!v.watchedAt"
                  [attr.aria-label]="'Obejrzany: ' + name(row)" title="Obejrzany" (click)="toggleWatched(v)"
                >✓</button>
              }
              <button class="lo-btn-ghost" [attr.aria-expanded]="editing() === row.key" (click)="edit(row)">
                {{ row.video ? 'Zmień' : 'Dodaj link' }}
              </button>
            </div>
          </div>
          @if (editing() === row.key) {
            <form class="mt-3 flex flex-wrap items-center gap-2" (ngSubmit)="submit(row)">
              <input
                class="lo-input min-w-0 flex-1 basis-60" name="link" [(ngModel)]="link" aria-label="Kod iframe lub link do odtwarzacza"
                [placeholder]="row.video ? 'Nowy kod <iframe> lub link (puste: bez zmian)' : 'Kod <iframe> lub link do odtwarzacza'"
              />
              @if (row.video) {
                <label class="flex items-center gap-2 text-sm text-slate-400">
                  Sezon <input class="lo-input w-20" type="number" min="0" max="999" name="season" [(ngModel)]="newSeason" />
                </label>
                <label class="flex items-center gap-2 text-sm text-slate-400">
                  Odcinek <input class="lo-input w-20" type="number" min="0" max="9999" name="episode" [(ngModel)]="newEpisode" />
                </label>
              }
              <button type="submit" class="lo-btn">Zapisz</button>
            </form>
          }
        </li>
      } @empty {
        @if (!loading() && !failed()) { <li class="text-sm text-slate-400">TMDB nie ma jeszcze odcinków tego sezonu.</li> }
      }
    </ul>
  `,
})
export class MovieEpisodesComponent {
  private svc = inject(MoviesService);
  private toast = inject(ToastService);

  movie = input.required<Movie>();

  seasons = computed(() => {
    const known = this.movie().details?.seasons ?? [];
    const own = this.movie().videos.filter((v) => v.episode !== undefined).map(seasonOf);
    const extra = [...new Set(own)].filter((n) => !known.some((s) => s.number === n)).map((number) => ({ number, name: `Sezon ${number}` }));
    // The extras (season 0) go last.
    return [...known, ...extra].sort((a, b) => (a.number || Infinity) - (b.number || Infinity));
  });
  /** At first the season being watched; it does not jump while the user is here. */
  season = signal(1);

  private episodes = signal<Episode[]>([]);
  loading = signal(false);
  failed = signal(false);
  private request?: Subscription;
  private id = computed(() => `${this.movie().id}/${this.movie().tmdbId}`);

  rows = computed<Row[]>(() => {
    const season = this.season();
    const videos = this.movie().videos;
    const own = videos.filter((v) => v.episode !== undefined && seasonOf(v) === season);
    const numbered: Row[] = this.episodes().map((e) => ({
      ...e, key: `${season}/${e.number}`, video: own.find((v) => v.episode === e.number),
    }));
    const extra = own
      .filter((v) => !numbered.some((r) => r.number === v.episode))
      .map((video) => ({ key: `${season}/${video.episode}`, number: video.episode, video }));
    return [
      // Nobody knows yet which episode it is.
      ...videos.filter((v) => v.episode === undefined).map((video) => ({ key: video.id, video })),
      ...[...numbered, ...extra].sort((a, b) => a.number! - b.number!),
    ];
  });

  editing = signal<string | null>(null);
  link = '';
  newSeason: number | null = null;
  newEpisode: number | null = null;

  constructor() {
    // Again only for another series, not when this one changes.
    effect(
      () => {
        this.id();
        untracked(() => this.show(this.firstSeason()));
      },
      { allowSignalWrites: true },
    );
  }

  private firstSeason(): number {
    const m = this.movie();
    const current = m.videos.find((v) => v.episode !== undefined);
    return nextEpisode(m)?.season ?? (current ? seasonOf(current) : (this.seasons()[0]?.number ?? 1));
  }

  show(season: number): void {
    this.season.set(season);
    this.editing.set(null);
    this.load();
  }

  load(): void {
    this.request?.unsubscribe();
    this.episodes.set([]);
    this.failed.set(false);
    this.loading.set(true);
    this.request = this.svc.episodes(this.movie(), this.season()).subscribe({
      next: (episodes) => {
        this.episodes.set(episodes);
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      },
    });
  }

  edit(row: Row): void {
    this.editing.update((key) => (key === row.key ? null : row.key));
    this.link = '';
    this.newSeason = row.video?.season ?? this.season();
    this.newEpisode = row.video?.episode ?? null;
  }

  submit(row: Row): void {
    const { video } = row;
    const embedUrl = this.link.trim() ? parseEmbed(this.link) : undefined;
    if (embedUrl === null || (!embedUrl && !video)) return this.toast.error('Wklej poprawny link do odtwarzacza.');
    const isNumber = (n: number | null): n is number => Number.isInteger(n) && n! >= 0;
    const [season, episode] = video ? [this.newSeason, this.newEpisode] : [this.season(), row.number!];
    // A new link alone needs no number.
    const unnumbered = video?.episode === undefined && episode === null && season === (video?.season ?? this.season());
    const moved = !!video && !unnumbered && (seasonOf(video) !== season || video.episode !== episode);
    if (moved && (!isNumber(season) || !isNumber(episode))) return this.toast.error('Podaj sezon i odcinek.');

    const fail = (err: { status?: number; error?: { error?: string } }) =>
      this.toast.error(
        err.error?.error === 'episode_exists' ? 'Ten odcinek jest już zapisany.'
        : err.status === 409 ? 'Ten link należy już do innego filmu na liście.'
        : 'Nie udało się zapisać odcinka.',
      );
    // The old numbers: they say which player the link replaces.
    const target = video ? { season: video.season, episode: video.episode } : { season: season!, episode: episode! };
    const link: Observable<unknown> = embedUrl
      ? this.svc.save({ title: this.movie().title, movieId: this.movie().id, embedUrl, ...target })
      : of(null);
    // A finished episode with a new number is the next one in the same player.
    const again = video?.watchedAt ? { watched: false } : {};
    link
      .pipe(switchMap((): Observable<unknown> => (moved ? this.svc.updateVideo(video.id, { season: season!, episode: episode!, ...again }) : of(null))))
      .subscribe({ error: fail });
    this.editing.set(null);
  }

  toggleWatched(v: MovieVideo): void {
    this.svc.updateVideo(v.id, { watched: !v.watchedAt }).subscribe({
      error: () => this.toast.error('Nie udało się zapisać zmiany.'),
    });
  }

  name(row: Row): string {
    if (row.number === undefined) return 'Odcinek bez numeru';
    return row.name && row.name !== `Odcinek ${row.number}` ? `${row.number}. ${row.name}` : `Odcinek ${row.number}`;
  }

  facts(row: Row): string {
    const date = row.airDate && new Date(row.airDate).toLocaleDateString('pl-PL');
    return [row.runtime && `${row.runtime} min`, date].filter(Boolean).join(' · ');
  }

  image(row: Row): string | null {
    return tmdbImage(row.still, 'w300');
  }

  percent(row: Row): number | null {
    const { position, duration = (row.runtime ?? 0) * 60 } = row.video ?? {};
    return position && duration ? Math.min(100, (100 * position) / duration) : null;
  }
}
