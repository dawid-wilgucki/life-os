// The part of foliate-js the bookshelf uses. The library ships no types.

export interface FoliateTarget {
  index: number;
  anchor?: number | ((doc: Document) => unknown);
}

export interface FoliateBook {
  sections: { size: number; linear?: string; resolveHref?(href: string): string }[];
  rendition?: { layout?: string };
  getCover(): Promise<Blob | null | undefined>;
  resolveHref(href: string): FoliateTarget | null | Promise<FoliateTarget | null>;
  isExternal?(href: string): boolean;
  destroy?(): void;
}

/** <foliate-paginator> (text) or <foliate-fxl> (fixed pages). */
export interface FoliateRenderer extends HTMLElement {
  open(book: FoliateBook): void;
  goTo(target: FoliateTarget): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  setStyles?(css: string): void;
  /** Fixed pages only. */
  getSpreadOf?(section: FoliateBook['sections'][number]): { index: number } | undefined;
  destroy(): void;
}
