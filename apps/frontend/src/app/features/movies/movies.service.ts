import { Injectable, inject, signal } from '@angular/core';
import { finalize, tap } from 'rxjs';
import type { MatchMovieInput, Movie, SaveMovieInput, TmdbHit, UpdateMovieInput } from '@life-os/shared-types';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';

@Injectable({ providedIn: 'root' })
export class MoviesService {
  private api = inject(ApiService);
  private toast = inject(ToastService);

  readonly movies = signal<Movie[]>([]);
  readonly loading = signal(false);
  readonly failed = signal(false);
  readonly loaded = signal(false);
  /** A new match has to wait, or the answer would clear it. */
  readonly unmatching = signal(false);

  load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.api.get<Movie[]>('/api/movies').subscribe({
      next: (m) => {
        this.movies.set(m);
        this.loaded.set(true);
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      },
    });
  }

  /** Adds a film, or refreshes it when the same page was saved before. */
  save(input: SaveMovieInput) {
    return this.api
      .post<Movie>('/api/movies', input)
      .pipe(tap((m) => this.movies.update((all) => [m, ...all.filter((x) => x.id !== m.id)])));
  }

  /** Titles in TMDB that fit the query. */
  lookup(query: string, year?: number) {
    return this.api.get<TmdbHit[]>('/api/movies/lookup', { q: query, ...(year && { year }) });
  }

  /** Takes the name, poster, description and cast from TMDB. */
  match(id: string, { tmdbType, tmdbId }: MatchMovieInput) {
    return this.api.put<Movie>(`/api/movies/${id}/match`, { tmdbType, tmdbId }).pipe(tap((m) => this.replace(m)));
  }

  unmatch(id: string): void {
    this.unmatching.set(true);
    this.api
      .delete<Movie>(`/api/movies/${id}/match`)
      .pipe(finalize(() => this.unmatching.set(false)))
      .subscribe({
        next: (m) => this.replace(m),
        error: () => this.toast.error('Nie udało się usunąć opisu.'),
      });
  }

  private replace(movie: Movie): void {
    this.movies.update((all) => all.map((x) => (x.id === movie.id ? movie : x)));
  }

  patch(id: string, input: UpdateMovieInput) {
    return this.api.patch<Movie>(`/api/movies/${id}`, input).pipe(tap((m) => this.replace(m)));
  }

  update(id: string, input: UpdateMovieInput): void {
    this.patch(id, input).subscribe({
      error: () => this.toast.error('Nie udało się zapisać zmiany.'),
    });
  }

  remove(id: string): void {
    this.api.delete(`/api/movies/${id}`).subscribe({
      next: () => this.movies.update((all) => all.filter((x) => x.id !== id)),
      error: () => this.toast.error('Nie udało się usunąć filmu.'),
    });
  }
}
