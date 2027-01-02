import type * as THREE from 'three';
import type { PerfView } from './settings';
import { fill, S } from './strings';

const N = 240;

/** Which card a context draws with, in short, and whether it is really the processor pretending to be one. */
export function cardOf(gl: WebGL2RenderingContext) {
  const info = gl.getExtension('WEBGL_debug_renderer_info'),
    raw = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return {
    name: raw.replace(/^ANGLE \((?:[^,]*, )?/, '').replace(/ \(0x.*| Direct3D.*|, OpenGL.*|\)$/g, ''),
    software: /swiftshader|llvmpipe|software|basic render/i.test(raw),
  };
}

/** Frame, CPU and GPU timing with a plain-words verdict. Costs nothing while hidden. */
export class Perf {
  private root: HTMLElement;
  private cells: Record<string, HTMLElement> = {};
  private g: CanvasRenderingContext2D;
  private frames = new Float32Array(N);
  private at = 0;
  private sim = 0;
  private draw = 0;
  private gpu = -1;
  private delay = 0;
  private lastInput = 0;
  private paintT = 0;
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private gl: WebGL2RenderingContext;
  private waiting: WebGLQuery[] = [];
  private live: WebGLQuery | null = null;
  readonly card: string;
  readonly software: boolean;
  private view: PerfView = 'off';
  /** What the connection is like, when there is one. */
  network: (() => string | undefined) | null = null;
  /** Milliseconds to the server and back, when there is one. */
  ping: (() => number | undefined) | null = null;
  /** Set when timing should run even with the panel hidden (automatic quality needs it). */
  watch = false;

  constructor(
    host: HTMLElement,
    private r: THREE.WebGLRenderer,
  ) {
    this.gl = r.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const card = cardOf(this.gl);
    this.card = card.name;
    this.software = card.software;
    this.root = document.createElement('div');
    this.root.className = 'perf';
    this.root.hidden = true;
    const rows = ['fps', 'low', 'frame', 'cpu', 'gpu', 'input', 'draws', 'size', 'net'] as const;
    this.root.innerHTML = `<p class="one-line"><b></b><span></span><span></span></p><div class="readings"><canvas width="${N}" height="44"></canvas><dl>${rows.map(k => `<dt>${S.perfRows[k]}</dt><dd data-k="${k}"></dd>`).join('')}</dl><p class="card"></p><p class="verdict"></p></div>`;
    this.root.querySelectorAll<HTMLElement>('dd').forEach(d => (this.cells[d.dataset.k!] = d));
    this.cells.verdict = this.root.querySelector('.verdict')!;
    [this.cells.rate, this.cells.time, this.cells.ping] =
      this.root.querySelectorAll<HTMLElement>('.one-line > *');
    this.root.querySelector('.card')!.textContent = this.card;
    this.g = this.root.querySelector('canvas')!.getContext('2d')!;
    host.append(this.root);
    for (const t of ['mousemove', 'keydown', 'mousedown'])
      addEventListener(t, e => (this.lastInput ||= e.timeStamp), { capture: true, passive: true });
  }

  show(view: PerfView) {
    if (view === this.view) return;
    this.view = view;
    this.root.hidden = view === 'off';
    this.root.dataset.view = view;
    this.paintT = 0;
    // The graph stood still while it was out of sight.
    if (view === 'full') for (let i = 0; i < N; i++) this.graph(this.frames[(this.at + i) % N]);
  }
  get on() {
    return this.view !== 'off';
  }
  /** Milliseconds the graphics card spends on a frame, or -1 if it can't be measured here. */
  get gpuMs() {
    return this.gpu;
  }
  /** Milliseconds of our own work on a frame. */
  get cpuMs() {
    return this.sim + this.draw;
  }
  /** The steady time between frames: what the display allows when nothing is slow. */
  get beat() {
    const f = [...this.frames].filter(Boolean).sort((a, b) => a - b);
    return f.length ? f[f.length >> 1] : 16.7;
  }

  /** How the last few seconds went, in milliseconds. */
  get lately() {
    const f = [...this.frames].filter(Boolean).sort((a, b) => a - b),
      mean = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : undefined);
    return {
      frame: mean(f),
      worst: mean(f.slice(-Math.max(1, Math.round(f.length / 100)))),
      cpu: this.cpuMs,
      gpu: this.gpu < 0 ? undefined : this.gpu,
      input: this.delay || undefined,
    };
  }

  beginGpu() {
    if (!this.ext || !(this.on || this.watch) || this.live || this.waiting.length > 4) return;
    this.live = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.live!);
  }
  endGpu() {
    if (this.live) {
      this.gl.endQuery(this.ext!.TIME_ELAPSED_EXT);
      this.waiting.push(this.live);
      this.live = null;
    }
    while (
      this.waiting.length &&
      this.gl.getQueryParameter(this.waiting[0], this.gl.QUERY_RESULT_AVAILABLE)
    ) {
      const q = this.waiting.shift()!;
      if (!this.gl.getParameter(this.ext!.GPU_DISJOINT_EXT)) {
        const ms = this.gl.getQueryParameter(q, this.gl.QUERY_RESULT) / 1e6;
        this.gpu = this.gpu < 0 ? ms : this.gpu + (ms - this.gpu) * 0.08;
      }
      this.gl.deleteQuery(q);
    }
  }

  frame(gap: number, simMs: number, drawMs: number) {
    this.frames[this.at++ % N] = gap;
    const k = 0.08;
    this.sim += (simMs - this.sim) * k;
    this.draw += (drawMs - this.draw) * k;
    if (this.lastInput) {
      this.delay += (Math.max(0, performance.now() - this.lastInput) - this.delay) * k;
      this.lastInput = 0;
    }
    if (!this.on) return;
    if (this.view === 'full') this.graph(gap);
    if ((this.paintT -= gap) > 0) return;
    this.paintT = 250;
    const f = [...this.frames].filter(Boolean).sort((a, b) => a - b),
      mean = f.reduce((a, b) => a + b, 0) / f.length;
    if (this.view === 'small') return this.brief(mean);
    const worst = f.slice(-Math.max(1, Math.round(f.length / 100))),
      low = worst.reduce((a, b) => a + b, 0) / worst.length;
    const c = this.cells,
      gl = this.gl;
    c.fps.textContent = (1000 / mean).toFixed(0);
    c.low.textContent = (1000 / low).toFixed(0);
    c.frame.textContent = `${mean.toFixed(1)} ms, worst ${f[f.length - 1].toFixed(1)}`;
    c.cpu.textContent = `${(this.sim + this.draw).toFixed(1)} ms (game ${this.sim.toFixed(1)}, drawing ${this.draw.toFixed(1)})`;
    c.gpu.textContent = this.gpu < 0 ? S.perfNoGpu : `${this.gpu.toFixed(1)} ms`;
    c.input.textContent = this.delay ? `${this.delay.toFixed(1)} ms` : '';
    c.draws.textContent = `${this.r.info.render.calls}, ${(this.r.info.render.triangles / 1000).toFixed(0)}k triangles`;
    c.size.textContent = `${gl.drawingBufferWidth} x ${gl.drawingBufferHeight}`;
    c.net.textContent = this.network?.() ?? S.perfOffline;
    c.verdict.textContent = this.verdict(mean, low);
  }

  private brief(mean: number) {
    const c = this.cells,
      ping = this.ping?.();
    c.rate.textContent = fill(S.perfBrief.rate, { n: (1000 / mean).toFixed(0) });
    c.time.textContent = fill(S.perfBrief.time, { n: mean.toFixed(1) });
    c.ping.textContent = ping === undefined ? '' : fill(S.perfBrief.ping, { n: Math.round(ping) });
  }

  private verdict(mean: number, low: number) {
    const cpu = this.sim + this.draw,
      beat = this.beat;
    if (this.software) return S.verdict.software;
    if (cpu > beat * 0.8) return S.verdict.cpu;
    if (this.gpu > beat * 0.8) return S.verdict.gpu;
    if (beat > 25) return S.verdict.capped;
    if (low > mean * 1.8) return S.verdict.hitch;
    return S.verdict.fine.replace('{hz}', (1000 / beat).toFixed(0));
  }

  private graph(gap: number) {
    const g = this.g,
      h = 44;
    g.drawImage(g.canvas, -1, 0);
    g.clearRect(N - 1, 0, 1, h);
    g.fillStyle = gap > 34 ? '#ff5a36' : gap > 20 ? '#ff8a2a' : '#cfc6b8';
    const y = Math.min(h, gap * 1.1);
    g.fillRect(N - 1, h - y, 1, y);
  }
}
