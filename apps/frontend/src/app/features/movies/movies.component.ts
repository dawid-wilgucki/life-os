import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { Movie, MovieStatus } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { parseFilmTitle } from './film-title';
import { type MovieDraft, parseEmbed, readDraft, toHttps } from './movie-link';
import { SORTS, type SortKey, episodeOf, genresOf, posterOf, sortMovies, tileOf, watchedPercent } from './movie-list';
import { MovieMatchComponent } from './movie-match.component';
import { MoviesService } from './movies.service';
import { isStarted, nextEpisode } from './series';
import { TmdbNoticeComponent } from './tmdb-notice.component';

type Tab = MovieStatus | 'all';

/** Films in the "Ostatnio dodane" row. */
const NEWEST = 12;
const EMPTY: MovieDraft = { title: '', pageUrl: '', embedUrl: '', posterUrl: '' };

@Component({
  selector: 'app-movies',
  standalone: true,
  imports: [FormsModule, MovieMatchComponent, PageBackgroundComponent, RouterLink, TmdbNoticeComponent],
  styleUrl: './movies.component.css',
  template: `
    <app-page-background theme="movies" />
    <div class="relative mx-auto max-w-5xl p-6">
      <div class="mb-4 flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-semibold">Filmy</h1>
          <p class="text-sm text-slate-400">Twoja półka z filmami.</p>
        </div>
        <button class="lo-btn px-4" (click)="toggleForm()">{{ showForm() ? '✕ Anuluj' : '+ Dodaj' }}</button>
      </div>

      @if (showForm()) {
        <form class="lo-card mb-6 flex gap-4 p-5" (ngSubmit)="submit()">
          @if (posterPreview()) {
            <img
              class="hidden h-40 w-28 shrink-0 rounded object-cover sm:block"
              [src]="posterPreview()" alt="" referrerpolicy="no-referrer" (error)="posterPreview.set('')"
            />
          }
          <div class="grid min-w-0 flex-1 gap-3">
            <input class="lo-input" placeholder="Tytuł" aria-label="Tytuł" [(ngModel)]="f.title" name="title" maxlength="300" required />
            <input class="lo-input" placeholder="Kod <iframe> lub link do odtwarzacza" aria-label="Kod iframe lub link do odtwarzacza" [(ngModel)]="f.embedUrl" name="embed" />
            <input class="lo-input" placeholder="Link do strony filmu (opcjonalnie)" aria-label="Link do strony filmu" [(ngModel)]="f.pageUrl" name="page" />
            <input
              class="lo-input" placeholder="Link do plakatu (opcjonalnie)" aria-label="Link do plakatu"
              [(ngModel)]="f.posterUrl" name="poster" (change)="posterPreview.set(f.posterUrl)"
            />
            @if (formError()) {
              <p class="text-sm text-red-400" role="alert">{{ formError() }}</p>
            }
            <button type="submit" class="lo-btn" [disabled]="saving()">{{ saving() ? 'Zapisuję…' : 'Dodaj' }}</button>
          </div>
        </form>
      }

      @if (watching().length) {
        <section class="mb-8">
          <h2 class="mb-3 text-lg font-semibold">Kontynuuj oglądanie</h2>
          <ul class="row">
            @for (m of watching(); track m.id) {
              <li class="w-60 shrink-0 sm:w-72">
                <a class="tile aspect-video" [routerLink]="[m.id]" [queryParams]="{ play: m.videos[0].id }" [attr.aria-label]="'Oglądaj dalej: ' + m.title">
                  🎬
                  @if (tile(m); as src) {
                    <img [src]="src" alt="" loading="lazy" referrerpolicy="no-referrer" (error)="hide($event)" />
                  }
                  <span class="play"><svg viewBox="0 0 24 24" class="h-6 w-6" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg></span>
                  @if (percent(m); as done) {
                    <span class="absolute inset-x-0 bottom-0 h-1 bg-black/60"><span class="block h-full bg-violet-400" [style.width.%]="done"></span></span>
                  }
                </a>
                <a class="mt-2 block truncate text-sm font-medium hover:underline" [routerLink]="[m.id]">{{ m.title }}</a>
                <span class="text-xs text-slate-400">{{ episode(m) }}</span>
              </li>
            }
          </ul>
        </section>
      }

      @if (upNext().length) {
        <section class="mb-8">
          <h2 class="mb-3 text-lg font-semibold">Następny odcinek</h2>
          <ul class="row">
            @for (n of upNext(); track n.movie.id) {
              <li class="w-60 shrink-0 sm:w-72">
                <a
                  class="tile aspect-video" [routerLink]="[n.movie.id]" [queryParams]="{ play: n.video?.id }"
                  [attr.aria-label]="'Następny odcinek: ' + n.movie.title + ' ' + episode(n)"
                >
                  🎬
                  @if (tile(n.movie); as src) {
                    <img [class.brightness-50]="!n.video" [src]="src" alt="" loading="lazy" referrerpolicy="no-referrer" (error)="hide($event)" />
                  }
                  @if (n.video) {
                    <span class="play"><svg viewBox="0 0 24 24" class="h-6 w-6" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg></span>
                  }
                </a>
                <a class="mt-2 block truncate text-sm font-medium hover:underline" [routerLink]="[n.movie.id]">{{ n.movie.title }}</a>
                <span class="text-xs text-slate-400">{{ episode(n) }}{{ n.video ? '' : ' · dodaj link' }}</span>
              </li>
            }
          </ul>
        </section>
      }

      @if (newest().length) {
        <section class="mb-8">
          <h2 class="mb-3 text-lg font-semibold">Ostatnio dodane</h2>
          <ul class="row">
            @for (m of newest(); track m.id) {
              <li class="w-28 shrink-0 sm:w-36">
                <a class="tile aspect-[2/3]" [routerLink]="[m.id]" [attr.aria-label]="m.title">
                  🎬
                  @if (poster(m); as src) {
                    <img [src]="src" alt="" loading="lazy" referrerpolicy="no-referrer" (error)="hide($event)" />
                  }
                </a>
                <span class="mt-2 block truncate text-sm">{{ m.title }}</span>
                <span class="text-xs text-slate-400">{{ m.details?.year }}</span>
              </li>
            }
          </ul>
        </section>
      }

      <h2 class="mb-3 text-lg font-semibold">Biblioteka</h2>
      <div class="mb-4 flex flex-wrap items-center gap-2">
        @for (t of tabs; track t.status) {
          <button
            class="rounded-full border px-3 py-1 text-sm transition"
            [class]="tab() === t.status
              ? 'border-violet-300/40 bg-violet-500/25 text-white shadow-lg shadow-violet-500/20'
              : 'border-white/5 bg-white/5 text-slate-400 hover:border-white/20 hover:text-white'"
            [attr.aria-pressed]="tab() === t.status"
            (click)="tab.set(t.status)"
          >{{ t.label }} ({{ count(t.status) }})</button>
        }
        <span class="flex-1"></span>
        @if (genres().length) {
          <select class="lo-input w-auto" aria-label="Gatunek" [ngModel]="genre()" (ngModelChange)="genre.set($event)">
            <option value="">Wszystkie gatunki</option>
            @for (g of genres(); track g) { <option [value]="g">{{ g }}</option> }
          </select>
        }
        <select class="lo-input w-auto" aria-label="Kolejność" [ngModel]="sort()" (ngModelChange)="sort.set($event)">
          @for (s of sorts; track s.key) { <option [value]="s.key">{{ s.label }}</option> }
        </select>
      </div>

      @if (undescribed().length && !svc.failed()) {
        <p class="lo-card mb-4 flex flex-wrap items-center gap-3 px-4 py-2 text-sm text-slate-300">
          <span class="flex-1">Bez opisu i obsady: {{ undescribed().length }}</span>
          <button class="lo-btn-ghost" (click)="toMatch.set(undescribed())">Uzupełnij</button>
        </p>
      }

      @if (svc.failed()) {
        <div class="lo-card p-5 text-sm text-slate-300">
          Nie udało się wczytać filmów.
          <button class="lo-btn-ghost ml-2" (click)="svc.load()">Spróbuj ponownie</button>
        </div>
      } @else {
        <ul class="shelves">
          @for (m of visible(); track m.id) {
            <li class="spot flex flex-col" [class.seen]="m.status === 'watched'" [style.--i]="$index">
              <div class="stand">
                <span class="light"></span>
                <a
                  class="poster" [routerLink]="[m.id]"
                  [attr.aria-label]="m.title + (m.status === 'watched' ? ' (obejrzany)' : '')"
                >
                  <span class="art">
                    🎬
                    @if (poster(m); as src) {
                      <img
                        class="absolute inset-0 h-full w-full object-cover" [src]="src" alt=""
                        loading="lazy" referrerpolicy="no-referrer" (error)="hide($event)"
                      />
                    }
                  </span>
                  <span class="gloss"></span>
                  <span class="play"><svg viewBox="0 0 24 24" class="h-6 w-6" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg></span>
                  @if (m.status === 'watched') {
                    <span class="tick" title="Obejrzany">
                      <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                    </span>
                  }
                </a>
              </div>
              <div class="mt-9 flex items-start gap-1">
                <span
                  class="line-clamp-2 min-w-0 flex-1 text-sm font-medium" [title]="m.title"
                  [class.text-slate-400]="m.status === 'watched'"
                >{{ m.title }}</span>
                <button
                  class="shrink-0 px-1 text-xs leading-5 text-slate-500 transition hover:text-red-400"
                  [attr.aria-label]="'Usuń: ' + m.title" (click)="remove(m)"
                >✕</button>
              </div>
              <span class="text-xs text-violet-300">{{ progress(m) }}</span>
            </li>
          } @empty {
            <li class="spot bare">
              <div class="stand flex h-48 items-center justify-center text-slate-400">
                <span class="light"></span>
                {{ svc.loading() ? 'Wczytuję…' : svc.movies().length ? 'Żaden film nie pasuje do filtrów.' : 'Nic tu jeszcze nie ma.' }}
              </div>
            </li>
          }
        </ul>
      }

      <app-tmdb-notice />
    </div>

    @if (matching(); as m) {
      <app-movie-match
        [movie]="m" [left]="toMatch().length"
        (matched)="nextMatch()" (skipped)="nextMatch()" (closed)="toMatch.set([])"
      />
    }
  `,
})
export class MoviesComponent implements OnInit {
  svc = inject(MoviesService);
  private toast = inject(ToastService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  readonly tabs: { status: Tab; label: string }[] = [
    { status: 'all', label: 'Wszystkie' },
    { status: 'to_watch', label: 'Do obejrzenia' },
    { status: 'watching', label: 'W trakcie' },
    { status: 'watched', label: 'Obejrzane' },
  ];
  tab = signal<Tab>('all');
  readonly sorts = SORTS;
  sort = signal<SortKey>('recent');
  genre = signal('');
  genres = computed(() => genresOf(this.svc.movies()));
  visible = computed(() => {
    const genre = this.genre();
    return sortMovies(this.inTab(this.tab()).filter((m) => !genre || m.details?.genres.includes(genre)), this.sort());
  });
  watching = computed(() => sortMovies(this.svc.movies().filter(isStarted), 'recent'));
  upNext = computed(() =>
    sortMovies(this.svc.movies(), 'recent').flatMap((movie) => {
      const next = nextEpisode(movie);
      return next ? [{ movie, ...next }] : [];
    }),
  );
  newest = computed(() => sortMovies(this.svc.movies(), 'added').slice(0, NEWEST));

  /** Films waiting for the "Which title is it?" window, the current one first. */
  toMatch = signal<string[]>([]);
  matching = computed(() => this.svc.movies().find((m) => m.id === this.toMatch()[0]));
  undescribed = computed(() => this.svc.movies().filter((m) => !m.details).map((m) => m.id));

  showForm = signal(false);
  saving = signal(false);
  formError = signal('');
  posterPreview = signal('');
  f: MovieDraft = { ...EMPTY };

  constructor() {
    // The chosen genre can disappear together with its last film.
    effect(() => this.genres().includes(this.genre()) || this.genre.set(''), { allowSignalWrites: true });
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => {
      const draft = readDraft(fragment);
      if (!draft) return;
      this.openForm(draft);
      // Drop the fragment, so a refresh does not bring the form back.
      this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
    });
  }

