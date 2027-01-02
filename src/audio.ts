import type { WeaponId } from './sim/config';
import { clamp, type V3 } from './sim/math';

type Out = AudioNode | null;
/** Where a sound comes from: a place in the world, your own body (null), or the interface. */
type From = V3 | null | 'ui';

/**
 * How far each sound carries. `ref` is where it starts to fade in metres, `roll` how fast it fades after that.
 * Shots cross the map; footsteps tell you about the next room.
 */
const CARRY: Record<string, [ref: number, roll: number]> = {
  shot: [7, 0.9],
  step: [3.5, 1.5],
  land: [4, 1.4],
  slide: [4, 1.4],
  impact: [2.5, 1.5],
  bead: [2.5, 1.6],
  death: [6, 1.1],
  wall: [6, 1.1],
  tile: [6, 1.1],
  quench: [6, 1.1],
};
const CARRY_REST: [number, number] = [4, 1.3];
/** Below this a sound can't be heard under the rest, so it isn't worth a voice. */
const FAINT = 0.012;
/** Voices for everyone else's sounds together. Yours and the interface's are never counted. */
const CROWD = 28;

interface Voice {
  id: string;
  out: GainNode;
  nodes: AudioNode[];
  loud: number;
  ends: number;
  far: boolean;
}
interface Tone {
  type?: OscillatorType;
  from: number;
  to?: number;
  time: number;
  gain: number;
  attack?: number;
  delay?: number;
  short?: boolean; // stops dead instead of ringing out
}
interface Hiss {
  filter: BiquadFilterType;
  from: number;
  to?: number;
  q?: number;
  time: number;
  gain: number;
  attack?: number;
  delay?: number;
  short?: boolean; // stops dead instead of ringing out
}

