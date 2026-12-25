import { Component, ElementRef, HostListener, OnDestroy, OnInit, afterNextRender, inject, input, output, signal, viewChild } from '@angular/core';
import type { Book, BookPosition } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import type { FoliateBook, FoliateRenderer } from '../../../vendor/foliate-js/foliate';
import { LockedBookError, openBook, temporaryUrl } from './book-file';
import { BooksService } from './books.service';
import { type PdfView, openPdfView } from './pdf-view';

/** Places saved in this browser, from before they went to the database. */
export const positionKey = (id: string) => `lo_book_${id}`;

const PAPER = `
  html { background: #faf6ee; color: #1f2937; }
  body { line-height: 1.6; background: transparent !important; }
  img { max-width: 100%; }
`;

const SAVE_DELAY_MS = 1000;

/** Reader for all the formats; it also keeps the reading progress. */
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
      @if (canOpenTab) {
        <button class="lo-btn-ghost shrink-0" title="Otwórz w przeglądarce PDF" (click)="openTab()">Nowa karta ↗</button>
      }
    </div>
    @if (error()) {
      <p class="lo-card p-5 text-sm text-slate-300" role="alert">{{ error() }}</p>
    }
    <div #page class="page relative overflow-hidden rounded-lg shadow-2xl" [hidden]="error()"></div>
    @if (!error()) {
      <div class="mt-3 flex flex-wrap items-center justify-center gap-3">
        <button class="lo-btn px-6" (click)="turn(-1)">← Wstecz</button>
        <button class="lo-btn px-6" (click)="turn(1)">Dalej →</button>
        @if (pdf(); as p) {
          <button class="lo-btn-ghost" aria-label="Pomniejsz" title="Pomniejsz" (click)="p.zoom(-1)">A−</button>
          <button class="lo-btn-ghost" aria-label="Powiększ" title="Powiększ" (click)="p.zoom(1)">A+</button>
        }
        @if (finished()) {
          <button class="lo-btn-ghost" (click)="setFinished(false)">Cofnij „Przeczytane”</button>
        } @else {
          <button class="lo-btn-ghost" (click)="setFinished(true); closed.emit()">✓ Przeczytane</button>
        }
      </div>
    }
  `,
  styles: `
    .page {
      height: calc(100dvh - var(--top-bar-h) - var(--bottom-nav-h) - 11rem);
      min-height: 18rem;
      background: #faf6ee;
    }
    /* PDF pages: the few rules the viewer cannot work without. */
    :host ::ng-deep {
      .pdf-scroll { position: absolute; inset: 0; overflow: auto; background: #3f3a34; outline: none; }
      .pdfViewer { --scale-factor: 1; --page-margin: 8px auto; --page-border: 0; }
      .pdfViewer .page { position: relative; margin: 8px auto; overflow: hidden; background: #fff; box-sizing: content-box; }
      .pdfViewer .canvasWrapper { width: 100%; height: 100%; overflow: hidden; }
      .pdfViewer canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
    }
  `,
})
export class BookReaderComponent implements OnInit, OnDestroy {
  book = input.required<Book>();
  file = input.required<Blob>();
  closed = output<void>();

  percent = signal<number | null>(null);
  finished = signal(false);
  error = signal('');
  pdf = signal<PdfView | null>(null);

  private page = viewChild.required<ElementRef<HTMLElement>>('page');
  private content?: FoliateBook;
  private renderer?: FoliateRenderer;
  private destroyed = false;

  private svc = inject(BooksService);
  private toast = inject(ToastService);
  private position?: BookPosition;
  // A book opened on its last page is not finished again by itself.
  private atEnd = true;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saveFailed = false;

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

  ngOnInit(): void {
    this.finished.set(this.book().progress === 100);
  }

  get canOpenTab(): boolean {
    return this.book().format === 'pdf' && navigator.pdfViewerEnabled;
  }

  openTab(): void {
    window.open(temporaryUrl(this.file()), '_blank');
  }

  private async open(): Promise<void> {
    if (this.book().format === 'pdf') {
      const view = await openPdfView(this.page().nativeElement, this.file(), this.savedPosition(), (...move) => this.moved(...move));
      if (this.destroyed) view.destroy();
      else this.pdf.set(view);
      return;
    }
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
      // Two fixed pages side by side: the renderer names only the left one.
      const lastShown = fixed && this.showsLast(index) ? book.sections.length - 1 : index;
      const read = progress.getProgress(lastShown, fraction, size).fraction;
      // The renderer counts a position from the first page (0) to the last (1).
      const pages = Math.round(1 / size);
      const anchor = pages > 1 ? Math.min(1, (fraction * pages) / (pages - 1)) : 0;
      this.moved({ index, anchor }, read, read > 1 - 1e-6);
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

  private showsLast(index: number): boolean {
    const { clientWidth, clientHeight } = this.page().nativeElement;
    const { sections } = this.content!;
    const spread = (i: number) => this.renderer?.getSpreadOf?.(sections[i])?.index;
    return clientWidth >= clientHeight && spread(index) === spread(sections.length - 1);
  }

  private moved(position: BookPosition, read: number, atEnd: boolean): void {
    this.position = position;
    this.percent.set(atEnd ? 100 : Math.min(99, Math.max(1, Math.round(read * 100))));
    if (atEnd && !this.atEnd) this.finished.set(true);
    this.atEnd = atEnd;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  setFinished(finished: boolean): void {
    this.finished.set(finished);
    this.save();
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const progress = this.finished() ? 100 : Math.min(99, this.percent() ?? 1);
    this.svc.saveProgress(this.book().id, { progress, position: this.position }).then(
      () => (this.saveFailed = false),
      () => {
        if (!this.saveFailed) this.toast.error('Nie udało się zapisać postępu czytania.');
        this.saveFailed = true;
      },
    );
  }

  /** Save now what still waits: the app may be closing. */
  @HostListener('window:pagehide')
  @HostListener('document:visibilitychange')
  flush(): void {
    if (this.saveTimer) this.save();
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

  private savedPosition(): BookPosition | null {
    const saved = this.book().position;
    if (saved) return saved;
    try {
      const { index, anchor } = JSON.parse(localStorage.getItem(positionKey(this.book().id)) ?? '');
      return Number.isInteger(index) && typeof anchor === 'number' ? { index, anchor } : null;
    } catch {
      return null;
    }
  }

  turn(direction: 1 | -1): void {
    const pdf = this.pdf();
    if (pdf) return pdf.turn(direction);
    void (direction === 1 ? this.renderer?.next() : this.renderer?.prev());
  }

  @HostListener('window:keydown', ['$event'])
  onKey(event: KeyboardEvent): void {
    // A PDF scrolls, so PageUp and PageDown already work there.
    if (event.key === 'ArrowRight' || (event.key === 'PageDown' && !this.pdf())) this.turn(1);
    else if (event.key === 'ArrowLeft' || (event.key === 'PageUp' && !this.pdf())) this.turn(-1);
    else if (event.key === 'Escape') this.closed.emit();
  }

  ngOnDestroy(): void {
    this.flush();
    this.destroyed = true;
    this.pdf()?.destroy();
    try {
      this.renderer?.destroy();
    } catch {
      // Closed before the first page was ready: nothing to clean up yet.
    }
    this.renderer?.remove();
    this.content?.destroy?.();
  }
}
