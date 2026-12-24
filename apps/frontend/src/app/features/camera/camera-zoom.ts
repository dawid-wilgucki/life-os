/** Digital zoom, with the same steps and limits as the desktop viewer. It never moves the camera. */
export interface ZoomView {
  /** 1–4. */
  zoom: number;
  /** Which part is visible, 0 (left/top) to 1 (right/bottom). */
  x: number;
  y: number;
}

export const FULL_VIEW: ZoomView = { zoom: 1, x: 0.5, y: 0.5 };
export const ZOOM_STEP = 0.25;
const MAX_ZOOM = 4;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function zoomTo(view: ZoomView, zoom: number): ZoomView {
  const next = clamp(zoom, 1, MAX_ZOOM);
  return next === 1 ? FULL_VIEW : { ...view, zoom: next };
}

/** Moves the picture with the pointer, by a distance given in parts of the frame's size. */
export function panBy(view: ZoomView, dx: number, dy: number): ZoomView {
  if (view.zoom <= 1) return view;
  const hidden = view.zoom - 1;
  return { ...view, x: clamp(view.x - dx / hidden, 0, 1), y: clamp(view.y - dy / hidden, 0, 1) };
}

/** For an element with `transform-origin: 0 0`. */
export function zoomTransform({ zoom, x, y }: ZoomView): string {
  if (zoom <= 1) return 'none';
  const offset = (part: number) => `${(-part * (zoom - 1) * 100).toFixed(3)}%`;
  return `translate(${offset(x)}, ${offset(y)}) scale(${zoom})`;
}
