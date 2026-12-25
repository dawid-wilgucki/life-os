import { Component, ElementRef, HostListener, OnDestroy, afterNextRender, input, output, signal, viewChild } from '@angular/core';
import type { Book } from '@life-os/shared-types';
import type { FoliateBook, FoliateRenderer, FoliateTarget } from '../../../vendor/foliate-js/foliate';
import { LockedBookError, openBook } from './book-file';

export const positionKey = (id: string) => `lo_book_${id}`;

const PAPER = `
  html { background: #faf6ee; color: #1f2937; }
  body { line-height: 1.6; background: transparent !important; }
  img { max-width: 100%; }
`;

/** Reader for EPUB and MOBI; the browser itself shows PDFs. */
@Component({
  selector: 'app-book-reader',
  standalone: true,
  template: `
    <div class="mb-3 flex items-center gap-3">
      <button class="lo-btn-ghost shrink-0" (click)="closed.emit()">← Półka</button>
      <h1 class="min-w-0 flex-1 truncate text-lg font-semibold" [title]="book().title">{{ book().title }}</h1>
      @if (percent() !== null) {
        <span class="text-sm text-slate-400">{{ percent() }}%</span>
      }
    </div>
    @if (error()) {
      <p class="lo-card p-5 text-sm text-slate-300" role="alert">{{ error() }}</p>
    }
    <div #page class="page overflow-hidden rounded-lg shadow-2xl" [hidden]="error()"></div>
    @if (!error()) {
      <div class="mt-3 flex justify-center gap-3">
        <button class="lo-btn px-6" (click)="turn(-1)">← Wstecz</button>
        <button class="lo-btn px-6" (click)="turn(1)">Dalej →</button>
      </div>
    }
  `,
  styles: `
    .page {
      height: calc(100dvh - var(--top-bar-h) - var(--bottom-nav-h) - 11rem);
      min-height: 18rem;
      background: #faf6ee;
    }
  `,
})
export class BookReaderComponent implements OnDestroy {
  book = input.required<Book>();
  file = input.required<Blob>();
  closed = output<void>();

  percent = signal<number | null>(null);
  error = signal('');

  private page = viewChild.required<ElementRef<HTMLElement>>('page');
  private content?: FoliateBook;
  private renderer?: FoliateRenderer;
  private destroyed = false;

  constructor() {
    afterNextRender(() =>
      this.open().catch((err) => {
        console.error('book reader', err);
        this.error.set(
          err instanceof LockedBookError
            ? 'Ta książka ma zabezpieczenie DRM, więc nie da się jej tu otworzyć. Możesz ją pobrać.'
            : 'Nie udało się otworzyć tej książki. Plik może być uszkodzony. Możesz go pobrać.',
        );
      }),
    );
  }

  private async open(): Promise<void> {
    const book = await openBook(this.file(), this.book().format);
    const fixed = book.rendition?.layout === 'pre-paginated';
    const [{ SectionProgress }] = await Promise.all([
      import('../../../vendor/foliate-js/progress.js'),
      fixed ? import('../../../vendor/foliate-js/fixed-layout.js') : import('../../../vendor/foliate-js/paginator.js'),
    ]);
    if (this.destroyed) return book.destroy?.();

    this.content = book;
    const renderer = document.createElement(fixed ? 'foliate-fxl' : 'foliate-paginator') as FoliateRenderer;
    this.renderer = renderer;
    renderer.style.cssText = 'display:block;width:100%;height:100%';
    renderer.setAttribute('margin', '32px');

    const progress = new SectionProgress(book.sections, 1500, 1600);
    renderer.addEventListener('relocate', (e) => {
      const { index, fraction = 0, size = 1 } = (e as CustomEvent).detail;
      this.percent.set(Math.min(100, Math.round(progress.getProgress(index, fraction, size).fraction * 100)));
      // The renderer counts a position from the first page (0) to the last (1).
      const pages = Math.round(1 / size);
      const anchor = pages > 1 ? Math.min(1, (fraction * pages) / (pages - 1)) : 0;
      localStorage.setItem(positionKey(this.book().id), JSON.stringify({ index, anchor }));
    });
    renderer.addEventListener('load', (e) => {
      const { doc, index } = (e as CustomEvent).detail;
      this.wirePage(doc, index);
    });

    renderer.open(book);
    this.page().nativeElement.append(renderer);
    // Fixed pages keep their own look and have no setStyles.
    renderer.setStyles?.(PAPER);
    const saved = this.savedPosition();
    if (saved && book.sections[saved.index]) await renderer.goTo(saved);
    else await renderer.next();
  }

  /** Clicks and keys inside the book do not reach the app on their own. */
  private wirePage(doc: Document, index: number): void {
    doc.addEventListener('keydown', (e) => this.onKey(e));
    doc.addEventListener('click', (e) => {
      const link = (e.target as Element | null)?.closest?.('a[href]');
      if (!link || !this.content) return;
      e.preventDefault();
      const raw = link.getAttribute('href') ?? '';
      const href = this.content.sections[index]?.resolveHref?.(raw) ?? raw;
      if (/^https?:/i.test(href)) {
        window.open(href, '_blank', 'noopener,noreferrer');
      } else if (!this.content.isExternal?.(href)) {
        void Promise.resolve(this.content.resolveHref(href)).then((target) => target && this.renderer?.goTo(target));
      }
    });
  }

  private savedPosition(): FoliateTarget | null {
    try {
      const { index, anchor } = JSON.parse(localStorage.getItem(positionKey(this.book().id)) ?? '');
      return Number.isInteger(index) && typeof anchor === 'number' ? { index, anchor } : null;
    } catch {
      return null;
    }
  }

  turn(direction: 1 | -1): void {
    void (direction === 1 ? this.renderer?.next() : this.renderer?.prev());
  }

  @HostListener('window:keydown', ['$event'])
  onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight' || event.key === 'PageDown') this.turn(1);
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') this.turn(-1);
    else if (event.key === 'Escape') this.closed.emit();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    try {
      this.renderer?.destroy();
    } catch {
      // Closed before the first page was ready: nothing to clean up yet.
    }
    this.renderer?.remove();
    this.content?.destroy?.();
  }
}