  ngOnInit(): void {
    this.svc.load();
  }

  toggleForm(): void {
    if (this.showForm()) this.showForm.set(false);
    else this.openForm(EMPTY);
  }

  private openForm(draft: MovieDraft): void {
    this.f = { ...draft };
    this.posterPreview.set(draft.posterUrl);
    this.formError.set('');
    this.showForm.set(true);
  }

  submit(): void {
    if (this.saving()) return;
    const title = this.f.title.trim();
    const link = (text: string, parse: (t: string) => string | null) => (text.trim() ? parse(text) : undefined);
    const embedUrl = link(this.f.embedUrl, parseEmbed);
    const pageUrl = link(this.f.pageUrl, toHttps);
    const posterUrl = link(this.f.posterUrl, toHttps);

    if (!title) return this.formError.set('Podaj tytuł.');
    if (embedUrl === null || pageUrl === null || posterUrl === null) {
      return this.formError.set('Jeden z linków jest nieprawidłowy.');
    }
    if (!embedUrl && !pageUrl) return this.formError.set('Podaj link do odtwarzacza albo do strony filmu.');

    this.formError.set('');
    this.saving.set(true);
    const { season, episode } = parseFilmTitle(title);
    this.svc.save({ title, embedUrl, pageUrl, posterUrl, season, episode }).subscribe({
      next: (m) => {
        this.saving.set(false);
        this.showForm.set(false);
        this.follow(m.status);
        this.toast.success('Zapisano film.');
        if (!m.details) this.toMatch.set([m.id]);
      },
      error: () => {
        this.saving.set(false);
        this.formError.set('Nie udało się zapisać filmu. Spróbuj ponownie.');
      },
    });
  }

  nextMatch(): void {
    this.toMatch.update((ids) => ids.slice(1));
  }

  readonly poster = posterOf;
  readonly tile = tileOf;
  readonly percent = watchedPercent;
  readonly episode = episodeOf;

  private inTab(tab: Tab): Movie[] {
    return this.svc.movies().filter((m) => tab === 'all' || m.status === tab);
  }

  count(tab: Tab): number {
    return this.inTab(tab).length;
  }

  /** Switches the tab too, so the film is still in view when the list comes back. */
  private follow(status: MovieStatus): void {
    if (this.tab() !== 'all') this.tab.set(status);
  }

  progress(m: Movie): string {
    return [m.status === 'watching' && 'W trakcie', episodeOf(m)].filter(Boolean).join(' ');
  }

  hide(event: Event): void {
    (event.target as HTMLElement).style.display = 'none';
  }

  remove(m: Movie): void {
    if (confirm(`Usunąć „${m.title}” z listy?`)) this.svc.remove(m.id);
  }
}
