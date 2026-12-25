import { Component, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { Book, BookFormat } from '@life-os/shared-types';
import { ToastService } from '../../core/toast.service';
import { PageBackgroundComponent } from '../../shared/page-background.component';
import { detectFormat, readCover, shrinkImage, temporaryUrl } from './book-file';
import { BookReaderComponent, positionKey } from './book-reader.component';
import { titleFromFileName } from './book-title';
import { BooksService } from './books.service';

const MAX_SIZE = 500 * 1024 * 1024; // same as the API

@Component({
  selector: 'app-books',
  standalone: true,
  imports: [FormsModule, PageBackgroundComponent, BookReaderComponent],
  styleUrl: './books.component.css',
  template: `
    <app-page-background theme="books" />
    <div class="relative mx-auto max-w-5xl p-6">
      @if (reading(); as r) {
        <app-book-reader [book]="r.book" [file]="r.file" (closed)="reading.set(null)" />
      } @else {
        <div class="mb-4 flex items-center justify-between">
          <div>
            <h1 class="text-2xl font-semibold">Książki</h1>
            <p class="text-sm text-slate-400">Twoja półka z książkami.</p>
          </div>
          @if (svc.driveConnected() && !svc.failed()) {
            <button class="lo-btn px-4" [disabled]="saving()" (click)="toggleForm()">{{ formOpen() ? '✕ Anuluj' : '+ Dodaj' }}</button>
          }
        </div>

        @if (!svc.driveConnected()) {
          <div class="lo-card mb-6 p-5 text-sm text-slate-300">
            <p class="mb-3">
              Pliki książek trafiają na Twój Dysk Google, do folderu „Książki Life.OS”.
              Ta zakładka zobaczy tylko pliki, które sama tam zapisze.
            </p>
            <button class="lo-btn px-4" (click)="svc.connectDrive()">Połącz Dysk Google</button>
          </div>
        }

        @if (formOpen()) {
          <form class="lo-card mb-6 flex flex-col gap-4 p-5 sm:flex-row" (ngSubmit)="submit()">
            <div class="preview mx-auto shrink-0 self-start sm:mx-0">
              @if (cover(); as c) {
                <img class="h-full w-full object-cover" [src]="c" alt="Podgląd okładki" />
              } @else {
                <span class="p-2 text-center text-xs text-slate-400">{{ readingCover() ? 'Szukam okładki…' : 'Podgląd okładki' }}</span>
              }
            </div>
            <div class="grid min-w-0 flex-1 content-start gap-3">
              @if (!editing()) {
                <label class="grid gap-1 text-sm text-slate-400">
                  Plik z książką (PDF, EPUB albo MOBI)
                  <input
                    class="lo-input" type="file" name="file" [disabled]="saving()" (change)="pickFile($event)"
                    accept=".pdf,.epub,.mobi,application/pdf,application/epub+zip,application/x-mobipocket-ebook,application/octet-stream"
                  />
                </label>
              }
              <input
                class="lo-input" placeholder="Tytuł (puste = z nazwy pliku)" aria-label="Tytuł" name="title" maxlength="300"
                [(ngModel)]="title" [disabled]="saving()"
              />
              <label class="grid gap-1 text-sm text-slate-400">
                Własna okładka (opcjonalnie)
                <input class="lo-input" type="file" name="cover" accept="image/*" [disabled]="saving()" (change)="pickCover($event)" />
              </label>
              @if (coverNote()) {
                <p class="text-sm text-slate-400">{{ coverNote() }}</p>
              }
              @if (formError()) {
                <p class="text-sm text-red-400" role="alert">{{ formError() }}</p>
              }
              @if (saving() && !editing()) {
                <progress class="w-full" max="100" [value]="progress()" aria-label="Postęp wysyłania"></progress>
              }
              <button type="submit" class="lo-btn" [disabled]="saving() || readingCover()">{{ submitLabel() }}</button>
            </div>
          </form>
        }

        @if (svc.failed()) {
          <div class="lo-card p-5 text-sm text-slate-300">
            Nie udało się wczytać książek.
            <button class="lo-btn-ghost ml-2" (click)="svc.load()">Spróbuj ponownie</button>
          </div>
        } @else {
          <ul class="shelves">
            @for (b of svc.books(); track b.id) {
              <li class="spot flex flex-col" [class.seen]="b.progress === 100" [style.--i]="$index">
                <div class="stand">
                  <span class="light"></span>
                  <button class="book" (click)="open(b)" [disabled]="!!busy()" [attr.aria-label]="'Otwórz: ' + b.title + progressLabel(b)">
                    <span class="art">
                      <span class="line-clamp-6 px-4 text-center text-sm font-semibold">{{ b.title }}</span>
                      @if (b.hasCover) {
                        <img class="absolute inset-0 h-full w-full object-cover" [src]="svc.coverUrl(b)" alt="" loading="lazy" (error)="hide($event)" />
                      }
                    </span>
                    <span class="binding"></span>
                    @if (b.progress === 100) {
                      <span class="tick" title="Przeczytana">
                        <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                      </span>
                    } @else if (b.progress) {
                      <span class="meter">
                        <span class="track"><span class="fill" [style.width.%]="b.progress"></span></span>
                        {{ b.progress }}%
                      </span>
                    }
                    @if (busy()?.id === b.id) {
                      <span class="absolute inset-0 flex items-center justify-center bg-black/60 text-lg font-semibold">{{ busy()?.percent }}%</span>
                    }
                  </button>
                </div>
                <span class="mt-10 line-clamp-2 text-sm font-medium" [class.text-slate-400]="b.progress === 100" [title]="b.title">{{ b.title }}</span>
                <div class="mt-auto flex items-center gap-1 pt-1 text-slate-400">
                  <span class="flex-1 text-xs uppercase text-amber-300/80">{{ b.format }}</span>
                  <button class="act hover:text-white" [disabled]="!!busy()" [attr.aria-label]="'Pobierz: ' + b.title" title="Pobierz" (click)="download(b)">
                    <svg viewBox="0 0 24 24"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 20h14" /></svg>
                  </button>
                  <button class="act hover:text-white" [disabled]="saving()" [attr.aria-label]="'Zmień: ' + b.title" title="Zmień tytuł lub okładkę" (click)="edit(b)">
                    <svg viewBox="0 0 24 24"><path d="M4 20l1-4L16 5l3 3L8 19zM13.5 7.5l3 3" /></svg>
                  </button>
                  <button class="act hover:text-red-400" [attr.aria-label]="'Usuń: ' + b.title" title="Usuń" (click)="remove(b)">
                    <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                </div>
              </li>
            } @empty {
              <li class="spot bare">
                <div class="stand flex h-48 items-center justify-center text-slate-400">
                  <span class="light"></span>
                  {{ svc.loading() ? 'Wczytuję…' : 'Nic tu jeszcze nie ma.' }}
                </div>
              </li>
            }
          </ul>
        }
      }
    </div>
  `,
})
export class BooksComponent implements OnInit {
  svc = inject(BooksService);
  private toast = inject(ToastService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  reading = signal<{ book: Book; file: Blob } | null>(null);
  /** The book being downloaded from Drive, to open or save it. */
  busy = signal<{ id: string; percent: number } | null>(null);

  formOpen = signal(false);
  editing = signal<Book | null>(null);
  saving = signal(false);
  progress = signal(0);
  readingCover = signal(false);
  formError = signal('');
  coverNote = signal('');
  /** Address of the preview: a new cover (data:) or the saved one. */
  cover = signal('');
  title = '';

  private file: { data: File; format: BookFormat } | null = null;
  private newCover: string | null = null;
  /** Already on Drive, but not on the shelf yet: a retry must not send it again. */
  private uploadedId: string | null = null;
  /** Grows with every pick, so a slow cover never replaces a newer one. */
  private pick = 0;

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => {
      const params = new URLSearchParams(fragment ?? '');
      const result = params.get('drive');
      if (!result) return;
      if (result === 'ok') this.svc.finishConnect(params.get('state') ?? '', params.get('code') ?? '');
      else this.toast.error('Dysk Google nie został połączony.');
      // Drop the fragment: the code works only once.
      this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
    });
  }

  ngOnInit(): void {
    this.svc.load();
  }

  toggleForm(): void {
    if (this.formOpen()) this.closeForm();
    else this.openForm(null);
  }

  edit(b: Book): void {
    this.openForm(b);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  private openForm(b: Book | null): void {
    this.closeForm();
    this.editing.set(b);
    this.title = b?.title ?? '';
    this.cover.set(b?.hasCover ? this.svc.coverUrl(b) : '');
    this.formOpen.set(true);
  }

  private closeForm(): void {
    this.pick++;
    this.file = null;
    this.newCover = null;
    this.uploadedId = null;
    this.readingCover.set(false);
    this.formError.set('');
    this.coverNote.set('');
    this.formOpen.set(false);
  }

  async pickFile(event: Event): Promise<void> {
    const data = (event.target as HTMLInputElement).files?.[0];
    if (!data) return;
    const pick = ++this.pick;
    // A title taken from the previous file goes away with that file.
    if (this.file && this.title === titleFromFileName(this.file.data.name)) this.title = '';
    this.file = null;
    this.uploadedId = null;
    this.setCover(null);
    this.formError.set('');
    this.coverNote.set('');
    if (data.size > MAX_SIZE) return this.formError.set('Ten plik jest za duży. Limit to 500 MB.');

    this.readingCover.set(true);
    try {
      const format = await detectFormat(data);
      if (pick !== this.pick) return;
      if (!format) return this.formError.set('To nie wygląda na książkę w formacie PDF, EPUB albo MOBI.');
      this.file = { data, format };
      this.title ||= titleFromFileName(data.name);
      const cover = await readCover(data, format).catch((err) => {
        console.warn('book cover', err);
        return null;
      });
      if (pick !== this.pick) return;
      this.setCover(cover);
      if (!cover) this.coverNote.set('Nie znalazłem okładki w tym pliku. Możesz wgrać własny obrazek.');
    } finally {
      if (pick === this.pick) this.readingCover.set(false);
    }
  }

  async pickCover(event: Event): Promise<void> {
    const image = (event.target as HTMLInputElement).files?.[0];
    if (!image) return;
    const pick = ++this.pick;
    this.readingCover.set(true);
    try {
      const cover = await shrinkImage(image);
      if (pick !== this.pick) return;
      this.setCover(cover);
      this.coverNote.set('');
    } catch {
      if (pick === this.pick) this.coverNote.set('Nie udało się wczytać tego obrazka. Wybierz plik JPG albo PNG.');
    } finally {
      if (pick === this.pick) this.readingCover.set(false);
    }
  }

  private setCover(cover: string | null): void {
    this.newCover = cover;
    this.cover.set(cover ? `data:image/jpeg;base64,${cover}` : '');
  }

  submitLabel(): string {
    if (this.editing()) return this.saving() ? 'Zapisuję…' : 'Zapisz';
    if (!this.saving()) return 'Dodaj';
    return this.progress() < 100 ? `Wysyłam na Dysk… ${this.progress()}%` : 'Zapisuję…';
  }

  async submit(): Promise<void> {
    if (this.saving() || this.readingCover()) return;
    this.formError.set('');
    const book = this.editing();
    if (!book && !this.file) return this.formError.set('Wybierz plik z książką.');
    if (book && !this.title.trim()) return this.formError.set('Podaj tytuł.');

    this.saving.set(true);
    try {
      if (book) await this.saveChanges(book);
      else await this.addBook(this.file!);
      this.closeForm();
    } catch (err) {
      this.svc.fileError(err, 'Nie udało się zapisać książki.');
      this.formError.set('Nie udało się zapisać książki. Spróbuj ponownie.');
    } finally {
      this.saving.set(false);
    }
  }

  private async addBook({ data, format }: { data: File; format: BookFormat }): Promise<void> {
    const title = this.title.trim() || titleFromFileName(data.name);
    const cover = this.newCover ?? undefined;
    this.progress.set(this.uploadedId ? 100 : 0);
    if (!this.uploadedId) {
      const { uploadUrl } = await firstValueFrom(this.svc.startUpload({ title, format, sizeBytes: data.size }));
      this.uploadedId = await this.svc.sendFile(uploadUrl, data, (p) => this.progress.set(p));
      this.progress.set(100);
    }
    await firstValueFrom(this.svc.save({ title, format, fileId: this.uploadedId, cover }));
    this.toast.success('Książka jest na półce.');
  }

  private async saveChanges(book: Book): Promise<void> {
    const title = this.title.trim();
    const changes = {
      ...(title !== book.title && { title }),
      ...(this.newCover && { cover: this.newCover }),
    };
    if (!Object.keys(changes).length) return;
    await firstValueFrom(this.svc.update(book.id, changes));
    this.toast.success('Zapisano zmiany.');
  }

  async open(b: Book): Promise<void> {
    const file = await this.fetchFile(b);
    if (file) this.reading.set({ book: b, file });
  }

  progressLabel(b: Book): string {
    if (b.progress === 100) return ' (przeczytana)';
    return b.progress ? ` (przeczytano ${b.progress}%)` : '';
  }

  async download(b: Book): Promise<void> {
    const file = await this.fetchFile(b);
    if (!file) return;
    const link = document.createElement('a');
    link.href = temporaryUrl(file);
    // Characters Windows does not allow in file names.
    link.download = `${b.title.replace(/[\\/:*?"<>|]+/g, ' ').trim()}.${b.format}`;
    link.click();
  }

  private async fetchFile(b: Book): Promise<Blob | null> {
    if (this.busy()) return null;
    this.busy.set({ id: b.id, percent: 0 });
    try {
      return await firstValueFrom(this.svc.file(b, (percent) => this.busy.set({ id: b.id, percent })));
    } catch (err) {
      this.svc.fileError(err, 'Nie udało się pobrać książki.');
      return null;
    } finally {
      this.busy.set(null);
    }
  }

  hide(event: Event): void {
    (event.target as HTMLElement).style.display = 'none';
  }

  remove(b: Book): void {
    if (!confirm(`Usunąć „${b.title}”? Plik trafi do kosza na Dysku Google.`)) return;
    if (this.editing()?.id === b.id) this.closeForm();
    this.svc.remove(b.id, () => localStorage.removeItem(positionKey(b.id)));
  }
}