/**
 * Every sound is synthesised: no files. The palette is foundry: dull lead thuds, hammer
 * pings, quench hiss. Each one is a transient, a body and a tail, and no two plays are the same.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private world!: GainNode;
  private ui!: GainNode;
  /** Everything out in the arena, echo included, on its way to the mix. */
  private field!: GainNode;
  private over = false;
  /** Where people's voices go in. They have their own limiter, so they can't push the game down or blare. */
  voicesIn!: GainNode;
  private voiceVolume = 1;
  private noise!: AudioBuffer;
  private crackle!: AudioBuffer;
  private volume = 0.7;
  private voices: Voice[] = [];
  private loops: Record<
    string,
    { gain: GainNode; filter: BiquadFilterNode; pan?: PannerNode; set: number[] }
  > = {};
  private echo!: GainNode;
  private probe!: AnalyserNode;
  private ear = { x: 0, y: 0, z: 0 };
  private hidden = false;
  private seen = { clock: -1, at: 0 };
  /** Is there something solid between you and a sound? Set by the game. */
  blocked: ((p: V3) => boolean) | null = null;
  private dealt: Record<string, number> = {};
  private chain = 0;
  private chainAt = 0;

  /** Browsers only allow audio after a click. Safe to call on every click and key press. */
  start() {
    if (this.ctx && this.ctx.state !== 'closed') {
      if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
      return;
    }
    this.build();
  }

  /**
   * Call every frame. Browsers stop audio when headphones are unplugged, the machine sleeps or another program takes
   * the device, and nothing restarts it. If sound should be running and the clock is stuck, resume it, then rebuild it.
   */
  check(now: number) {
    const c = this.ctx;
    if (!c || now - this.seen.at < 1000) return;
    const late = now - this.seen.at > 3000,
      stuck = c.currentTime === this.seen.clock;
    this.seen = { clock: c.currentTime, at: now };
    if (this.hidden || late) return;
    if (c.state !== 'running') {
      this.seen.clock = -1;
      void c.resume().catch(() => {});
      return;
    }
    // One bad number inside a filter or echo silences everything after it for good.
    const one = new Float32Array(32);
    this.probe.getFloatTimeDomainData(one);
    if (stuck || !Number.isFinite(one[0])) {
      void c.close().catch(() => {});
      this.build();
    }
  }

  private build() {
    const c = (this.ctx = new AudioContext({ latencyHint: 'interactive' }));
    this.voices = [];
    this.loops = {};
    this.chainAt = -1;
    this.seen = { clock: -1, at: performance.now() };
    this.master = c.createGain();
    this.master.gain.value = this.hidden ? 0 : this.volume;
    // Glue on the world only, then a limiter for peaks. One loud shot no longer ducks the whole mix.
    const glue = c.createDynamicsCompressor(),
      limit = c.createDynamicsCompressor();
    glue.threshold.value = -16;
    glue.ratio.value = 2.5;
    glue.attack.value = 0.004;
    glue.release.value = 0.1;
    limit.threshold.value = -4;
    limit.knee.value = 3;
    limit.ratio.value = 20;
    limit.attack.value = 0.001;
    limit.release.value = 0.06;
    this.probe = c.createAnalyser();
    this.probe.fftSize = 32;
    this.master.connect(limit).connect(c.destination);
    limit.connect(this.probe);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Hiss with fat in the fire: random pops, each dying away.
    this.crackle = c.createBuffer(1, c.sampleRate * 3.7, c.sampleRate);
    const pops = this.crackle.getChannelData(0);
    for (let i = 0, pop = 0; i < pops.length; i++) {
      if (Math.random() < 38 / c.sampleRate) pop = 1 + Math.random() * 3;
      pops[i] = (Math.random() * 2 - 1) * (0.55 + pop);
      pop *= 1 - 260 / c.sampleRate;
    }

    this.world = c.createGain();
    this.ui = c.createGain();
    this.world.gain.value = 1.4;
    this.field = c.createGain();
    this.field.gain.value = this.over ? 0 : 1;
    this.world.connect(glue).connect(this.field).connect(this.master);
    this.ui.connect(this.master);
    this.voicesIn = c.createGain();
    this.voicesIn.gain.value = this.voiceVolume * 1.6;
    const calm = c.createDynamicsCompressor();
    calm.threshold.value = -18;
    calm.knee.value = 6;
    calm.ratio.value = 12;
    calm.attack.value = 0.002;
    calm.release.value = 0.15;
    this.voicesIn.connect(calm).connect(this.master);
    // A short stone-yard echo ties the world sounds together.
    const ir = c.createBuffer(2, c.sampleRate * 1.1, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const b = ir.getChannelData(ch);
      for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / b.length, 3.4);
    }
    const rev = c.createConvolver(),
      wet = c.createGain(),
      dull = c.createBiquadFilter();
    rev.buffer = ir;
    wet.gain.value = 0.55;
    dull.type = 'lowpass';
    dull.frequency.value = 2600;
    this.echo = c.createGain();
    this.echo.connect(rev).connect(dull).connect(wet).connect(glue);

    this.loop('slide', 'bandpass', 900, 0.8);
    this.loop('wind', 'bandpass', 420, 0.6);
    this.loop('sizzle', 'highpass', 4200, 0.5);
    this.loop('forge', 'lowpass', 260, 2.5);
    // The same two for the nearest other player, placed where they stand.
    this.loop('sizzleFar', 'highpass', 3600, 0.5, true);
    this.loop('forgeFar', 'lowpass', 300, 2.5, true);
  }

  setVolume(v: number) {
    this.volume = v;
    this.level();
  }
  setVoices(v: number) {
    this.voiceVolume = v;
    if (this.ctx) this.voicesIn.gain.value = v * 1.6;
  }
  get context() {
    return this.ctx && this.ctx.state !== 'closed' ? this.ctx : null;
  }
  mute(on: boolean) {
    this.hidden = on;
    this.level();
    if (!on) this.start();
  }
  /** The match is over: the arena fades out, leaving the interface and people's voices. Or a new one begins. */
  matchOver(on: boolean) {
    if (on === this.over) return;
    this.over = on;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.field.gain.cancelScheduledValues(t);
    // Slow enough going out for the last shot to ring.
    this.field.gain.setTargetAtTime(on ? 0 : 1, t, on ? 0.25 : 0.03);
  }
  private level() {
    if (this.ctx) this.master.gain.setTargetAtTime(this.hidden ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }
  /** Where you hear from and which way you face. Sounds already playing move with you. */
  listen(p: V3, dir: V3) {
    if (![p.x, p.y, p.z, dir.x, dir.y, dir.z].every(Number.isFinite)) return;
    this.ear = { x: p.x, y: p.y, z: p.z };
    if (!this.ctx) return;
    const l = this.ctx.listener,
      flat = Math.hypot(dir.x, dir.z) || 1;
    // Facing is kept level: looking at the floor should not swap front and back.
    if (l.positionX) {
      l.positionX.value = p.x;
      l.positionY.value = p.y;
      l.positionZ.value = p.z;
      l.forwardX.value = dir.x / flat;
      l.forwardY.value = 0;
      l.forwardZ.value = dir.z / flat;
    } else {
      l.setPosition(p.x, p.y, p.z);
      l.setOrientation(dir.x / flat, 0, dir.z / flat, 0, 1, 0);
    }
  }

  private loop(name: string, type: BiquadFilterType, freq: number, q: number, placed = false) {
    const c = this.ctx!,
      s = c.createBufferSource(),
      filter = c.createBiquadFilter(),
      gain = c.createGain();
    s.buffer = name.startsWith('sizzle') ? this.crackle : this.noise;
    s.loop = true;
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    gain.gain.value = 0;
    const pan = placed ? this.panner(this.ear, CARRY_REST) : undefined;
    s.connect(filter).connect(gain);
    if (pan) gain.connect(pan).connect(this.world);
    else gain.connect(this.world);
    s.start(0, Math.random());
    this.loops[name] = { gain, filter, pan, set: [0, freq] };
  }
  setLoop(name: string, level: number, freq?: number, p?: V3) {
    if (!this.ctx) return;
    const l = this.loops[name],
      t = this.ctx.currentTime;
    if (p && l.pan) place(l.pan, p);
    // Only when it changes: a schedule entry per frame piles up inside the browser until audio stutters.
    if (Math.abs(level - l.set[0]) > 0.002 || (level === 0 && l.set[0] !== 0)) {
      l.gain.gain.cancelScheduledValues(t);
      l.gain.gain.setTargetAtTime(level, t, 0.05);
      l.set[0] = level;
    }
    if (freq && Math.abs(freq / l.set[1] - 1) > 0.03) {
      l.filter.frequency.cancelScheduledValues(t);
      l.filter.frequency.setTargetAtTime(freq, t, 0.05);
      l.set[1] = freq;
    }
  }

  private panner(p: V3, [ref, roll]: [number, number]) {
    const pan = new PannerNode(this.ctx!, {
      panningModel: 'HRTF',
      distanceModel: 'inverse',
      refDistance: ref,
      rolloffFactor: roll,
    });
    place(pan, p);
    return pan;
  }

  /**
   * Opens a voice lasting `secs`. Your own sounds and the interface's always play. Other people's share a limit, and
   * when it is reached the quietest one gives way, so a fight across the map can't silence steps behind you.
   */
  private open(id: string, max: number, secs: number, p: From, gain: number): Out {
    const c = this.ctx;
    if (!c || c.state === 'closed') return null;
    const now = c.currentTime,
      placed = p !== null && p !== 'ui';
    this.voices = this.voices.filter(v => {
      if (v.ends > now) return true;
      for (const n of v.nodes) n.disconnect();
      return false;
    });
    let loud = gain,
      d = 0,
      behind = false;
    const carry = CARRY[id] ?? CARRY_REST;
    if (placed) {
      d = Math.hypot(p.x - this.ear.x, p.y - this.ear.y, p.z - this.ear.z);
      if (!Number.isFinite(d)) return null;
      behind = d > 1.5 && !!this.blocked?.(p);
      loud *= (carry[0] / (carry[0] + carry[1] * Math.max(0, d - carry[0]))) * (behind ? 0.6 : 1);
      if (loud < FAINT) return null;
    }
    const same = this.voices.filter(v => v.id === id && v.far === placed),
      crowd = placed ? this.voices.filter(v => v.far) : [];
    const pool = same.length >= max ? same : crowd.length >= CROWD ? crowd : null;
    if (pool) {
      const least = pool.reduce((a, b) => (b.loud < a.loud ? b : a));
      const gone = placed ? least : pool[0];
      if (placed && gone.loud >= loud) return null;
      gone.out.gain.setTargetAtTime(0, now, 0.008);
      gone.ends = Math.min(gone.ends, now + 0.05);
      gone.id = '';
      gone.far = false;
    }
    const out = c.createGain(),
      nodes: AudioNode[] = [out];
    if (p === 'ui') {
      out.gain.value = gain;
      out.connect(this.ui);
    } else {
      const send = c.createGain();
      let last: AudioNode = out;
      out.gain.value = gain;
      if (placed) {
        // Distance and walls take the top off; a wall takes level too.
        const air = c.createBiquadFilter(),
          pan = this.panner(p, carry);
        air.type = 'lowpass';
        air.frequency.value = Math.min(16000, 18000 / (1 + d * 0.07)) * (behind ? 0.22 : 1);
        out.gain.value = gain * (behind ? 0.6 : 1);
        out.connect(air).connect(pan);
        last = pan;
        nodes.push(air, pan);
      }
      last.connect(this.world);
      // The further off, the more of it you hear from the walls around you.
      send.gain.value = 0.3 + Math.min(0.9, d / 40);
      last.connect(send).connect(this.echo);
      nodes.push(send);
    }
    this.voices.push({ id, out, nodes, loud, ends: now + secs + 0.1, far: placed });
    return out;
  }

  /** Falls quickly at first and then rings out, the way struck things do. */
  private env(g: AudioParam, t: number, peak: number, attack: number, time: number, short = false) {
    const top = Math.max(0.0002, peak);
    g.setValueAtTime(0.0001, t);
    if (short) {
      g.exponentialRampToValueAtTime(top, t + attack);
      g.exponentialRampToValueAtTime(0.0001, t + attack + time);
      return;
    }
    g.linearRampToValueAtTime(top, t + attack);
    g.exponentialRampToValueAtTime(Math.max(0.00015, top * 0.05), t + attack + time);
    g.exponentialRampToValueAtTime(0.0001, t + attack + time * TAIL);
  }
  /** Keeps the newest voice open until its last note has rung out. */
  private hold(until: number) {
    const v = this.voices[this.voices.length - 1];
    if (v) v.ends = Math.max(v.ends, until);
  }
  private tone(out: Out, o: Tone) {
    if (!out) return;
    const c = this.ctx!,
      t = c.currentTime + (o.delay ?? 0),
      osc = c.createOscillator(),
      g = c.createGain(),
      a = o.attack ?? 0.002,
      end = t + a + o.time * TAIL + 0.02;
    if (o.from > c.sampleRate / 2.2) return;
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.from, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + o.time);
    this.env(g.gain, t, o.gain, a, o.time, o.short);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(end);
    this.hold(end);
  }
  private hiss(out: Out, o: Hiss) {
    if (!out) return;
    const c = this.ctx!,
      t = c.currentTime + (o.delay ?? 0),
      s = c.createBufferSource(),
      f = c.createBiquadFilter(),
      g = c.createGain(),
      a = o.attack ?? 0.001,
      end = t + a + o.time * TAIL + 0.02;
    s.buffer = this.noise;
    s.loop = true;
    f.type = o.filter;
    f.Q.value = o.q ?? 0.7;
    f.frequency.setValueAtTime(o.from, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + o.time);
    this.env(g.gain, t, o.gain, a, o.time, o.short);
    s.connect(f).connect(g).connect(out);
    s.start(t, Math.random() * 1.9);
    s.stop(end);
    this.hold(end);
  }
  /** Something struck. No two blows land on the same spot, so each rings with a slightly different mix. */
  private strike(out: Out, what: keyof typeof BODIES, f: number, gain: number, time: number, delay = 0) {
    const { parts, loose } = BODIES[what];
    for (const [m, a, d] of parts)
      this.tone(out, {
        from: this.vary(f * m, loose * 0.02),
        time: this.vary(time * d, 0.15),
        gain: gain * a * (1 - loose * Math.random() * 0.6),
        delay,
      });
  }
  private vary(n: number, by = 0.06) {
    return n * (1 + (Math.random() - 0.5) * 2 * by);
  }
  /** One of several versions, never the one you just heard. */
  private deal<T>(id: string, list: readonly T[]): T {
    let i = Math.floor(Math.random() * (list.length - 1));
    if (i >= (this.dealt[id] ?? list.length)) i++;
    this.dealt[id] = i;
    return list[i];
  }

  /** Short, dry pops with a soft body, a bit like paintball. Players like these: keep them that way. */
  shot(w: WeaponId, p: V3 | null) {
    const o = this.open(
        'shot',
        8,
        { pistol: 0.15, smg: 0.1, shotgun: 0.55, sniper: 0.85 }[w],
        p,
        (p ? 1 : 0.75) * { pistol: 2.8, smg: 2.4, shotgun: 1.1, sniper: 1.15 }[w],
      ),
      v = this.vary(1, 0.045);
    if (w === 'pistol') {
      this.hiss(o, { short: true, filter: 'highpass', from: 2600 * v, time: 0.035, gain: 0.55 });
      this.hiss(o, { short: true, filter: 'lowpass', from: 3400 * v, to: 300, time: 0.13, gain: 0.7 });
      this.tone(o, { short: true, type: 'triangle', from: 330 * v, to: 70, time: 0.1, gain: 0.7 });
    } else if (w === 'sniper') {
      // A hard crack, a deep push, a long rolling tail, then the bolt.
      this.hiss(o, { short: true, filter: 'highpass', from: 3000 * v, time: 0.045, gain: 0.8 });
      this.hiss(o, { short: true, filter: 'lowpass', from: 5200 * v, to: 160, time: 0.75, gain: 0.85 });
      this.tone(o, { short: true, type: 'triangle', from: 210 * v, to: 38, time: 0.26, gain: 1.1 });
      for (const [f, delay] of [
        [2300, 0.45],
        [1700, 0.56],
        [2900, 0.78],
      ])
        this.hiss(o, { short: true, filter: 'bandpass', from: f, q: 4, time: 0.04, gain: 0.4, delay });
    } else if (w === 'smg') {
      this.hiss(o, { short: true, filter: 'highpass', from: 3200 * v, time: 0.022, gain: 0.4 });
      this.hiss(o, {
        short: true,
        filter: 'bandpass',
        from: 1500 * v,
        to: 420,
        q: 0.9,
        time: 0.075,
        gain: 0.95,
      });
      this.tone(o, { short: true, type: 'triangle', from: 240 * v, to: 80, time: 0.06, gain: 0.55 });
    } else {
      this.hiss(o, { short: true, filter: 'highpass', from: 1800, time: 0.05, gain: 0.55 });
      this.hiss(o, { short: true, filter: 'lowpass', from: 2600 * v, to: 130, time: 0.42, gain: 1.25 });
      this.tone(o, { short: true, from: 150 * v, to: 34, time: 0.3, gain: 1.2 });
      // Pump.
      this.hiss(o, {
        short: true,
        filter: 'bandpass',
        from: 2100,
        q: 3,
        time: 0.05,
        gain: 0.35,
        delay: 0.32,
      });
      this.hiss(o, {
        short: true,
        filter: 'bandpass',
        from: 2900,
        q: 3,
        time: 0.045,
        gain: 0.4,
        delay: 0.47,
      });
    }
  }
  /** A heavy thing swung fast past your ear. */
  swing(p: V3 | null) {
    const o = this.open('swing', 3, 0.2, p, p ? 0.8 : 0.6),
      v = this.vary(1, 0.08);
    this.hiss(o, {
      short: true,
      filter: 'bandpass',
      from: 520 * v,
      to: 1900 * v,
      q: 1.3,
      time: 0.13,
      gain: 0.9,
      attack: 0.03,
    });
  }
  /** Iron on a body: a deep thud with the gun rattling after it. */
  blow(p: V3 | null) {
    const o = this.open('blow', 3, 0.3, p, p ? 1.1 : 0.85),
      v = this.vary(1, 0.07);
    this.tone(o, { short: true, type: 'triangle', from: 190 * v, to: 46, time: 0.16, gain: 1 });
    this.hiss(o, { short: true, filter: 'lowpass', from: 1500 * v, to: 200, time: 0.08, gain: 0.9 });
    this.strike(o, 'lead', 300 * v, 0.3, 0.08, 0.005);
    this.strike(o, 'steel', 900 * v, 0.07, 0.06, 0.03);
  }
  dry() {
    const o = this.open('dry', 1, 0.05, null, 0.8),
      v = this.vary(1, 0.08);
    this.hiss(o, { filter: 'bandpass', from: 3400 * v, q: 4, time: 0.02, gain: 1 });
    this.strike(o, 'steel', 1250 * v, 0.16, 0.05, 0.004);
    // The chamber behind it is hollow.
    this.strike(o, 'wood', 172 * v, 0.5, 0.06, 0.012);
  }
  /** Over a shot when few are left: a tick that climbs to the last one. `left` goes from 1 down to 0. */
  low(left: number) {
    const o = this.open('low', 2, 0.1, 'ui', 0.5);
    this.strike(o, 'steel', note(19 + step(Math.round((1 - clamp(left, 0, 1)) * 5))), 0.2, 0.05, 0.02);
  }
  /** The last of it is gone: an empty pan, dropped. */
  spent() {
    const o = this.open('spent', 1, 0.5, 'ui', 0.6);
    this.hiss(o, { filter: 'bandpass', from: 2200, to: 700, q: 1, time: 0.06, gain: 0.5 });
    [590, 440, 310].forEach((f, i) =>
      this.strike(o, 'brass', this.vary(f, 0.02), 0.34 - i * 0.05, 0.1 + i * 0.05, i * 0.085),
    );
  }
  /** Not enough lead. Two scrapes on an empty pan, and the second sits higher the nearer you were. */
  short(part: number) {
    const o = this.open('short', 1, 0.24, 'ui', 0.65),
      f = this.vary(230, 0.02);
    for (const [d, k] of [
      [0, 1],
      [0.095, 0.72 + 0.26 * clamp(part, 0, 1)],
    ]) {
      this.strike(o, 'lead', f * k, 0.5, 0.07, d);
      this.hiss(o, { filter: 'bandpass', from: 1500 * k, q: 2, time: 0.03, gain: 0.45, delay: d });
    }
  }
  impact(p: V3, metal: boolean) {
    const o = this.open('impact', 6, metal ? 0.24 : 0.07, p, 1.1),
      v = this.vary(1, 0.14);
    if (metal)
      for (const [m, a] of [
        [1, 1],
        [2.76, 0.5],
        [5.4, 0.22],
      ])
        this.tone(o, { short: true, from: 620 * v * m, time: 0.22 / Math.sqrt(m), gain: 0.24 * a });
    else {
      this.hiss(o, {
        short: true,
        filter: 'bandpass',
        from: 1300 * v,
        to: 500,
        q: 1.2,
        time: 0.05,
        gain: 0.7,
      });
      this.tone(o, { short: true, from: 290 * v, to: 120, time: 0.05, gain: 0.35 });
    }
  }
  /** A dry click and a wooden knock. It rises as the target weakens, so you can hear a kill coming. */
  hit(head: boolean, health: number) {
    const o = this.open('hit', 5, 0.08, 'ui', 1.5);
    const f = (1 + (1 - clamp(health, 0, 1)) * 0.6) * this.deal('hit', [0.97, 1, 1.03]);
    this.hiss(o, { filter: 'highpass', from: this.vary(4200, 0.12), time: 0.01, gain: 0.34 });
    this.tone(o, { type: 'triangle', from: 760 * f, to: 470 * f, time: 0.04, gain: 0.5 });
    this.strike(o, 'wood', 420 * f, 0.34, 0.05);
    if (head) this.strike(o, 'bell', note(this.deal('head', [24, 26, 28])), 0.17, 0.14, 0.01);
  }
  hurt() {
    const o = this.open('hurt', 3, 0.16, null, 0.6),
      v = this.vary(this.deal('hurt', [0.9, 1, 1.12]), 0.03);
    this.tone(o, { from: 180 * v, to: 62, time: 0.11, gain: 0.8 });
    this.hiss(o, { filter: 'lowpass', from: 1000 * v, to: 220, time: 0.07, gain: 0.7 });
    this.strike(o, 'lead', 250 * v, 0.14, 0.06);
  }
  /** The body drops, then the lead it carried spills and settles. */
  death(p: V3 | null) {
    const o = this.open('death', 4, 0.8, p, 0.5);
    this.tone(o, { from: this.vary(125, 0.1), to: 38, time: 0.22, gain: 0.8 });
    this.hiss(o, { filter: 'lowpass', from: 900, to: 160, time: 0.14, gain: 0.5 });
    let t = 0.1;
    for (let i = 0; i < 8; i++) {
      this.strike(o, i % 3 ? 'lead' : 'brass', 620 + Math.random() * 1100, 0.17 * 0.88 ** i, 0.08, t);
      t += 0.03 + Math.random() * 0.05 + i * 0.006;
    }
  }
  /** A chord that climbs with every kill you make without dying. */
  kill(run = 1) {
    const o = this.open('kill', 3, 0.6, 'ui', 0.75),
      at = Math.min(run, 7) - 1;
    this.tone(o, { from: 170, to: 50, time: 0.14, gain: 0.75 });
    this.strike(o, 'wood', 300, 0.3, 0.05);
    this.strike(o, 'bell', note(12 + step(at)), 0.24, 0.24, 0.015);
    this.strike(o, 'bell', note(12 + step(at + 2)), 0.2, 0.34, 0.085);
    if (run > 2) this.strike(o, 'bell', note(12 + step(at + 4)), 0.17, 0.42, 0.155);
    if (run > 4) this.strike(o, 'bell', note(24 + step(at)), 0.12, 0.5, 0.225);
  }
  /** A glint after the kill, one for each badge. */
  badge(n: number) {
    const o = this.open('badge', 2, 0.5, 'ui', 0.5);
    for (let i = 0; i < Math.min(n, 4); i++) {
      const t = 0.34 + i * 0.24;
      this.strike(o, 'brass', note(31 + step(i)), 0.07, 0.1, t);
      this.strike(o, 'bell', note(24 + step(i + 1)), 0.13, 0.22, t);
      this.strike(o, 'bell', note(24 + step(i + 3)), 0.11, 0.34, t + 0.07);
    }
  }
  /** Heel, then toe. Faster feet land closer together and throw more grit. */
  step(p: V3 | null, speed: number, left: boolean, loud = 1) {
    const k = clamp(speed / 7, 0.3, 1.2),
      o = this.open('step', p ? 8 : 3, 0.07, p, (p ? 1.05 * loud : 0.36) * k),
      [body, grit, gap] = this.deal(left ? 'left' : 'right', FEET),
      v = this.vary(left ? 0.95 : 1.05, 0.05);
    this.tone(o, { from: 130 * v * body, to: 62, time: 0.04, gain: 0.6 });
    this.hiss(o, { filter: 'lowpass', from: 900 * v * body, to: 260, time: 0.04, gain: 0.7 });
    this.hiss(o, {
      filter: 'bandpass',
      from: 2500 * v * grit,
      q: 0.9,
      time: 0.025,
      gain: 0.2 * grit,
      delay: gap * (1.5 - k * 0.6),
      attack: 0.004,
    });
    // At a run the lead in your pockets shifts now and then.
    if (!p && speed > 7 && Math.random() < 0.3)
      this.strike(o, 'lead', 1500 + Math.random() * 900, 0.09, 0.035, 0.03);
  }
  jump(p: V3 | null) {
    const o = this.open('jump', 3, 0.16, p, 0.42),
      v = this.vary(1, 0.12);
    this.hiss(o, { filter: 'lowpass', from: 1100 * v, to: 300, time: 0.03, gain: 0.6 });
    this.hiss(o, {
      filter: 'bandpass',
      from: 480 * v,
      to: 1350 * v,
      q: 0.8,
      time: 0.1,
      gain: 0.6,
      attack: 0.02,
      delay: 0.01,
    });
  }
  land(p: V3 | null, k: number) {
    const o = this.open('land', 3, 0.14, p, 0.3 + k * 0.45),
      v = this.vary(1, 0.1);
    this.tone(o, { from: 118 * v, to: 44, time: 0.09, gain: 0.8 });
    this.hiss(o, { filter: 'lowpass', from: 1100 * v, to: 200, time: 0.07, gain: 0.7 });
    this.hiss(o, { filter: 'bandpass', from: 2400 * v, q: 0.8, time: 0.05, gain: 0.16 * k, delay: 0.02 });
    if (k > 0.5)
      for (let i = 0; i < 2; i++)
        this.strike(o, 'lead', 1300 + Math.random() * 800, 0.06, 0.04, 0.04 + Math.random() * 0.07);
  }
  slide(p: V3 | null) {
    const o = this.open('slide', 3, 0.35, p, 0.42),
      v = this.vary(1, 0.12);
    this.hiss(o, { filter: 'lowpass', from: 700 * v, to: 180, time: 0.08, gain: 0.7 });
    this.hiss(o, {
      filter: 'bandpass',
      from: 1800 * v,
      to: 560 * v,
      q: 0.8,
      time: 0.24,
      gain: 0.7,
      attack: 0.02,
    });
  }
  mantle(p: V3 | null) {
    const o = this.open('mantle', 3, 0.27, p, 0.45),
      v = this.vary(1, 0.1);
    // Two hands on the edge, then the pull.
    for (const d of [0, 0.035])
      this.hiss(o, {
        filter: 'lowpass',
        from: this.vary(1400, 0.15),
        to: 320,
        time: 0.035,
        gain: 0.8,
        delay: d,
      });
    this.hiss(o, {
      filter: 'bandpass',
      from: 680 * v,
      to: 1300 * v,
      q: 0.8,
      time: 0.13,
      gain: 0.4,
      attack: 0.04,
      delay: 0.06,
    });
  }
  equip(p: V3 | null) {
    const o = this.open('equip', 3, 0.12, p, 0.5),
      v = this.vary(this.deal('equip', [0.92, 1, 1.09]), 0.02);
    this.hiss(o, { filter: 'bandpass', from: 1900 * v, q: 3, time: 0.025, gain: 0.6 });
    this.hiss(o, { filter: 'bandpass', from: 2900 * v, q: 4, time: 0.02, gain: 0.7, delay: 0.085 });
    this.strike(o, 'steel', 980 * v, 0.1, 0.07, 0.085);
  }
  /** Three hammer blows climbing in pitch while the gun takes shape, each with its little rebound. */
  forge(p: V3 | null) {
    const o = this.open('forge', 3, 1.5, p, 0.55);
    [0.3, 0.72, 1.14].forEach((t, i) => {
      const f = note(7 + step(i));
      this.strike(o, 'steel', f, 0.24, 0.17, t);
      this.hiss(o, { filter: 'lowpass', from: 1700, to: 320, time: 0.035, gain: 0.5, delay: t });
      this.hiss(o, { filter: 'highpass', from: 5200, time: 0.05, gain: 0.07, delay: t + 0.005 });
      this.strike(o, 'steel', f, 0.06, 0.08, t + this.vary(0.14, 0.12));
    });
  }
  /** Into the water, and it's yours. */
  forged(p: V3 | null) {
    const o = this.open('forged', 3, 0.55, p, 0.42);
    this.hiss(o, { filter: 'bandpass', from: 6500, to: 2200, q: 0.6, time: 0.3, gain: 0.5, attack: 0.012 });
    for (let i = 0; i < 4; i++)
      this.tone(o, {
        from: 420 + Math.random() * 500,
        to: 1300,
        time: 0.025,
        gain: 0.05,
        delay: 0.08 + i * 0.05,
      });
    this.strike(o, 'bell', note(12), 0.2, 0.25);
    this.strike(o, 'bell', note(19), 0.17, 0.35, 0.08);
    this.hiss(o, { filter: 'bandpass', from: 2700, q: 4, time: 0.025, gain: 0.7, delay: 0.1 });
  }
  /** A shield taking a hit: dull steel, no flesh in it. */
  clang(p: V3 | null | 'ui') {
    const o = this.open('clang', 4, 0.2, p, 0.5),
      f = note(this.deal('clang', [12, 14, 17]));
    this.strike(o, 'steel', f, 0.3, 0.12);
    this.hiss(o, { filter: 'highpass', from: 4800, time: 0.03, gain: 0.25 });
  }
  /** Ore going in: a low roar that climbs for as long as it takes. */
  smelt(p: V3 | null) {
    const o = this.open('smelt', 3, 1.7, p, 0.5);
    this.hiss(o, { filter: 'bandpass', from: 260, to: 1500, q: 1.2, time: 1.5, gain: 0.5, attack: 0.5 });
    [0.5, 1, 1.35].forEach((t, i) => this.strike(o, 'steel', note(9 + step(i)), 0.12, 0.16, t));
  }
  /** The alloy is yours. A higher tier rings higher, and longer. */
  alloy(p: V3 | null, tier: number) {
    const o = this.open('alloy', 3, 1, p, 0.45);
    this.hiss(o, { filter: 'bandpass', from: 5200, to: 1800, q: 0.7, time: 0.25, gain: 0.35, attack: 0.01 });
    for (let i = 0; i <= tier; i++)
      this.strike(o, 'bell', note(12 + step(i * 2)), 0.17, 0.28 + tier * 0.1, i * 0.08);
    this.strike(o, 'steel', note(5), 0.18, 0.2);
  }
  /** A handful of lead let go: a dull thud, then the bits rattling out around your feet. */
  dump(p: V3 | null) {
    const o = this.open('dump', 3, 0.5, p, 0.45);
    this.hiss(o, { filter: 'lowpass', from: 1100, to: 240, time: 0.09, gain: 0.4 });
    let t = 0.04;
    for (let i = 0; i < 6; i++) {
      this.strike(o, 'lead', 520 + Math.random() * 700, 0.17 * 0.86 ** i, 0.07, t);
      t += 0.025 + Math.random() * 0.04 + i * 0.006;
    }
  }
  melt(p: V3 | null) {
    const o = this.open('melt', 3, 0.5, p, 0.4),
      v = this.vary(1, 0.1);
    this.hiss(o, { filter: 'lowpass', from: 4200 * v, to: 300, time: 0.3, gain: 0.6, attack: 0.03 });
    for (let i = 0; i < 5; i++)
      this.tone(o, {
        from: (260 + Math.random() * 180) * v,
        to: 620 * v,
        time: 0.035,
        gain: 0.14,
        delay: 0.08 + i * 0.06 + Math.random() * 0.03,
      });
  }
  /**
   * A bit of lead dropped in with the rest: a dull clack with no note to it. You hear up to fourteen a second, so it
   * sits under your footsteps, a run of them settles quieter still, and ones that land together count as one.
   */
  bead(p: V3 | null, mine: boolean) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (!mine) {
      this.strike(this.open('bead', 4, 0.1, p, 0.4), 'lead', this.vary(900, 0.15), 0.25, 0.05);
      return;
    }
    const gap = now - this.chainAt;
    if (gap < 0.05) return;
    this.chain = gap < 0.5 ? this.chain + 1 : 0;
    this.chainAt = now;
    const o = this.open('bead', 4, 0.06, null, 0.5 * Math.max(0.55, 1 - this.chain * 0.09)),
      v = this.vary(this.deal('bead', [0.86, 0.95, 1.04, 1.15]), 0.04);
    this.strike(o, 'lead', 470 * v, 0.24, 0.028);
    this.hiss(o, { filter: 'bandpass', from: 1500 * v, q: 1.2, time: 0.012, gain: 0.22 });
  }
  /** A whole pile: a heavier clunk, and the rest of it settling after. */
  pickup(value: number) {
    if (value < 20) {
      this.bead(null, true);
      return;
    }
    const o = this.open('pickup', 3, 0.25, null, 0.3),
      v = this.vary(this.deal('pickup', [0.92, 1, 1.09]), 0.03);
    this.tone(o, { from: 170 * v, to: 85, time: 0.05, gain: 0.3 });
    this.strike(o, 'lead', 330 * v, 0.28, 0.05);
    this.hiss(o, { filter: 'lowpass', from: 1600 * v, to: 400, time: 0.03, gain: 0.25 });
    this.strike(o, 'lead', 470 * v, 0.16, 0.035, this.vary(0.07, 0.15));
    this.strike(o, 'lead', 560 * v, 0.1, 0.03, this.vary(0.125, 0.15));
  }
  /** Lead pours up, then sets with a heavy thud. */
  wall(p: V3 | null) {
    const o = this.open('wall', 3, 0.65, p, 0.28),
      v = this.vary(this.deal('wall', [0.92, 1, 1.08]), 0.02);
    this.hiss(o, {
      filter: 'bandpass',
      from: 320 * v,
      to: 1500 * v,
      q: 0.9,
      time: 0.12,
      gain: 0.5,
      attack: 0.03,
    });
    this.tone(o, { from: 105 * v, to: 42, time: 0.16, gain: 0.9, delay: 0.14 });
    this.hiss(o, { filter: 'lowpass', from: 1400 * v, to: 240, time: 0.06, gain: 0.5, delay: 0.14 });
    this.strike(o, 'lead', 196 * v, 0.5, 0.26, 0.14);
    this.strike(o, 'steel', 523 * v, 0.07, 0.3, 0.145);
  }
  wallGone(p: V3, mined: boolean) {
    const o = this.open('wall', 4, 0.55, p, 0.48);
    this.tone(o, { from: this.vary(140, 0.1), to: 46, time: 0.15, gain: 0.7 });
    this.hiss(o, { filter: 'lowpass', from: 1500, to: 200, time: 0.13, gain: 0.45 });
    let t = 0.02;
    for (let i = 0; i < (mined ? 3 : 8); i++) {
      this.strike(o, 'lead', 260 + Math.random() * 620, 0.26 * 0.88 ** i, 0.1, t);
      t += 0.025 + Math.random() * 0.05;
    }
  }
  /** A piece of floor gives way: a crack, then rubble. */
  tile(p: V3) {
    const o = this.open('tile', 5, 0.5, p, 0.46);
    this.tone(o, { from: this.vary(120, 0.15), to: 40, time: 0.16, gain: 0.75 });
    this.hiss(o, { filter: 'lowpass', from: this.vary(2200, 0.2), to: 260, time: 0.2, gain: 0.6 });
    let t = 0.03;
    for (let i = 0; i < 5; i++) {
      this.strike(o, 'wood', 130 + Math.random() * 260, 0.3 * 0.85 ** i, 0.05, t);
      t += 0.03 + Math.random() * 0.05;
    }
  }
  /** Into the melt. */
  quench(p: V3 | null) {
    const o = this.open('quench', 3, 0.9, p, 0.5);
    this.hiss(o, { filter: 'bandpass', from: 3200, to: 500, q: 0.8, time: 0.8, gain: 0.7, attack: 0.01 });
    this.tone(o, { from: 90, to: 34, time: 0.3, gain: 0.7 });
  }
  /** A dull knock: something other than lead is in the way. */
  denied() {
    const o = this.open('denied', 1, 0.2, 'ui', 0.55);
    this.strike(o, 'wood', this.vary(196, 0.02), 0.5, 0.05);
    this.strike(o, 'wood', this.vary(147, 0.02), 0.5, 0.07, 0.085);
  }
  tick(last: boolean) {
    const o = this.open('tick', 2, 0.55, 'ui', last ? 0.65 : 1.1);
    this.strike(o, 'wood', last ? 620 : 440, 0.3, 0.04);
    this.strike(o, 'bell', note(last ? 24 : 12), last ? 0.26 : 0.16, last ? 0.35 : 0.1);
    if (last) this.strike(o, 'bell', note(19), 0.14, 0.4);
  }
  /** Something went your way: three notes up. */
  held() {
    const o = this.open('held', 1, 0.5, 'ui', 0.55);
    [7, 12, 19].forEach((n, i) => this.strike(o, 'bell', note(n), 0.18, 0.2 + i * 0.05, i * 0.085));
  }
  /** You took the point: a hammer comes down, then a chord opens over it and rings. */
  taken() {
    const o = this.open('taken', 1, 1.4, 'ui', 0.85);
    this.tone(o, { from: 150, to: 55, time: 0.2, gain: 0.8 });
    this.strike(o, 'wood', 260, 0.3, 0.06);
    this.strike(o, 'bell', note(7), 0.2, 0.25);
    [12, 16, 19, 24].forEach((n, i) =>
      this.strike(o, 'bell', note(n), 0.2 - i * 0.025, 0.7, 0.13 + i * 0.012),
    );
    this.tone(o, { type: 'triangle', from: note(0), time: 0.6, gain: 0.14, attack: 0.02, delay: 0.13 });
  }
  /**
   * Something of yours went to them: two heavy blows on dull iron, both the same. Not notes stepping down: that is what
   * a computer plays when something is unplugged.
   */
  lost() {
    const o = this.open('lost', 1, 0.9, 'ui', 0.45);
    for (const [d, k] of [
      [0, 0.75],
      [0.19, 1],
    ]) {
      this.tone(o, { from: 92, to: 58, time: 0.2, gain: 0.8 * k, delay: d });
      this.hiss(o, { filter: 'lowpass', from: 900, to: 180, time: 0.09, gain: 0.5 * k, delay: d });
      this.strike(o, 'brass', note(-5), 0.3 * k, 0.24 * k, d);
    }
  }
  click() {
    const o = this.open('click', 2, 0.05, 'ui', 0.8),
      v = this.vary(1, 0.04);
    this.strike(o, 'wood', 720 * v, 0.28, 0.025);
    this.hiss(o, { filter: 'bandpass', from: 3600 * v, q: 2, time: 0.006, gain: 0.25 });
  }
  sting(win: boolean, big: boolean) {
    const o = this.open('sting', 1, 2, 'ui', 0.62),
      tune = win ? this.deal('win', WINS) : this.deal('loss', LOSSES),
      beat = big ? 0.15 : 0.11;
    tune.slice(0, big ? 4 : 3).forEach((n, i) => {
      const t = 0.22 + i * beat,
        end = i === (big ? 3 : 2);
      this.strike(o, 'bell', note(n), 0.2, end ? 0.75 : 0.35, t);
      this.tone(o, { type: 'triangle', from: note(n - 12), time: 0.4, gain: 0.1, attack: 0.02, delay: t });
      if (end && big)
        for (const m of win ? [n - 5, n - 8] : [n - 5]) this.strike(o, 'bell', note(m), 0.12, 0.7, t + 0.01);
    });
  }
}

