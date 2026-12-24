import { Injectable, inject, signal } from '@angular/core';
import { tap } from 'rxjs';
import type { Movie, SaveMovieInput, UpdateMovieInput } from '@life-os/shared-types';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';

@Injectable({ providedIn: 'root' })
export class MoviesService {
  private api = inject(ApiService);
  private toast = inject(ToastService);

  readonly movies = signal<Movie[]>([]);
  readonly loading = signal(false);
  readonly failed = signal(false);

  load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.api.get<Movie[]>('/api/movies').subscribe({
      next: (m) => {
        this.movies.set(m);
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

  update(id: string, input: UpdateMovieInput): void {
    this.api.patch<Movie>(`/api/movies/${id}`, input).subscribe({
      next: (m) => this.movies.update((all) => all.map((x) => (x.id === id ? m : x))),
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
