import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { DomSanitizer } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import type { Movie, MovieStatus } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { type MovieDraft, parseEmbed, readDraft, toHttps } from './movie-link';
import { MoviesService } from './movies.service';

const EMPTY: MovieDraft = { title: '', pageUrl: '', embedUrl: '', posterUrl: '' };

@Component({
  selector: 'app-movies',
  standalone: true,
  imports: [FormsModule, PageBackgroundComponent],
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
            class="aspect-video w-full rounded-lg bg-black"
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
      } @else {
        <!-- List -->
        <div class="mb-4 flex items-center justify-between">
          <div>
            <h1 class="text-2xl font-semibold">Filmy</h1>
            <p class="text-sm text-slate-400">Twoja lista do obejrzenia.</p>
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
              class="rounded-full px-3 py-1 text-sm transition"
              [class]="tab() === t.status ? 'bg-surface-800 text-white' : 'text-slate-400 hover:text-white'"
              [attr.aria-pressed]="tab() === t.status"
              (click)="tab.set(t.status)"
            >{{ t.label }} ({{ count(t.status) }})</button>
          }
        </div>

        @if (svc.failed()) {
          <div class="lo-card p-5 text-sm text-slate-300">
            Nie udało się wczytać filmów.
            <button class="lo-btn-ghost ml-2" (click)="svc.load()">Spróbuj ponownie</button>
          </div>
        } @else {
          <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            @for (m of visible(); track m.id) {
              <div class="lo-card relative flex flex-col overflow-hidden">
                <button class="group block text-left" (click)="open(m)" [attr.aria-label]="'Oglądaj: ' + m.title">
                  <span class="relative flex aspect-[2/3] items-center justify-center bg-surface-800 text-5xl">
                    🎬
                    @if (m.posterUrl) {
                      <img
                        class="absolute inset-0 h-full w-full object-cover" [src]="m.posterUrl" alt=""
                        loading="lazy" referrerpolicy="no-referrer" (error)="hide($event)"
                      />
                    }
                    <span class="absolute inset-0 flex items-center justify-center bg-black/50 text-4xl text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">▶</span>
                  </span>
                  <span class="line-clamp-2 block px-3 pt-2 text-sm font-medium" [title]="m.title">{{ m.title }}</span>
                </button>
                <div class="mt-auto flex items-center justify-between px-3 pb-2 pt-1 text-xs text-slate-500">
                  <span>{{ progress(m) }}</span>
                  <button class="px-1 transition hover:text-red-400" [attr.aria-label]="'Usuń: ' + m.title" (click)="remove(m)">✕</button>
                </div>
              </div>
            } @empty {
              @if (!svc.loading()) {
                <p class="col-span-full text-slate-500">Nic tu jeszcze nie ma.</p>
              }
            }
          </div>
        }
      }
    </div>
  `,
})
export class MoviesComponent implements OnInit {
  svc = inject(MoviesService);
  private toast = inject(ToastService);
  private sanitizer = inject(DomSanitizer);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  readonly tabs: { status: MovieStatus; label: string }[] = [
    { status: 'to_watch', label: 'Do obejrzenia' },
    { status: 'watching', label: 'W trakcie' },
    { status: 'watched', label: 'Obejrzane' },
  ];
  tab = signal<MovieStatus>('to_watch');
  visible = computed(() => this.svc.movies().filter((m) => m.status === this.tab()));

  playingId = signal<string | null>(null);
  playing = computed(() => this.svc.movies().find((m) => m.id === this.playingId()));
  // Goes through a plain string first: saving an episode replaces the movie
  // object, and a new SafeResourceUrl would reload the player mid-film.
  private playerUrl = computed(() => toHttps(this.playing()?.embedUrl ?? ''));
  playerSrc = computed(() => {
    const url = this.playerUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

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
    this.svc.save({ title, embedUrl, pageUrl, posterUrl }).subscribe({
      next: (m) => {
        this.saving.set(false);
        this.showForm.set(false);
        this.tab.set(m.status);
        this.toast.success('Zapisano film.');
      },
      error: () => {
        this.saving.set(false);
        this.formError.set('Nie udało się zapisać filmu. Spróbuj ponownie.');
      },
    });
  }

  count(status: MovieStatus): number {
    return this.svc.movies().filter((m) => m.status === status).length;
  }

  open(m: Movie): void {
    this.playingId.set(m.id);
    if (m.status === 'to_watch') this.setStatus(m, 'watching');
  }

  markWatched(m: Movie): void {
    this.setStatus(m, 'watched');
    this.playingId.set(null);
  }

  /** Switches the tab too, so the film is still in view when the list comes back. */
  setStatus(m: Movie, status: MovieStatus): void {
    this.svc.update(m.id, { status });
    this.tab.set(status);
  }

  setNumber(m: Movie, key: 'season' | 'episode', event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.checkValidity()) return this.toast.error('Podaj liczbę całkowitą.');
    this.svc.update(m.id, { [key]: input.value === '' ? null : input.valueAsNumber });
  }

  progress(m: Movie): string {
    return [m.season != null && `S${m.season}`, m.episode != null && `O${m.episode}`].filter(Boolean).join(' ');
  }

  hide(event: Event): void {
    (event.target as HTMLElement).style.display = 'none';
  }

  remove(m: Movie): void {
    if (confirm(`Usunąć „${m.title}” z listy?`)) this.svc.remove(m.id);
  }
}
