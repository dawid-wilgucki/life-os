import { Injectable, inject, signal } from '@angular/core';
import { Observable, defer, finalize, firstValueFrom, timeout } from 'rxjs';
import type {
  Episode, MatchMovieInput, Movie, SaveMovieInput, SaveProgressInput, TmdbHit, UpdateMovieInput, UpdateVideoInput,
} from '@life-os/shared-types';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ToastService } from '../../core/toast.service';
import { environment } from '../../../environments/environment';

const TIMEOUT_MS = 20_000;

@Injectable({ providedIn: 'root' })
export class MoviesService {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private toast = inject(ToastService);

  readonly movies = signal<Movie[]>([]);
  readonly loading = signal(false);
  readonly failed = signal(false);
  readonly loaded = signal(false);
  /** A new match has to wait, or the answer would clear it. */
  readonly unmatching = signal(false);

  /** Counts the changes, so a list read before one is not shown after it. */
  private changes = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** Changes go one at a time: an older answer must not replace a newer one. */
  private change<T>(request: Observable<T>, apply: (result: T) => void): Observable<T> {
    return defer(() => {
      this.changes++;
      const result = this.queue.then(async () => {
        const value = await firstValueFrom(request.pipe(timeout(TIMEOUT_MS)));
        this.changes++;
        apply(value);
        return value;
      });
      this.queue = result.catch(() => undefined);
      return result;
    });
  }

  load(): void {
    const changes = this.changes;
    this.loading.set(true);
    this.failed.set(false);
    this.api.get<Movie[]>('/api/movies').pipe(timeout(TIMEOUT_MS)).subscribe({
      next: (m) => {
        // Something was saved in the meantime: this list may be without it.
        if (changes !== this.changes) return void this.queue.then(() => this.load());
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
    return this.change(this.api.post<Movie>('/api/movies', input), (m) =>
      this.movies.update((all) => [m, ...all.filter((x) => x.id !== m.id)]),
    );
  }

  /** Titles in TMDB that fit the query. */
  lookup(query: string, year?: number) {
    return this.api.get<TmdbHit[]>('/api/movies/lookup', { q: query, ...(year && { year }) });
  }

  /** Takes the name, poster, description and cast from TMDB. */
  match(id: string, { tmdbType, tmdbId }: MatchMovieInput) {
    return this.change(this.api.put<Movie>(`/api/movies/${id}/match`, { tmdbType, tmdbId }), (m) => this.replace(m));
  }

  unmatch(id: string): void {
    this.unmatching.set(true);
    this.change(this.api.delete<Movie>(`/api/movies/${id}/match`), (m) => this.replace(m))
      .pipe(finalize(() => this.unmatching.set(false)))
      .subscribe({ error: () => this.toast.error('Nie udało się usunąć opisu.') });
  }

  /** Episodes of a season from TMDB. The browser keeps them for a day, so the address names the series. */
  episodes({ id, tmdbId }: Movie, season: number) {
    return this.api.get<Episode[]>(`/api/movies/${id}/seasons/${season}?tmdb=${tmdbId}`).pipe(timeout(TIMEOUT_MS));
  }

  updateVideo(videoId: string, input: UpdateVideoInput) {
    return this.change(this.api.patch<Movie>(`/api/movies/videos/${videoId}`, input), (m) => this.replace(m));
  }

  /** Moves the players of one entry to another; the first entry disappears. */
  merge(from: string, into: string) {
    return this.change(this.api.post<Movie>(`/api/movies/${from}/merge`, { into }), (m) => {
      this.movies.update((all) => all.filter((x) => x.id !== from));
      this.replace(m);
    });
  }

  private replace(movie: Movie): void {
    this.movies.update((all) => all.map((x) => (x.id === movie.id ? movie : x)));
  }

  patch(id: string, input: UpdateMovieInput) {
    return this.change(this.api.patch<Movie>(`/api/movies/${id}`, input), (m) => this.replace(m));
  }

  update(id: string, input: UpdateMovieInput): void {
    this.patch(id, input).subscribe({
      error: () => this.toast.error('Nie udało się zapisać zmiany.'),
    });
  }

  /**
   * Saves where the user stopped. A tab that is being closed cannot wait for the
   * other changes and needs a plain fetch with keepalive; the time in the request
   * keeps an older position from winning.
   */
  async saveProgress(videoId: string, { position, duration }: SaveProgressInput, closing = false): Promise<void> {
    const path = `/api/movies/videos/${videoId}/progress`;
    const body: SaveProgressInput = { position, duration, at: Date.now() };
    const apply = (movie: Movie | null) => movie && this.replace(movie);
    if (!closing) {
      await firstValueFrom(this.change(this.api.patch<Movie | null>(path, body), apply));
      return;
    }
    this.changes++;
    const res = await fetch(environment.apiBase + path, {
      method: 'PATCH',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.auth.token()}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Saving the position failed: ${res.status}`);
    this.changes++;
    if (res.status !== 204) apply(await res.json());
  }

  remove(id: string): void {
    this.change(this.api.delete(`/api/movies/${id}`), () =>
      this.movies.update((all) => all.filter((x) => x.id !== id)),
    ).subscribe({ error: () => this.toast.error('Nie udało się usunąć filmu.') });
  }
}
