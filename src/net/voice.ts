/** Marks a piece of speech. Ends in 15 like PACKED, which no match number does. */
export const VOICE = 0xef;
/** Nobody further away than this is heard, in metres. The server doesn't even send them. */
export const EARSHOT = 32;
/** Speech is sent at this rate, in pieces this long. */
export const RATE = 48000,
  PIECE = 960;
export const MAX_PIECE = 260;

/** To the server: marker, number, sound. From it, the speaker's seat comes before the number. */
export function packVoice(n: number, sound: Uint8Array, seat?: number) {
  const head = seat === undefined ? 3 : 4,
    b = new Uint8Array(head + sound.length);
  b[0] = VOICE;
  if (seat !== undefined) b[1] = seat;
  b[head - 2] = n & 255;
  b[head - 1] = (n >> 8) & 255;
  b.set(sound, head);
  return b;
}
export function readVoice(b: Uint8Array) {
  if (b[0] !== VOICE || b.length < 6) return null;
  return { seat: b[1], n: b[2] | (b[3] << 8), sound: b.slice(4) };
}

/** Puts pieces back in order. Waits a moment for a missing one, then goes on without it. */
export class Order {
  private next = -1;
  private held = new Map<number, { sound: Uint8Array; at: number }>();
  private heardAt = -Infinity;
  constructor(private wait = 45) {}

  add(n: number, sound: Uint8Array, now: number) {
    // After a silence, whatever comes first is the start.
    if (now - this.heardAt > 1000) {
      this.next = n;
      this.held.clear();
    }
    this.heardAt = now;
    const ahead = (n - this.next) & 0xffff;
    if (ahead >= 0x8000) return; // too late
    if (ahead > 100) {
      this.next = n;
      this.held.clear();
    }
    this.held.set(n, { sound, at: now });
  }
  /** What can be played now. Call it after adding and every frame. */
  take(now: number): Uint8Array[] {
    const out: Uint8Array[] = [];
    while (this.held.size) {
      const h = this.held.get(this.next);
      if (h) {
        out.push(h.sound);
        this.held.delete(this.next);
      } else {
        let first = Infinity;
        for (const v of this.held.values()) first = Math.min(first, v.at);
        if (now - first < this.wait) break;
      }
      this.next = (this.next + 1) & 0xffff;
    }
    return out;
  }
}

/** The loudest speech gets on average, and the highest any single moment may reach. */
const STEADY = 0.12,
  PEAK = 0.45;

/**
 * Keeps one person's voice at a bearable level whatever they send. Speech passes almost untouched. A shout is held to
 * the level of speech, and noise that never pauses, like music or a screaming microphone, is turned down further.
 */
export class Leveler {
  private gain = 1;
  private loud = 0; // mean square lately
  private long = 0; // share of the last few seconds spent at the limit
  private low = 0;
  private last = 0;

  process(x: Float32Array): Float32Array {
    const out = new Float32Array(x.length);
    let sum = 0;
    for (let i = 0; i < x.length; i++) {
      // Rumble and a constant offset carry no speech but can hide a lot of level.
      const v = Number.isFinite(x[i]) ? Math.max(-4, Math.min(4, x[i])) : 0;
      this.low = 0.988 * (this.low + v - this.last);
      this.last = v;
      out[i] = this.low;
      sum += this.low * this.low;
    }
    const now = sum / Math.max(1, x.length),
      secs = x.length / RATE;
    // Up at once, down slowly, so the gaps between words don't pump.
    this.loud = now > this.loud ? now : this.loud + (now - this.loud) * Math.min(1, secs / 0.25);
    const rms = Math.sqrt(this.loud);
    this.long += ((Math.sqrt(now) > STEADY * 0.7 ? 1 : 0) - this.long) * Math.min(1, secs / 2.5);
    const limit = STEADY * (1 - 0.65 * Math.max(0, Math.min(1, (this.long - 0.75) / 0.2))),
      want = Math.min(1, limit / Math.max(rms, 1e-6)),
      from = this.gain,
      // Down within a millisecond, back up over the whole piece.
      ramp = want < from ? 48 : out.length;
    for (let i = 0; i < out.length; i++) {
      const g = i >= ramp ? want : from + ((want - from) * i) / ramp;
      out[i] = PEAK * Math.tanh((out[i] * g) / PEAK);
    }
    this.gain = want;
    return out;
  }
}
