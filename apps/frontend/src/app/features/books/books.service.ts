import { HttpClient, HttpErrorResponse, HttpEvent, HttpEventType, HttpResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { Observable, filter, map, tap } from 'rxjs';
import type { Book, BookPosition, BookShelf, SaveBookInput, StartUploadInput, UpdateBookInput } from '@life-os/shared-types';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ToastService } from '../../core/toast.service';
import { environment } from '../../../environments/environment';

/** Google takes parts in multiples of 256 KB. */
const PART_STEP = 256 * 1024;

@Injectable({ providedIn: 'root' })
export class BooksService {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private toast = inject(ToastService);
  private http = inject(HttpClient);

  readonly books = signal<Book[]>([]);
  readonly driveConnected = signal(true);
  readonly loading = signal(false);
  readonly failed = signal(false);

  load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.api.get<BookShelf>('/api/books').subscribe({
      next: (shelf) => {
        this.books.set(shelf.books);
        this.driveConnected.set(shelf.driveConnected);
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      },
    });
  }

  /** Go to Google's consent screen; it comes back to /books. */
  connectDrive(): void {
    this.api.post<{ url: string }>('/api/books/drive/connect').subscribe({
      next: ({ url }) => (window.location.href = url),
      error: () => this.toast.error('Nie udało się połączyć z Google. Spróbuj ponownie.'),
    });
  }

  finishConnect(state: string, code: string): void {
    this.api.post<void>('/api/books/drive/finish', { state, code }).subscribe({
      next: () => {
        this.toast.success('Dysk Google połączony.');
        this.load();
      },
      error: (err: HttpErrorResponse) =>
        this.toast.error(
          err.error?.error === 'drive_access_missing'
            ? 'Zaznacz na ekranie Google zgodę na dostęp do Dysku i spróbuj ponownie.'
            : 'Nie udało się połączyć Dysku. Spróbuj ponownie.',
        ),
    });
  }

  startUpload(input: StartUploadInput) {
    return this.api.post<{ uploadUrl: string }>('/api/books/upload', input);
  }

  /**
   * Send the file straight to Drive and return its id there. It goes in parts,
   * because the service worker hides the progress of a single big request.
   * Plain fetch: Google must not see our session header.
   */
  async sendFile(uploadUrl: string, file: Blob, onProgress: (percent: number) => void): Promise<string> {
    const part = Math.max(1, Math.ceil(file.size / 20 / PART_STEP / 4)) * 4 * PART_STEP;
    let start = 0;
    for (;;) {
      const end = Math.min(start + part, file.size);
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Range': `bytes ${start}-${end - 1}/${file.size}` },
        body: file.slice(start, end),
      });
      if (res.ok) return ((await res.json()) as { id: string }).id;
      // 308 = "go on"; Range says how much Google has kept so far.
      if (res.status !== 308) throw new Error(`Drive upload failed: ${res.status}`);
      const kept = res.headers.get('Range')?.match(/-(\d+)$/);
      start = kept ? Number(kept[1]) + 1 : end;
      onProgress(Math.round((100 * start) / file.size));
    }
  }

  save(input: SaveBookInput) {
    return this.api
      .post<Book>('/api/books', input)
      .pipe(tap((b) => this.books.update((all) => [b, ...all.filter((x) => x.id !== b.id)])));
  }

  update(id: string, input: UpdateBookInput) {
    return this.api
      .patch<Book>(`/api/books/${id}`, input)
      .pipe(tap((b) => this.books.update((all) => all.map((x) => (x.id === id ? b : x)))));
  }

  /**
   * Save the reading progress. The shelf shows it at once. Plain fetch with
   * keepalive, so the last page is saved also when the app is being closed.
   */
  async saveProgress(id: string, input: { progress: number; position?: BookPosition }): Promise<void> {
    this.books.update((all) => all.map((x) => (x.id === id ? { ...x, ...input } : x)));
    const res = await fetch(`${environment.apiBase}/api/books/${id}`, {
      method: 'PATCH',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.auth.token()}` },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(`Saving the progress failed: ${res.status}`);
  }

  remove(id: string, onDone: () => void): void {
    this.api.delete(`/api/books/${id}`).subscribe({
      next: () => {
        this.books.update((all) => all.filter((x) => x.id !== id));
        onDone();
      },
      error: (err) => this.fileError(err, 'Nie udało się usunąć książki.'),
    });
  }

  /** The book file, through the Worker. */
  file(book: Book, onProgress: (percent: number) => void): Observable<Blob> {
    return this.http
      .get(`${environment.apiBase}/api/books/${book.id}/file`, {
        responseType: 'blob',
        observe: 'events',
        reportProgress: true,
      })
      .pipe(withProgress(book.sizeBytes, onProgress));
  }

  /** <img> cannot send the session header, so the address carries the token. */
  coverUrl(book: Book): string {
    const token = encodeURIComponent(this.auth.token() ?? '');
    return `${environment.apiBase}/api/books/${book.id}/cover?v=${encodeURIComponent(book.updatedAt)}&token=${token}`;
  }

  /** Explain a failed Drive operation. */
  fileError(err: unknown, fallback: string): void {
    const status = err instanceof HttpErrorResponse ? err.status : 0;
    if (status === 409) {
      this.driveConnected.set(false);
      this.toast.error('Połączenie z Dyskiem Google wygasło. Połącz go ponownie.');
    } else if (status === 404) {
      this.toast.error('Tego pliku nie ma już na Dysku Google.');
    } else {
      this.toast.error(fallback);
    }
  }
}

/** Report percents while a file comes down, then emit it. */
function withProgress(size: number, onProgress: (percent: number) => void) {
  return (events: Observable<HttpEvent<Blob>>): Observable<Blob> =>
    events.pipe(
      tap((e) => {
        if (e.type === HttpEventType.DownloadProgress) onProgress(Math.min(100, Math.round((100 * e.loaded) / size)));
      }),
      filter((e) => e.type === HttpEventType.Response),
      map((e) => (e as HttpResponse<Blob>).body!),
    );
}
