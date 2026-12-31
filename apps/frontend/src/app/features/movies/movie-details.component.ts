import { Component, computed, input } from '@angular/core';
import type { MovieDetails } from '@life-os/shared-types';
import { tmdbImage } from './film-title';

/** Description and cast of a film, below the player. */
@Component({
  selector: 'app-movie-details',
  standalone: true,
  template: `
    <section class="lo-card relative overflow-hidden p-5">
      @if (backdrop(); as src) {
        <img class="absolute inset-0 h-full w-full object-cover opacity-20" [src]="src" alt="" loading="lazy" referrerpolicy="no-referrer" />
        <div class="absolute inset-0 bg-gradient-to-t from-slate-950 to-transparent"></div>
      }
      <div class="relative flex gap-5">
        @if (poster(); as src) {
          <img class="hidden h-60 w-40 shrink-0 rounded-lg object-cover sm:block" [src]="src" alt="" loading="lazy" referrerpolicy="no-referrer" />
        }
        <div class="min-w-0">
          @if (facts()) { <p class="text-sm text-slate-300">{{ facts() }}</p> }
          @if (d().genres.length) { <p class="mt-1 text-sm text-violet-300">{{ d().genres.join(', ') }}</p> }
          <p class="mt-3 text-sm leading-relaxed">{{ d().overview ?? 'TMDB nie ma opisu tego tytułu.' }}</p>
          @if (d().directors.length) {
            <p class="mt-3 text-sm text-slate-400">
              {{ d().seasons ? 'Twórcy' : 'Reżyseria' }}: <span class="text-slate-200">{{ d().directors.join(', ') }}</span>
            </p>
          }
          @if (d().originalTitle) {
            <p class="mt-1 text-sm text-slate-400">Tytuł oryginalny: <span class="text-slate-200">{{ d().originalTitle }}</span></p>
          }
        </div>
      </div>

      @if (cast().length) {
        <h2 class="relative mb-3 mt-6 font-semibold">Obsada</h2>
        <ul class="relative flex gap-4 overflow-x-auto pb-2">
          @for (person of cast(); track $index) {
            <li class="w-24 shrink-0 text-center">
              <span class="mx-auto flex h-24 w-24 items-center justify-center overflow-hidden rounded-full bg-slate-800 text-2xl">
                @if (person.src) {
                  <img class="h-full w-full object-cover" [src]="person.src" alt="" loading="lazy" referrerpolicy="no-referrer" />
                } @else { 👤 }
              </span>
              <span class="mt-2 block text-xs font-medium">{{ person.name }}</span>
              <span class="block text-xs text-slate-400">{{ person.character }}</span>
            </li>
          }
        </ul>
      }
    </section>
  `,
})
export class MovieDetailsComponent {
  d = input.required<MovieDetails>({ alias: 'details' });

  poster = computed(() => tmdbImage(this.d().poster, 'w342'));
  backdrop = computed(() => tmdbImage(this.d().backdrop, 'w780'));
  cast = computed(() => this.d().cast.map((p) => ({ ...p, src: tmdbImage(p.photo, 'w185') })));
  facts = computed(() => {
    const { year, runtime, rating, seasons } = this.d();
    return [
      year,
      runtime &&
        [runtime >= 60 && `${Math.floor(runtime / 60)} godz.`, runtime % 60 && `${runtime % 60} min`].filter(Boolean).join(' '),
      // Season 0 holds the extras.
      seasons && `Sezony: ${seasons.filter((s) => s.number > 0).length}`,
      rating && `★ ${rating.toLocaleString('pl-PL')}`,
    ].filter(Boolean).join(' · ');
  });
}
