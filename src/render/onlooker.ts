import type { V3 } from '../sim/math';
import { clamp, damp, dist, lerp, v3 } from '../sim/math';
import type { Player, World } from '../sim/world';

/** How long the camera stays with one fight before it may leave for a better one, in seconds. */
const STAY = 6;

/**
 * Who you see once you are out: a teammate still in it, or anyone once your whole team is out and the others play on.
 * Stays with `last` while it can, or goes `turn` players along from there, round and round.
 */
export function toWatch(w: World, last: number, turn = 0): Player | undefined {
  const up = watchable(w),
    at = Math.max(
      0,
      up.findIndex(p => p.id === last),
    );
  return up.length ? up[(((at + turn) % up.length) + up.length) % up.length] : undefined;
}
/** Everyone you may watch while you are out. */
export function watchable(w: World): Player[] {
  const me = w.players[0],
    mates = w.players.filter(p => p.team === me.team),
    out = w.teams > 2 && w.teamOut(me.team);
  return (out ? w.players : mates).filter(p => p.alive && !p.hidden);
}

/** Decides what the menu's camera looks at: wherever the match is being decided, without darting about. */
export class Onlooker {
  readonly at = v3(0, 1, 0);
  /** How far back to stand to have it all in the picture. */
  radius = 15;
  private who = -1;
  private since = 0;
  private fresh = true;

  reset() {
    this.fresh = true;
    this.who = -1;
  }

  /** How much is going on around this player. */
  private worth(w: World, id: number) {
    const p = w.players[id];
    if (!p.alive || p.hidden) return -Infinity;
    const foe = this.foe(w, id);
    let n = foe ? -dist(foe.pos, p.pos) : -60;
    if (w.carried(id) >= 0) n += 40;
    if (w.zone?.open) n -= dist(w.zoneAt(), p.pos) * 1.5;
    if (w.posts.length) n -= Math.min(...w.posts.map(q => dist(q.at, p.pos)));
    return n;
  }
  private foe(w: World, id: number) {
    const p = w.players[id];
    return w
      .enemies(p)
      .filter(q => q.alive && !q.hidden)
      .sort((a, b) => dist(a.pos, p.pos) - dist(b.pos, p.pos))[0];
  }

  /** `shown` is where everyone is drawn. */
  update(w: World, shown: readonly V3[], dt: number) {
    this.since += dt;
    const gone = this.who < 0 || !w.players[this.who].alive;
    if (gone ? this.since > 1.2 || this.fresh : this.since > STAY) {
      let best = -1,
        top = -Infinity;
      w.players.forEach((_, id) => {
        // Worth a little more for being in the picture already.
        const n = this.worth(w, id) + (id === this.who ? 8 : 0);
        if (n > top) {
          top = n;
          best = id;
        }
      });
      this.who = best;
      this.since = 0;
    }
    if (this.who < 0) return;
    const a = shown[this.who],
      foe = this.foe(w, this.who),
      b = foe ? shown[foe.id] : a,
      gap = Math.min(dist(a, b), 30),
      // The one being followed never leaves the picture, however far off the other is.
      far = dist(a, b),
      k = far < 20 ? 0.5 : Math.max(5, 10 - (far - 20) / 2) / far,
      x = lerp(a.x, b.x, k),
      z = lerp(a.z, b.z, k),
      // A little inwards shows more of the map than the wall behind it.
      inward = 1 - Math.min(0.15, 2 / Math.max(1, Math.hypot(x, z))),
      to = { x: x * inward, y: clamp(lerp(a.y, b.y, k), 0, 6), z: z * inward },
      wide = clamp(gap * 0.8, 10, 16),
      speed = this.fresh ? Infinity : 1.6;
    for (const q of ['x', 'y', 'z'] as const)
      this.at[q] = speed === Infinity ? to[q] : damp(this.at[q], to[q], speed, dt);
    this.radius = speed === Infinity ? wide : damp(this.radius, wide, speed, dt);
    this.fresh = false;
  }
}
