import type { BookPosition } from '@life-os/shared-types';
import { openPdf } from './book-file';

export interface PdfView {
  turn(direction: 1 | -1): void;
  zoom(direction: 1 | -1): void;
  destroy(): void;
}

/** Called after every move, with the share of the book read so far (0-1). */
export type OnMove = (position: BookPosition, fraction: number, atEnd: boolean) => void;

/** Show a PDF as one long scroll of pages. `host` has to be positioned. */
export async function openPdfView(host: HTMLElement, file: Blob, start: BookPosition | null, onMove: OnMove): Promise<PdfView> {
  const { pdfjs, task } = await openPdf(file);
  try {
    const pdf = await task.promise;
    // The viewer takes the library from this global.
    (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
    const { EventBus, PDFViewer } = await import('pdfjs-dist/legacy/web/pdf_viewer.mjs');

    const container = document.createElement('div');
    container.className = 'pdf-scroll';
    container.tabIndex = 0;
    container.append(document.createElement('div'));
    container.firstElementChild!.className = 'pdfViewer';
    host.append(container);

    const eventBus = new EventBus();
    // Only the picture of a page: the text and form layers need the library's
    // global stylesheet, which would change the rest of the app.
    const viewer = new PDFViewer({
      container,
      eventBus,
      textLayerMode: 0,
      annotationMode: pdfjs.AnnotationMode.DISABLE,
      removePageBorders: true,
    });
    const pageDiv = (index: number) => viewer.getPageView(index)?.div as HTMLElement | undefined;

    let ready = false;
    const report = () => {
      if (!ready || !container.clientHeight) return;
      let index = viewer.currentPageNumber - 1;
      while (index > 0 && pageDiv(index)!.offsetTop > container.scrollTop) index--;
      const { offsetTop, offsetHeight } = pageDiv(index)!;
      const anchor = Math.min(1, Math.max(0, (container.scrollTop - offsetTop) / offsetHeight));
      const atEnd = container.scrollTop + container.clientHeight >= container.scrollHeight - 4;
      onMove({ index, anchor }, viewer.currentPageNumber / pdf.numPages, atEnd);
    };
    let zoom = 1; // 1 = as wide as the window
    const fit = () => {
      if (!container.clientWidth) return;
      viewer.currentScaleValue = 'page-width';
      if (zoom > 1) viewer.currentScale *= zoom;
    };
    const resize = new ResizeObserver(() => ready && fit());

    eventBus.on('pagesinit', () => {
      fit();
      const page = start && pageDiv(start.index);
      if (page) {
        viewer.currentPageNumber = start.index + 1;
        container.scrollTop = page.offsetTop + start.anchor * page.offsetHeight;
      }
      ready = true;
      resize.observe(container);
      container.focus({ preventScroll: true });
      viewer.update();
      report();
    });
    eventBus.on('updateviewarea', report);
    viewer.setDocument(pdf);

    return {
      turn: (direction) => void (direction === 1 ? viewer.nextPage() : viewer.previousPage()),
      zoom: (direction) => {
        zoom = Math.min(4, Math.max(1, zoom * (direction === 1 ? 1.25 : 0.8)));
        fit();
      },
      destroy: () => {
        ready = false;
        resize.disconnect();
        viewer.setDocument(null as never);
        container.remove();
        void task.destroy();
      },
    };
  } catch (err) {
    void task.destroy();
    throw err;
  }
}
