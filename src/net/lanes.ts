/** Something that carries small messages. It may lose them, delay them or deliver them out of order. */
export interface Lane {
  send: (b: Uint8Array) => void;
  /** Bytes still waiting to leave, if it can tell. */
  waiting: () => number;
  open: () => boolean;
  /** Used ahead of the others for as long as it works. */
  first?: boolean;
}

/**
 * Spreads messages over several connections. On TCP one lost packet holds back everything behind it, but only on its
 * own connection, so traffic moves to the others until that one catches up.
 */
export class Lanes {
  private list: { lane: Lane; out: { id: number; at: number }[] }[] = [];
  private next = 0;

  add(lane: Lane) {
    this.list.push({ lane, out: [] });
  }
  remove(lane: Lane) {
    this.list = this.list.filter(l => l.lane !== lane);
  }
  get count() {
    return this.list.filter(l => l.lane.open()).length;
  }
  /** Whether the fast one is there and getting answers. */
  fast(now: number) {
    return this.list.some(l => l.lane.first && l.lane.open() && !(l.out.length && now - l.out[0].at > 700));
  }
  /** `late`: how long an answer may take before its lane counts as held up, in ms. */
  send(id: number, b: Uint8Array, now: number, late: number) {
    let best: (typeof this.list)[number] | null = null,
      top = -Infinity;
    for (let k = 0; k < this.list.length; k++) {
      const l = this.list[(this.next + k) % this.list.length];
      if (!l.lane.open()) continue;
      const age = l.out.length ? now - l.out[0].at : 0,
        // One that may lose messages is only in trouble when nothing at all gets through.
        slow = age > (l.lane.first ? Math.max(700, late * 3) : late);
      const score = (l.lane.first && !slow ? 1e6 : 0) - k * 0.01 - (slow ? age : 0) - l.lane.waiting() * 0.1;
      if (score > top) {
        top = score;
        best = l;
      }
    }
    if (!best) return false;
    this.next = (this.list.indexOf(best) + 1) % this.list.length;
    best.out.push({ id, at: now });
    if (best.out.length > 600) best.out.shift();
    best.lane.send(b);
    return true;
  }
  /** For something that is no use late and needs no answer: speech. Dropped when everything is backed up. */
  loose(b: Uint8Array, now: number) {
    let best: Lane | null = null,
      top = -Infinity;
    for (const l of this.list) {
      if (!l.lane.open() || l.lane.waiting() > 6000) continue;
      const age = l.out.length ? now - l.out[0].at : 0,
        score = (l.lane.first && age < 700 ? 1e6 : 0) - age - l.lane.waiting();
      if (score > top) {
        top = score;
        best = l.lane;
      }
    }
    best?.send(b);
  }
  /** Forgets messages known to have arrived. */
  got(arrived: (id: number) => boolean) {
    for (const l of this.list) {
      // In order on each lane: once one is in, everything sent before it on that lane is too.
      let i = l.out.length - 1;
      while (i >= 0 && !arrived(l.out[i].id)) i--;
      if (i >= 0) l.out.splice(0, i + 1);
    }
  }
  clear() {
    for (const l of this.list) l.out = [];
  }
}
