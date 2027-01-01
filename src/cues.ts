import { clamp, dist, type V3 } from './sim/math';

/** Seconds a mark lasts. */
const SHOT = 0.75,
  HIT = 1.5,
  /** Metres at which gunfire stops being marked. */
  FAR = 48,
  /** A bullet passing this close was meant for you. */
  CLOSE = 2.2;

interface Mark {
  el: HTMLElement;
  who: number;
  at: V3;
  life: number;
  full: number;
  power: number;
}

/** Pixels between the marks and the edges. The top leaves room for the score. */
const SIDE = 20,
  TOP = 84;

/**
 * Where a direction meets the edge of the screen: up is ahead, down is behind. The path is a rectangle with soft
 * corners, so a mark glides round them as you turn. `tilt` lays the mark along it.
 */
export function edge(a: number, w: number, h: number) {
  const rx = w / 2 - SIDE,
    ry = (h - TOP - SIDE) / 2;
  const at = (t: number) => {
    const x = Math.sin(t),
      y = -Math.cos(t),
      k = (Math.abs(x) ** 5 + Math.abs(y) ** 5) ** -0.2;
    return { x: w / 2 + x * k * rx, y: TOP + ry + y * k * ry };
  };
  const p = at(a),
    q = at(a + 0.01);
  return { ...p, tilt: Math.atan2(q.y - p.y, q.x - p.x) };
}

/** Metres between a point and the path of a bullet. */
export function passes(p: V3, from: V3, to: V3) {
  const dx = to.x - from.x,
    dy = to.y - from.y,
    dz = to.z - from.z;
  const k = clamp(
    ((p.x - from.x) * dx + (p.y - from.y) * dy + (p.z - from.z) * dz) / (dx * dx + dy * dy + dz * dz || 1),
    0,
    1,
  );
  return dist(p, { x: from.x + dx * k, y: from.y + dy * k, z: from.z + dz * k });
}
/** Clockwise turn from where you look to a place, in radians: 0 ahead, positive to the right. */
export function bearing(yaw: number, me: V3, at: V3) {
  const a = yaw - Math.atan2(me.x - at.x, me.z - at.z);
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * Thin marks at the screen edges for what you hear: dark for gunfire, orange when it was aimed at you, red for whoever hit
 * you. One mark per shooter, renewed by each shot, so a long burst is one steady mark.
 */
export class Cues {
  private shots: Mark[];
  private hits: Mark[];

  constructor(root: HTMLElement) {
    root.innerHTML = '<i class="shot"></i>'.repeat(5) + '<i class="hit"></i>'.repeat(4);
    const pool = (q: string): Mark[] =>
      [...root.querySelectorAll<HTMLElement>(q)].map(el => ({
        el,
        who: -1,
        at: { x: 0, y: 0, z: 0 },
        life: 0,
        full: 1,
        power: 0,
      }));
    this.shots = pool('.shot');
    this.hits = pool('.hit');
  }

  /** The same shooter's mark, else a free one, else the faintest. */
  private take(pool: Mark[], who: number) {
    return (
      pool.find(m => m.who === who && m.life > 0) ??
      pool.reduce((a, b) => (b.life * b.power < a.life * a.power ? b : a))
    );
  }

  shot(who: number, from: V3, me: V3, ends: V3[]) {
    const near = clamp(1 - dist(from, me) / FAR, 0, 1);
    if (!near) return;
    const chest = { x: me.x, y: me.y + 1.1, z: me.z },
      gun = { x: from.x, y: from.y + 1.4, z: from.z };
    const aimed = ends.some(e => passes(chest, gun, e) < CLOSE);
    const m = this.take(this.shots, who),
      power = aimed ? 0.6 : 0.2 + near * 0.3;
    // Someone else's fresher, louder shot isn't pushed out by a distant one.
    if (m.who !== who && m.life * m.power > power * SHOT) return;
    const still = m.who === who && m.life > 0 && m.el.classList.contains('aimed');
    m.el.classList.toggle('aimed', aimed || still);
    Object.assign(m, { who, at: { ...from }, life: SHOT, full: SHOT, power: still ? 0.6 : power });
  }

  hit(who: number, from: V3, dmg: number) {
    const m = this.take(this.hits, who);
    const power = clamp(0.55 + dmg / 120, 0, 0.85);
    Object.assign(m, { who, at: { ...from }, life: HIT, full: HIT, power });
  }

  clear() {
    for (const m of [...this.shots, ...this.hits]) {
      m.life = 0;
      m.el.style.opacity = '0';
    }
  }

  update(yaw: number, me: V3, dt: number) {
    for (const pool of [this.shots, this.hits])
      for (const m of pool) {
        if (m.life <= 0) continue;
        m.life = Math.max(0, m.life - dt);
        const a = bearing(yaw, me, m.at),
          fade = Math.min(1, (m.life / m.full) * 1.7);
        // Gunfire you are already facing needs no pointing out.
        const useful = pool === this.shots ? clamp((Math.abs(a) - 0.3) / 0.25, 0, 1) : 1;
        // A hit covers its shooter's gunfire mark.
        const covered = pool === this.shots && this.hits.some(h => h.life > 0.3 && h.who === m.who);
        m.el.style.opacity = covered ? '0' : (fade * m.power * useful).toFixed(2);
        const p = edge(a, innerWidth, innerHeight);
        m.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) rotate(${p.tilt.toFixed(3)}rad)`;
      }
  }
}
