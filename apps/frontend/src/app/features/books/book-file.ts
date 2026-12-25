import type { BookFormat } from '@life-os/shared-types';
import type { FoliateBook } from '../../../vendor/foliate-js/foliate';

/** Thrown for books locked with DRM: they can be stored, but not read here. */
export class LockedBookError extends Error {}

/** An address of the file for a new tab or a download; it expires soon. */
export function temporaryUrl(file: Blob): string {
  const url = URL.createObjectURL(file);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return url;
}

/** The content decides, not the extension; null = not a supported book. */
export async function detectFormat(file: File): Promise<BookFormat | null> {
  const head = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
  if (head.includes('%PDF-')) return 'pdf';
  if (head.slice(60, 68) === 'BOOKMOBI') return 'mobi';
  const isZip = head.startsWith('PK\x03\x04');
  return isZip && (head.includes('application/epub+zip') || /\.epub$/i.test(file.name)) ? 'epub' : null;
}

/** Open an EPUB or MOBI. The libraries load only when they are needed. */
export async function openBook(file: Blob, format: BookFormat): Promise<FoliateBook> {
  return format === 'epub' ? openEpub(file) : openMobi(file);
}

async function openEpub(file: Blob): Promise<FoliateBook> {
  const [zip, { EPUB }] = await Promise.all([
    import('../../../vendor/foliate-js/vendor/zip.js'),
    import('../../../vendor/foliate-js/epub.js'),
  ]);
  zip.configure({ useWebWorkers: false });
  const entries = await new zip.ZipReader(new zip.BlobReader(file)).getEntries();
  const byName = new Map(entries.map((entry) => [entry.filename, entry]));
  const loadText = (name: string) => byName.get(name)?.getData(new zip.TextWriter()) ?? null;
  // Fonts may be scrambled too, but only DRM encrypts with AES.
  if ((await loadText('META-INF/encryption.xml'))?.includes('xmlenc#aes')) throw new LockedBookError();
  return new EPUB({
    loadText,
    loadBlob: (name, type) => byName.get(name)?.getData(new zip.BlobWriter(type)) ?? null,
    getSize: (name) => byName.get(name)?.uncompressedSize ?? 0,
  }).init();
}

async function openMobi(file: Blob): Promise<FoliateBook> {
  // First record: its offset is at byte 78, the encryption type 12 bytes in.
  const offset = new DataView(await file.slice(78, 82).arrayBuffer()).getUint32(0);
  const encryption = new DataView(await file.slice(offset + 12, offset + 14).arrayBuffer()).getUint16(0);
  if (encryption) throw new LockedBookError();
  const [{ unzlibSync }, { MOBI }] = await Promise.all([
    import('../../../vendor/foliate-js/vendor/fflate.js'),
    import('../../../vendor/foliate-js/mobi.js'),
  ]);
  return new MOBI({ unzlib: unzlibSync }).open(file);
}

const COVER_TIMEOUT_MS = 15_000;

/**
 * Small base64 JPEG of the cover (PDF: of the first page), null when there is
 * none. A damaged file can take minutes to search, so it gives up in time.
 */
export function readCover(file: Blob, format: BookFormat): Promise<string | null> {
  return Promise.race([
    findCover(file, format),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), COVER_TIMEOUT_MS)),
  ]);
}

async function findCover(file: Blob, format: BookFormat): Promise<string | null> {
  if (format === 'pdf') return pdfCover(file);
  const book = await openBook(file, format);
  try {
    const cover = await book.getCover();
    return cover?.size ? await shrinkImage(cover) : null;
  } finally {
    book.destroy?.();
  }
}

/** Start opening a PDF; the caller ends with task.destroy(). */
export async function openPdf(file: Blob) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

  // Reads only the parts the shown pages need, so big scans stay quick.
  const range = new pdfjs.PDFDataRangeTransport(file.size, null);
  range.requestDataRange = (begin: number, end: number) => {
    void file.slice(begin, end).arrayBuffer().then((data) => range.onDataRange(begin, new Uint8Array(data)));
  };
  const task = pdfjs.getDocument({
    range,
    rangeChunkSize: 1024 * 1024,
    disableAutoFetch: true,
    disableStream: true,
    isEvalSupported: false,
  });
  return { pdfjs, task };
}

async function pdfCover(file: Blob): Promise<string> {
  const { task } = await openPdf(file);
  try {
    const page = await (await task.promise).getPage(1);
    const { width } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (2 * MAX_WIDTH) / width });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
    return toJpeg(canvas, canvas.width, canvas.height);
  } finally {
    await task.destroy();
  }
}

const MAX_WIDTH = 360;
const MAX_HEIGHT = 540;
const MAX_BASE64 = 200_000; // same as the API

/** Any image the browser can show → small base64 JPEG. */
export async function shrinkImage(image: Blob): Promise<string> {
  const url = URL.createObjectURL(image);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // An SVG may have no size of its own.
    return toJpeg(img, img.naturalWidth || MAX_WIDTH, img.naturalHeight || MAX_HEIGHT);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toJpeg(source: CanvasImageSource, width: number, height: number): string {
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  // Usually 20-40 KB; only a very noisy scan needs the lower qualities.
  for (let quality = 0.8; ; quality -= 0.2) {
    const jpeg = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (jpeg.length <= MAX_BASE64 || quality < 0.3) return jpeg;
  }
}
