import type { Sound } from './audio';
import { EARSHOT, Leveler, Order, packVoice, PIECE, RATE, readSpeech } from './net/voice';
import type { V3 } from './sim/math';

/** Runs on the audio thread. `mic` hands over what it hears; `mouth` plays what it is given, evenly. */
const THREAD = `
registerProcessor('mic', class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(Math.round(sampleRate / 100)); this.n = 0; }
  process([input]) {
    const c = input[0];
    if (c) for (let i = 0; i < c.length; i++) {
      this.b[this.n++] = c[i];
      if (this.n === this.b.length) { this.port.postMessage(this.b.slice()); this.n = 0; }
    }
    return true;
  }
});
registerProcessor('mouth', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.at = 0; this.have = 0; this.on = false; this.amp = 0; this.want = 0.06; this.calm = 0;
    this.live = true;
    this.port.onmessage = e => {
      if (!e.data) { this.live = false; return; }
      this.q.push(e.data); this.have += e.data.length;
      // Far behind: drop the oldest instead of staying late.
      while (this.have / ${RATE} > this.want + 0.16) { this.have -= this.q.shift().length - this.at; this.at = 0; }
    };
  }
  process(_, [out]) {
    const o = out[0], step = ${RATE} / sampleRate;
    if (!this.on && this.have / ${RATE} >= this.want) this.on = true;
    for (let i = 0; i < o.length; i++) {
      let v = 0;
      if (this.on) {
        const a = this.q[0], k = Math.floor(this.at), next = k + 1 < a.length ? a[k + 1] : this.q[1] ? this.q[1][0] : a[k];
        v = a[k] + (next - a[k]) * (this.at - k);
        this.at += step;
        if (this.at >= a.length) {
          this.at -= a.length; this.have -= a.length; this.q.shift();
          if (!this.q.length) { this.on = false; this.at = 0; this.have = 0; this.want = Math.min(0.18, this.want + 0.015); this.calm = 0; }
        }
      }
      this.amp += ((this.on ? 1 : 0) - this.amp) * 0.01;
      this.last = this.on ? v : (this.last || 0) * 0.99;
      o[i] = this.last * this.amp;
    }
    if (this.on && ++this.calm > 1500) { this.calm = 0; this.want = Math.max(0.045, this.want - 0.01); }
    return this.live;
  }
});`;

const ready = new WeakMap<BaseAudioContext, Promise<void>>();
function thread(c: AudioContext) {
  let p = ready.get(c);
  if (!p) {
    const url = URL.createObjectURL(new Blob([THREAD], { type: 'text/javascript' }));
    ready.set(c, (p = c.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))));
  }
  return p;
}
const CODEC = { codec: 'opus', sampleRate: RATE, numberOfChannels: 1 };
/** Not every browser can pack speech itself. */
export const canTalk = () =>
  typeof AudioEncoder !== 'undefined' &&
  typeof AudioDecoder !== 'undefined' &&
  typeof AudioWorkletNode !== 'undefined' &&
  !!navigator.mediaDevices;

interface Speaker {
  order: Order;
  level: Leveler;
  decoder: AudioDecoder;
  ctx: AudioContext;
  node: AudioWorkletNode;
  air: BiquadFilterNode;
  pan: PannerNode;
  /** The way in when they are heard from where they stand, and the way in when they aren't. */
  placed: GainNode;
  straight: GainNode;
  direct: boolean;
  heardAt: number;
  clock: number;
}
export type MicState = 'off' | 'asking' | 'on' | 'blocked' | 'none';

/**
 * Talking to whoever the server lets you hear. In a fight voices come from where people stand and fade out with
 * distance. Everyone goes by their number in the room, which stays the same from the lobby to the results.
 */
export class Voice {
  mic: MicState = 'off';
  /** Called with each piece of your own speech. */
  send: ((b: Uint8Array) => void) | null = null;
  changed: (() => void) | null = null;
  private speakers = new Map<number, Speaker>();
  private opening = new Set<number>();
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private ear: AudioWorkletNode | null = null;
  private encoder: AudioEncoder | null = null;
  private n = 0;
  private clock = 0;
  private part = new Float32Array(PIECE);
  private filled = 0;
  private pos = 0;
  private tail = 0;
  private gate = 0;
  private holding = false;
  private always = false;
  private run = 0;
  /** When you were last really being sent, in ms. */
  private saidAt = -Infinity;

