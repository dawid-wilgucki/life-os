import type { FoliateBook } from './foliate';

export class SectionProgress {
  constructor(sections: FoliateBook['sections'], sizePerLoc: number, sizePerTimeUnit: number);
  getProgress(index: number, fractionInSection: number, pageFraction?: number): { fraction: number };
}
