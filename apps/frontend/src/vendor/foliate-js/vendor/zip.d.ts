export interface Entry {
  filename: string;
  uncompressedSize: number;
  getData<T>(writer: { getData(): Promise<T> | T }): Promise<T>;
}
export class BlobReader {
  constructor(blob: Blob);
}
export class ZipReader {
  constructor(reader: BlobReader);
  getEntries(): Promise<Entry[]>;
}
export class TextWriter {
  getData(): Promise<string>;
}
export class BlobWriter {
  constructor(type?: string);
  getData(): Promise<Blob>;
}
export function configure(options: { useWebWorkers: boolean }): void;
