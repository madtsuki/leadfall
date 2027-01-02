/** Keeps what is written over the world out of the way of who is in it. All in pixels on screen. */
export interface Patch {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export const CLEAR = {
  over: 0.12, // what is left of a mark that would lie over somebody
  aim: 0.35, // and of one right at the crosshair
  near: 30, // from the crosshair: this close it is down to `aim`
  far: 110, // and from here it is all there
  margin: 5, // room left round a body
};
export const patch = (x: number, bottom: number, w: number, h: number): Patch => ({
  x0: x - w / 2,
  y0: bottom - h,
  x1: x + w / 2,
  y1: bottom,
});
const meet = (a: Patch, b: Patch, m: number) =>
  a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.y0 < b.y1 + m && a.y1 > b.y0 - m;

/** How much of a mark to show, 0 to 1. `aimed` is the name of whoever you aim at, which belongs by the crosshair. */
export function clearance(mark: Patch, bodies: Patch[], mid: { x: number; y: number }, aimed = false) {
  if (bodies.some(b => meet(mark, b, CLEAR.margin))) return CLEAR.over;
  if (aimed) return 1;
  const dx = Math.max(mark.x0 - mid.x, 0, mid.x - mark.x1),
    dy = Math.max(mark.y0 - mid.y, 0, mid.y - mark.y1),
    k = (Math.hypot(dx, dy) - CLEAR.near) / (CLEAR.far - CLEAR.near);
  return CLEAR.aim + (1 - CLEAR.aim) * Math.min(1, Math.max(0, k));
}
/** Names shrink with whoever they are over, down to what can still be read. */
export const tagScale = (far: number) => Math.min(1, Math.max(0.72, 1 - (far - 10) * 0.014));
