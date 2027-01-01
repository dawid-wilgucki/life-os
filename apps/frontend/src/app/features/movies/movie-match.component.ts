import { HttpErrorResponse } from '@angular/common/http';
import { AfterViewInit, Component, ElementRef, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Movie, TmdbHit } from '@life-os/shared-types';
import { Observable, Subscription, of, switchMap } from 'rxjs';
import { parseFilmTitle, tmdbImage } from './film-title';
import { MoviesService } from './movies.service';

const ERRORS: Record<string, string> = {
  tmdb_not_configured: 'Brakuje tokenu TMDB w ustawieniach serwera.',
  tmdb_unauthorized: 'TMDB odrzuca token. Sprawdź, czy to długi „API Read Access Token”.',
  tmdb_busy: 'TMDB ma teraz za dużo zapytań. Spróbuj za chwilę.',
  tmdb_not_found: 'Tego tytułu nie ma już w TMDB.',
};

/** "Which film is it?": search TMDB and pick the right title for a saved film. */
@Component({
  selector: 'app-movie-match',
  standalone: true,
  imports: [FormsModule],
  template: `
    <dialog
      #dialog aria-labelledby="match-title" (close)="closed.emit()"
      class="m-auto max-h-[85dvh] w-[min(40rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-white/10 bg-slate-900 p-5 text-slate-100 backdrop:bg-black/70"
    >
      <div class="mb-1 flex items-start justify-between gap-3">
        <h2 id="match-title" class="text-lg font-semibold">Który to tytuł?</h2>
        <button class="lo-btn-ghost -mr-2 -mt-1" aria-label="Zamknij" (click)="dialog.close()">✕</button>
      </div>
      <p class="mb-4 text-sm text-slate-400">
        {{ movie().title }}
        @if (left() > 1) { <span class="text-slate-500">(zostało: {{ left() }})</span> }
      </p>

      <form class="mb-4 flex gap-2" (ngSubmit)="search()">
        <input
          class="lo-input min-w-0 flex-1" name="query" [(ngModel)]="query" maxlength="300"
          aria-label="Tytuł albo link do IMDb" placeholder="Tytuł albo link do IMDb"
        />
        <button type="submit" class="lo-btn shrink-0" [disabled]="busy()">Szukaj</button>
      </form>

      @if (error()) {
        <p class="mb-3 text-sm text-red-400" role="alert">{{ error() }}</p>
      }
      <ul class="grid gap-1" [class.opacity-50]="busy()">
        @for (hit of hits(); track hit.tmdbType + hit.tmdbId) {
          <li>
            <button
              class="flex w-full items-center gap-3 rounded-lg p-2 text-left transition hover:bg-white/10"
              [disabled]="busy()" (click)="pick(hit)"
            >
              <span class="flex h-[4.5rem] w-12 shrink-0 items-center justify-center overflow-hidden rounded bg-slate-800">
                @if (image(hit); as src) {
                  <img class="h-full w-full object-cover" [src]="src" alt="" referrerpolicy="no-referrer" />
                } @else { 🎬 }
              </span>
              <span class="min-w-0">
                <span class="block font-medium">{{ hit.title }}</span>
                <span class="block text-sm text-slate-400">{{ describe(hit) }}</span>
              </span>
            </button>
          </li>
        } @empty {
          @if (busy()) {
            <li class="p-2 text-sm text-slate-400">Szukam…</li>
          } @else if (!error()) {
            <li class="p-2 text-sm text-slate-400">Nic nie znaleziono. Zmień tytuł i szukaj ponownie.</li>
          }
        }
      </ul>
      <button class="lo-btn-ghost mt-3" [disabled]="busy()" (click)="skipped.emit()">Pomiń</button>
    </dialog>
  `,
})
export class MovieMatchComponent implements AfterViewInit {
  private svc = inject(MoviesService);
  private dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  movie = input.required<Movie>();
  /** How many films wait, this one included. */
  left = input(1);
  matched = output<void>();
  skipped = output<void>();
  closed = output<void>();

  query = '';
  hits = signal<TmdbHit[]>([]);
  busy = signal(false);
  error = signal('');
  private request?: Subscription;

  constructor() {
    // A new search only for another film, not when this one changes.
    let id = '';
    effect(
      () => {
        const movie = this.movie();
        if (movie.id === id) return;
        id = movie.id;
        const { query, year } = parseFilmTitle(movie.title);
        this.query = year ? `${query} (${year})` : query;
        untracked(() => this.search());
      },
      { allowSignalWrites: true },
    );
  }

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
  }

  search(): void {
    if (!this.query.trim()) return;
    const isLink = /\btt\d{7,9}\b/.test(this.query);
    const { query, year } = isLink ? { query: this.query, year: undefined } : parseFilmTitle(this.query);
    this.start();
    this.hits.set([]);
    this.request = this.svc.lookup(query, year).subscribe({
      next: (hits) => {
        this.hits.set(hits);
        this.busy.set(false);
      },
      error: (err) => this.fail(err, 'Nie udało się przeszukać TMDB. Spróbuj ponownie.'),
    });
  }

  pick(hit: TmdbHit): void {
    if (this.busy()) return;
    const movie = this.movie();
    const { season, episode } = parseFilmTitle(movie.title);
    this.start();
    // The name of the series replaces "… S01E02", so save the numbers first.
    const isNew = hit.tmdbType === 'tv' && season !== undefined && movie.season === undefined && movie.episode === undefined;
    const numbers: Observable<Movie | null> = isNew ? this.svc.patch(movie.id, { season, episode }) : of(null);
    this.request = numbers.pipe(switchMap(() => this.svc.match(movie.id, hit))).subscribe({
      next: () => {
        this.busy.set(false);
        this.matched.emit();
      },
      error: (err) =>
        err instanceof HttpErrorResponse && err.status === 409
          ? this.fail(null, `„${hit.title}” jest już na liście. Wybierz inny tytuł albo pomiń.`)
          : this.fail(err, 'Nie udało się zapisać. Spróbuj ponownie.'),
    });
  }

  private start(): void {
    this.request?.unsubscribe();
    this.error.set('');
    this.busy.set(true);
  }

  private fail(err: unknown, fallback: string): void {
    this.busy.set(false);
    this.error.set((err instanceof HttpErrorResponse && ERRORS[err.error?.error]) || fallback);
  }

  image(hit: TmdbHit): string | null {
    return tmdbImage(hit.poster, 'w92');
  }

  describe(hit: TmdbHit): string {
    return [
      hit.tmdbType === 'tv' ? 'Serial' : 'Film',
      hit.year,
      hit.originalTitle !== hit.title && hit.originalTitle,
    ].filter(Boolean).join(' · ');
  }
}