  constructor(private sound: Sound) {}

  private set(s: MicState) {
    this.mic = s;
    this.changed?.();
  }

  // ---------------------------------------------------------------- your side

  /** Held: everything is sent while the key is down. Always: only while you are speaking. */
  talk(holding: boolean, always: boolean) {
    if (this.holding && !holding) this.tail = 8;
    this.holding = holding;
    this.always = always;
    if ((holding || always) && this.mic === 'off') void this.listen();
  }
  get talking() {
    return performance.now() - this.saidAt < 150;
  }
  /** Asks for the microphone. Nothing touches it until the player wants to talk. */
  async listen() {
    if (this.mic === 'asking' || this.mic === 'on') return;
    const c = this.sound.context;
    if (!canTalk() || !c) return this.set('none');
    this.set('asking');
    const run = ++this.run;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const stale = () => {
        if (run === this.run) return false;
        for (const t of stream.getTracks()) t.stop();
        return true;
      };
      if (stale()) return;
      await thread(c);
      if (stale()) return;
      this.stream = stream;
      this.source = c.createMediaStreamSource(stream);
      this.ear = new AudioWorkletNode(c, 'mic', { numberOfOutputs: 0 });
      this.ear.port.onmessage = e => this.take(e.data as Float32Array, c.sampleRate);
      this.source.connect(this.ear);
      this.encoder = new AudioEncoder({
        output: chunk => {
          const b = new Uint8Array(chunk.byteLength);
          chunk.copyTo(b);
          this.send?.(packVoice(this.n++ & 0xffff, b));
          this.saidAt = performance.now();
        },
        error: () => this.release('none'),
      });
      this.encoder.configure({
        ...CODEC,
        bitrate: 24000,
        opus: { frameDuration: 20000 },
      } as AudioEncoderConfig);
      // Unplugged, or permission taken back.
      stream.getAudioTracks()[0].onended = () => run === this.run && this.release();
      this.set('on');
    } catch (e) {
      if (run !== this.run) return;
      const name = (e as DOMException).name;
      this.release(name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : 'none');
    }
  }
  /** Lets go of the microphone, so the browser stops showing it in use. */
  release(s: MicState = 'off') {
    this.run++;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.source?.disconnect();
    if (this.ear) this.ear.port.onmessage = null;
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
    this.stream = this.source = this.ear = this.encoder = null;
    this.holding = this.always = false;
    this.filled = this.pos = this.tail = this.gate = 0;
    if (this.mic !== s) this.set(s);
  }
  private take(x: Float32Array, rate: number) {
    let sum = 0;
    for (const v of x) sum += v * v;
    const loud = Math.sqrt(sum / x.length) > 0.012;
    // Open for a third of a second after the last sound, so words aren't clipped.
    this.gate = loud ? 35 : Math.max(0, this.gate - 1);
    const open = this.holding || this.tail > 0 || (this.always && this.gate > 0);
    if (this.tail) this.tail--;
    if (!open || document.hidden || !this.send) {
      this.filled = 0;
      return;
    }
    const step = rate / RATE;
    for (; this.pos < x.length - 1; this.pos += step) {
      const k = Math.floor(this.pos);
      this.part[this.filled++] = x[k] + (x[k + 1] - x[k]) * (this.pos - k);
      if (this.filled < PIECE) continue;
      this.filled = 0;
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate: RATE,
        numberOfFrames: PIECE,
        numberOfChannels: 1,
        timestamp: this.clock,
        data: this.part.slice(),
      });
      this.clock += 20_000;
      if (this.encoder?.state === 'configured') this.encoder.encode(data);
      data.close();
    }
    this.pos = Math.max(0, this.pos - x.length);
  }

  // ---------------------------------------------------------------- everyone else

  /** Speech from the server. */
  hear(b: Uint8Array, wanted: (id: number) => boolean) {
    const m = readSpeech(b),
      c = this.sound.context;
    if (!m || !c || !canTalk()) return;
    const { id } = m;
    if (!wanted(id)) return;
    let s = this.speakers.get(id);
    if (s && s.ctx !== c) {
      this.hush(id);
      s = undefined;
    }
    if (!s) return void this.open(id, c, m.direct);
    const now = performance.now();
    s.order.add(m.n, m.sound, now);
    s.heardAt = now;
    if (m.direct !== s.direct) {
      s.direct = m.direct;
      s.straight.gain.setTargetAtTime(m.direct ? 1 : 0, c.currentTime, 0.03);
      s.placed.gain.setTargetAtTime(m.direct ? 0 : 1, c.currentTime, 0.03);
    }
    this.feed(s, now);
  }
  private feed(s: Speaker, now: number) {
    for (const data of s.order.take(now)) {
      if (s.decoder.state !== 'configured') return;
      s.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: (s.clock += 20_000), data }));
    }
  }
  private async open(id: number, c: AudioContext, direct: boolean) {
    if (this.opening.has(id)) return;
    this.opening.add(id);
    try {
      await thread(c);
      if (c !== this.sound.context || !this.opening.has(id)) return;
      const level = new Leveler(),
        node = new AudioWorkletNode(c, 'mouth', { numberOfInputs: 0, outputChannelCount: [1] }),
        air = new BiquadFilterNode(c, { type: 'lowpass', frequency: 9000 }),
        pan = new PannerNode(c, {
          panningModel: 'HRTF',
          distanceModel: 'linear',
          refDistance: 3,
          maxDistance: EARSHOT,
        }),
        placed = new GainNode(c, { gain: direct ? 0 : 1 }),
        straight = new GainNode(c, { gain: direct ? 1 : 0 });
      node.connect(air).connect(placed).connect(pan).connect(this.sound.voicesIn);
      node.connect(straight).connect(this.sound.voicesIn);
      const decoder = new AudioDecoder({
        output: d => {
          const x = new Float32Array(d.numberOfFrames);
          d.copyTo(x, { planeIndex: 0, format: 'f32-planar' });
          d.close();
          const y = level.process(x);
          node.port.postMessage(y, [y.buffer]);
        },
        // Something that isn't speech: start afresh with the next piece.
        error: () => this.hush(id),
      });
      decoder.configure(CODEC);
      const order = new Order();
      this.speakers.set(id, {
        order,
        level,
        decoder,
        ctx: c,
        node,
        air,
        pan,
        placed,
        straight,
        direct,
        heardAt: 0,
        clock: 0,
      });
    } catch {
      /* this one stays silent */
    } finally {
      this.opening.delete(id);
    }
  }
  /** Stops hearing one person, or everyone. */
  hush(id?: number) {
    for (const [k, s] of [...this.speakers]) {
      if (id !== undefined && k !== id) continue;
      this.speakers.delete(k);
      if (s.decoder.state !== 'closed') s.decoder.close();
      s.node.port.postMessage(0);
      s.pan.disconnect();
      s.straight.disconnect();
    }
    if (id === undefined) this.opening.clear();
  }
  /** Every frame: voices follow the people they belong to, and walls muffle them. */
  update(at: (id: number) => V3 | null) {
    const now = performance.now();
    for (const [id, s] of this.speakers) {
      this.feed(s, now);
      if (now - s.heardAt > 30_000 && s.heardAt) {
        this.hush(id);
        continue;
      }
      if (s.direct || now - s.heardAt > 500) continue;
      const p = at(id);
      if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) continue;
      s.pan.positionX.value = p.x;
      s.pan.positionY.value = p.y + 1.6;
      s.pan.positionZ.value = p.z;
      const to = this.sound.blocked?.({ x: p.x, y: p.y + 1.6, z: p.z }) ? 1400 : 9000;
      if (Math.abs(s.air.frequency.value - to) > 20)
        s.air.frequency.setTargetAtTime(to, s.ctx.currentTime, 0.08);
    }
  }
  /** Who is speaking right now, by their number in the room. */
  get heard() {
    const now = performance.now();
    return [...this.speakers].filter(([, s]) => now - s.heardAt < 250).map(([id]) => id);
  }
}
