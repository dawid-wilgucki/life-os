import { Injectable, inject, signal } from '@angular/core';
import type { SolarCurrentData, SolarHistory, SolarRange, SolarTokenRefreshResult } from '@life-os/shared-types';
import { Observable, catchError, finalize, shareReplay, throwError } from 'rxjs';
import { ApiService } from '../../core/api.service';

@Injectable({ providedIn: 'root' })
export class SolarService {
  // Goes through ApiService so the JWT interceptor attaches the session token.
  private api = inject(ApiService);

  /** Live readings; null until the first answer. Kept when a later read fails. */
  readonly current = signal<SolarCurrentData | null>(null);
  readonly failed = signal(false);
  readonly tokenRefreshing = signal(false);

  private history = new Map<string, Observable<SolarHistory>>();

  load(): void {
    this.api.get<SolarCurrentData>('/api/solar/current').subscribe({
      next: (r) => {
        this.current.set(r);
        this.failed.set(false);
      },
      error: () => this.failed.set(true),
    });
  }

  /** The same period is asked for once, until `forget`. */
  readHistory(range: SolarRange, date: string): Observable<SolarHistory> {
    const query = `range=${range}&date=${date}`;
    let answer = this.history.get(query);
    if (!answer) {
      answer = this.api.get<SolarHistory>(`/api/solar/history?${query}`).pipe(
        catchError((err) => {
          this.history.delete(query);
          return throwError(() => err);
        }),
        shareReplay(1),
      );
      this.history.set(query, answer);
    }
    return answer;
  }

  forget(range?: SolarRange): void {
    for (const query of this.history.keys()) {
      if (!range || query.startsWith(`range=${range}&`)) this.history.delete(query);
    }
  }

  /** Mints a new Solarman token on the server; `done` runs when it worked. */
  refreshToken(done: () => void): void {
    this.tokenRefreshing.set(true);
    this.api
      .get<SolarTokenRefreshResult>('/api/solar/token/refresh')
      .pipe(finalize(() => this.tokenRefreshing.set(false)))
      .subscribe({ next: done, error: () => this.failed.set(true) });
  }
}
