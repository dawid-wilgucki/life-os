import { describe, expect, it } from 'vitest';
import { FULL_VIEW, panBy, zoomTo, zoomTransform } from './camera-zoom';

describe('camera zoom', () => {
  it('stays between 1 and 4 and forgets the position at 1', () => {
    expect(zoomTo(FULL_VIEW, 9).zoom).toBe(4);
    expect(zoomTo({ zoom: 2, x: 0, y: 1 }, 0.5)).toEqual(FULL_VIEW);
  });

  it('follows the pointer and stops at the edges', () => {
    const view = zoomTo(FULL_VIEW, 2);
    expect(panBy(view, 0.25, 0)).toEqual({ zoom: 2, x: 0.25, y: 0.5 });
    expect(panBy(view, -9, 9)).toEqual({ zoom: 2, x: 1, y: 0 });
    expect(panBy(FULL_VIEW, 1, 1)).toBe(FULL_VIEW);
  });

  it('never shows anything outside the picture', () => {
    expect(zoomTransform(FULL_VIEW)).toBe('none');
    expect(zoomTransform({ zoom: 2, x: 0, y: 1 })).toMatch(/^translate\(-?0\.000%, -100\.000%\) scale\(2\)$/);
  });
});
