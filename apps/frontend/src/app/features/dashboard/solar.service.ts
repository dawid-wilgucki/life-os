import { Injectable, inject, signal } from '@angular/core';
import type {
  SolarCurrentData,
  SolarInverterData,
  SolarStatus,
  SolarTokenRefreshResult,
} from '@life-os/shared-types';
import { ApiService } from '../../core/api.service';

@Injectable({ providedIn: 'root' })
export class SolarService {
  // Goes through ApiService so the JWT interceptor attaches the session token.
  private api = inject(ApiService);

  // Combined values for all installations.
  readonly powerNow = signal<number | null>(null);
  readonly energyToday = signal<number | null>(null);
  readonly energyTotal = signal<number | null>(null);
  readonly status = signal<SolarStatus>('unknown');
  readonly ratedKwp = signal<number | null>(null);
  // Per-installation data (inverters that could not be read have ok = false).
  readonly inverters = signal<SolarInverterData[]>([]);
  readonly tokenRefreshing = signal(false);
  readonly lastError = signal<string | null>(null);

  load(): void {
    this.api.get<SolarCurrentData>('/api/solar/current').subscribe({
      next: (r) => {
        this.powerNow.set(r.total.powerNow);
        this.energyToday.set(r.total.energyToday);
        this.energyTotal.set(r.total.energyTotal);
        this.status.set(r.total.status);
        this.ratedKwp.set(r.total.ratedKwp);
        this.inverters.set(r.inverters);
        this.lastError.set(null);
      },
      error: (e) => {
        // Solarman unavailable / not configured — hide the PV section.
        this.status.set('unknown');
        this.inverters.set([]);
        this.lastError.set(e?.error?.error ?? 'solarman_unavailable');
      },
    });
  }

  refreshToken(): void {
    this.tokenRefreshing.set(true);
    this.lastError.set(null);
    this.api.get<SolarTokenRefreshResult>('/api/solar/token/refresh').subscribe({
      next: (r) => {
        if (!r.success) this.lastError.set('token_refresh_failed');
        this.load();
      },
      error: () => {
        this.lastError.set('token_refresh_failed');
      },
      complete: () => this.tokenRefreshing.set(false),
    });
  }
}