/** How long a note rings on after its main fall. */
const TAIL = 1.7;
/** Everything with a pitch belongs to one scale, D pentatonic, so sounds that land together still agree. */
const note = (semitones: number) => 293.66 * 2 ** (semitones / 12);
const step = (n: number) => [0, 2, 4, 7, 9][n % 5] + 12 * Math.floor(n / 5);
const WINS = [
  [0, 4, 7, 12],
  [0, 7, 9, 12],
  [4, 7, 9, 16],
] as const;
const LOSSES = [
  [12, 10, 7, 3],
  [12, 7, 5, 0],
] as const;
/** What things are made of: overtones as [times the pitch, level, ring], and how much each blow differs. */
const BODIES = {
  lead: {
    loose: 1,
    parts: [
      [1, 1, 1],
      [1.52, 0.6, 0.6],
      [2.43, 0.35, 0.4],
    ],
  },
  steel: {
    loose: 0.8,
    parts: [
      [1, 1, 1],
      [2.76, 0.55, 0.65],
      [5.4, 0.3, 0.4],
      [8.93, 0.14, 0.25],
    ],
  },
  brass: {
    loose: 1,
    parts: [
      [1, 1, 1],
      [1.62, 0.6, 0.8],
      [2.4, 0.4, 0.6],
    ],
  },
  wood: {
    loose: 0.5,
    parts: [
      [1, 1, 1],
      [2.57, 0.4, 0.5],
      [4.9, 0.18, 0.3],
    ],
  },
  bell: {
    loose: 0.15,
    parts: [
      [1, 1, 1],
      [2, 0.42, 0.7],
      [3.01, 0.22, 0.5],
      [5.2, 0.1, 0.25],
    ],
  },
} as const;
/** Ways a foot can land: weight of the heel, amount of grit, seconds between heel and toe. */
const FEET = [
  [1, 0.8, 0.028],
  [0.9, 1.15, 0.034],
  [1.1, 0.65, 0.022],
  [0.96, 1, 0.04],
  [1.05, 1.3, 0.03],
] as const;

function place(pan: PannerNode, p: V3) {
  pan.positionX.value = p.x;
  pan.positionY.value = p.y;
  pan.positionZ.value = p.z;
}
