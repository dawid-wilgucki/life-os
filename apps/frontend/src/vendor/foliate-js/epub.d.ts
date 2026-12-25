import type { FoliateBook } from './foliate';

export class EPUB {
  constructor(loader: {
    loadText(name: string): Promise<string> | null;
    loadBlob(name: string, type?: string): Promise<Blob> | null;
    getSize(name: string): number;
  });
  init(): Promise<FoliateBook>;
}
