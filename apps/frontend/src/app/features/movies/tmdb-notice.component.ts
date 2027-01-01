import { Component } from '@angular/core';

/** Required by the TMDB terms of use wherever their data is shown. */
@Component({
  selector: 'app-tmdb-notice',
  standalone: true,
  template: `
    <footer class="mt-12 flex flex-wrap items-center gap-3 text-xs text-slate-500">
      Źródło opisów i zdjęć:
      <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer"><img src="icons/tmdb.svg" alt="TMDB" class="h-3" /></a>
      <span lang="en">This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
    </footer>
  `,
})
export class TmdbNoticeComponent {}
