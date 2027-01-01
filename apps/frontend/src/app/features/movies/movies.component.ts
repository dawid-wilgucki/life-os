import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { DomSanitizer } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import type { Movie, MovieStatus } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { parseFilmTitle, tmdbImage } from './film-title';
import { MovieDetailsComponent } from './movie-details.component';
import { type MovieDraft, parseEmbed, readDraft, toHttps } from './movie-link';
import { MovieMatchComponent } from './movie-match.component';
import { MoviesService } from './movies.service';

type Tab = MovieStatus | 'all';

const EMPTY: MovieDraft = { title: '', pageUrl: '', embedUrl: '', posterUrl: '' };

@Component({
  selector: 'app-movies',
  standalone: true,
  imports: [FormsModule, MovieDetailsComponent, MovieMatchComponent, PageBackgroundComponent],
  styleUrl: './movies.component.css',
  template: `
    <app-page-background theme="movies" />
    <div class="relative mx-auto max-w-5xl p-6">
      @if (playing(); as m) {
        <!-- Player -->
        <div class="mb-4 flex items-center gap-3">
          <button class="lo-btn-ghost shrink-0" (click)="playingId.set(null)">← Lista</button>
          <h1 class="min-w-0 truncate text-lg font-semibold" [title]="m.title">{{ m.title }}</h1>
        </div>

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
          <span class="flex-1"></span>
          @if (m.pageUrl) {
            <a class="lo-btn-ghost" [href]="m.pageUrl" target="_blank" rel="noopener noreferrer">Otwórz stronę filmu ↗</a>
          }
          @if (m.status === 'watched') {
            <button class="lo-btn-ghost" (click)="setStatus(m, 'watching')">Cofnij „Obejrzane”</button>
          } @else {
            <button class="lo-btn px-4" (click)="markWatched(m)">✓ Obejrzane</button>
          }
        </div>
        @if (m.pageUrl && playerSrc()) {
          <p class="mt-3 text-xs text-slate-500">
            Film się nie ładuje? Adres odtwarzacza mógł wygasnąć. Otwórz stronę filmu i zapisz go ponownie.
          </p>
        }

        @if (m.details) {
          <app-movie-details class="mt-6 block" [details]="m.details" />
        }
        <div class="mt-3 flex flex-wrap gap-2">
          <button class="lo-btn-ghost" [disabled]="svc.unmatching()" (click)="toMatch.set([m.id])">
            {{ m.details ? 'To nie ten tytuł? Popraw' : 'Znajdź opis i obsadę' }}
          </button>
          @if (m.details) {
            <button class="lo-btn-ghost" [disabled]="svc.unmatching()" (click)="svc.unmatch(m.id)">Usuń opis</button>
          }
        </div>
      } @else {
        <!-- List -->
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

        <div class="mb-4 flex flex-wrap gap-2">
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
                  <button
                    class="poster" (click)="open(m)"
                    [attr.aria-label]="'Oglądaj: ' + m.title + (m.status === 'watched' ? ' (obejrzany)' : '')"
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
                  </button>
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
                  {{ svc.loading() ? 'Wczytuję…' : 'Nic tu jeszcze nie ma.' }}
                </div>
              </li>
            }
          </ul>
        }
      }

      <!-- Required by the TMDB terms of use. -->
      <footer class="mt-12 flex flex-wrap items-center gap-3 text-xs text-slate-500">
        Źródło opisów i zdjęć:
        <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer"><img src="icons/tmdb.svg" alt="TMDB" class="h-3" /></a>
        <span lang="en">This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
      </footer>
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
  private sanitizer = inject(DomSanitizer);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  readonly tabs: { status: Tab; label: string }[] = [
    { status: 'all', label: 'Wszystkie' },
    { status: 'to_watch', label: 'Do obejrzenia' },
    { status: 'watching', label: 'W trakcie' },
    { status: 'watched', label: 'Obejrzane' },
  ];
  tab = signal<Tab>('all');
  visible = computed(() => this.inTab(this.tab()));

  playingId = signal<string | null>(null);
  playing = computed(() => this.svc.movies().find((m) => m.id === this.playingId()));
  // Goes through a plain string first: saving an episode replaces the movie
  // object, and a new SafeResourceUrl would reload the player mid-film.
  private playerUrl = computed(() => toHttps(this.playing()?.embedUrl ?? ''));
  playerSrc = computed(() => {
    const url = this.playerUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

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
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => {
      const draft = readDraft(fragment);
      if (!draft) return;
      this.playingId.set(null);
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

  poster(m: Movie): string | undefined {
    return tmdbImage(m.details?.poster, 'w342') ?? m.posterUrl;
  }

  private inTab(tab: Tab): Movie[] {
    return this.svc.movies().filter((m) => tab === 'all' || m.status === tab);
  }

  count(tab: Tab): number {
    return this.inTab(tab).length;
  }

  open(m: Movie): void {
    this.playingId.set(m.id);
    if (m.status === 'to_watch') this.setStatus(m, 'watching');
  }

  markWatched(m: Movie): void {
    this.setStatus(m, 'watched');
    this.playingId.set(null);
  }

  setStatus(m: Movie, status: MovieStatus): void {
    this.svc.update(m.id, { status });
    this.follow(status);
  }

  /** Switches the tab too, so the film is still in view when the list comes back. */
  private follow(status: MovieStatus): void {
    if (this.tab() !== 'all') this.tab.set(status);
  }

  setNumber(m: Movie, key: 'season' | 'episode', event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.checkValidity()) return this.toast.error('Podaj liczbę całkowitą.');
    this.svc.update(m.id, { [key]: input.value === '' ? null : input.valueAsNumber });
  }

  progress(m: Movie): string {
    return [
      m.status === 'watching' && 'W trakcie',
      m.season != null && `S${m.season}`,
      m.episode != null && `O${m.episode}`,
    ].filter(Boolean).join(' ');
  }

  hide(event: Event): void {
    (event.target as HTMLElement).style.display = 'none';
  }

  remove(m: Movie): void {
    if (confirm(`Usunąć „${m.title}” z listy?`)) this.svc.remove(m.id);
  }
}
