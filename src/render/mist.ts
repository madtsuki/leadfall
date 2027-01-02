import * as THREE from 'three';
import type { V3 } from '../sim/math';
import { tier, TOWARDS_SUN } from './surface';

/** How many people can have the fog thinned round them at once. */
const SEEN = 20;
const SIDE = 64;

/** Soft lumps that repeat without a seam, for the fog to be made of. */
function lumps() {
  const out = new Float32Array(SIDE ** 3);
  let seed = 11,
    lo = 9,
    hi = -9;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    ease = (t: number) => t * t * (3 - 2 * t);
  for (const [cells, weight] of [
    [4, 1],
    [8, 0.5],
    [16, 0.25],
  ]) {
    const grid = Float32Array.from({ length: cells ** 3 }, rnd),
      near = Array.from({ length: SIDE }, (_, i) => Math.floor((i * cells) / SIDE)),
      next = near.map(i => (i + 1) % cells),
      part = near.map((c, i) => ease((i * cells) / SIDE - c));
    for (let z = 0, o = 0; z < SIDE; z++)
      for (let y = 0; y < SIDE; y++) {
        const row = (gy: number, gz: number) => (gz * cells + gy) * cells,
          a = row(near[y], near[z]),
          b = row(next[y], near[z]),
          c = row(near[y], next[z]),
          d = row(next[y], next[z]),
          v = part[y],
          w = part[z];
        for (let x = 0; x < SIDE; x++, o++) {
          const at = (i: number) =>
            (grid[a + i] * (1 - v) + grid[b + i] * v) * (1 - w) +
            (grid[c + i] * (1 - v) + grid[d + i] * v) * w;
          out[o] += weight * (at(near[x]) * (1 - part[x]) + at(next[x]) * part[x]);
        }
      }
  }
  for (const v of out) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const t = new THREE.Data3DTexture(
    Uint8Array.from(out, v => ((v - lo) / (hi - lo)) * 255),
    SIDE,
    SIDE,
    SIDE,
  );
  t.format = THREE.RedFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

const whole = `varying vec2 uv01;
  void main() { uv01 = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Walks from the camera to whatever each pixel shows, adding up the fog on the way: how much, how lit, how far. */
const marching = `
  precision highp sampler3D;
  varying vec2 uv01;
  uniform sampler2D depth;
  uniform sampler3D lumpMap;
  uniform mat4 unproject;
  uniform vec3 camera, mistEye, towardsSun;
  uniform float mistFar, ground, time;
  float lump(vec3 p) {
    // Flatter than it is wide, as fog lies.
    p.y *= 2.2;
    return texture(lumpMap, p * 0.03 + vec3(time * 0.011, -time * 0.002, time * 0.006)).r * 0.65
      + texture(lumpMap, p * 0.085 + vec3(-time * 0.017, -time * 0.006, time * 0.013)).r * 0.35;
  }
  void main() {
    vec4 h = unproject * vec4(vec3(uv01, texture2D(depth, uv01).r) * 2.0 - 1.0, 1.0);
    vec3 ray = h.xyz / h.w - camera;
    float full = length(ray), far = min(full, 48.0);
    ray /= full;
    // Every pixel of a 4 by 4 block starts a little further on. The blend after evens them out.
    ivec2 q = ivec2(gl_FragCoord.xy) & 3;
    int b = ((q.x ^ q.y) & 1) * 8 + (q.y & 1) * 4 + (((q.x ^ q.y) >> 1) & 1) * 2 + ((q.y >> 1) & 1);
    float jitter = (float(b) + 0.5) / 16.0, through = 1.0, glow = 0.0, was = 0.0;
    for (int i = 0; i < STEPS; i++) {
      // Short strides near by, where there is most to tell apart.
      float k = (float(i) + jitter) / float(STEPS), t = far * k * (0.35 + 0.65 * k), size = t - was;
      was = t;
      vec3 p = camera + ray * t;
      float n = lump(p), up = p.y - ground,
        // Thin where you are, and thicker the further off. The lumps make banks of it that drift in and out.
        l = length(p - mistEye) + (n - 0.5) * 9.0,
        bank = smoothstep(mistFar * 0.55, mistFar * 1.25, l),
        wisp = smoothstep(3.0, 11.0, l) * smoothstep(0.42, 0.72, n) * (1.0 - smoothstep(0.1, 1.6, up)),
        thick = (bank * bank * 0.4 + smoothstep(4.0, 16.0, l) * 0.045 + wisp * 0.2) * (1.0 - smoothstep(3.0, 11.0, up + (n - 0.5) * 7.0));
      if (thick <= 0.0) continue;
      float a = 1.0 - exp(-thick * size);
      // Lighter where there is less of it towards the sun, and the higher up.
      float light = clamp(0.5 + (n - lump(p + towardsSun * 2.0)) * 1.15 + up * 0.05, 0.0, 1.0);
      glow += through * a * light;
      through *= 1.0 - a;
      if (through < 0.02) break;
    }
    gl_FragColor = vec4(1.0 - through, glow / max(1.0 - through, 0.001), min(full, 250.0), 1.0);
  }`;

/** Lays the fog over the picture. */
const laying = `
  varying vec2 uv01;
  uniform sampler2D picture, depth, fog;
  uniform mat4 unproject;
  uniform vec3 camera, towardsSun, mistColor, mistLit, seen[${SEEN}];
  uniform int seenCount;
  void main() {
    vec3 c = texture2D(picture, uv01).rgb;
    vec4 h = unproject * vec4(vec3(uv01, texture2D(depth, uv01).r) * 2.0 - 1.0, 1.0);
    vec3 p = h.xyz / h.w;
    float l = min(distance(p, camera), 250.0), sum = 0.0;
    // A square exactly 4 wide, wherever it falls, so each start is counted alike and no blocks show.
    ivec2 size = textureSize(fog, 0);
    vec2 from = uv01 * vec2(size) - 2.0, part = fract(from), f = vec2(0.0);
    ivec2 at = ivec2(floor(from));
    for (int y = 0; y < 5; y++) for (int x = 0; x < 5; x++) {
      vec3 s = texelFetch(fog, clamp(at + ivec2(x, y), ivec2(0), size - 1), 0).rgb;
      // Only from what is about as far off, or edges get a rim.
      float w = 0.0005 + exp(-abs(s.z - l) * 12.0 / (1.0 + l));
      w *= (x == 0 ? 1.0 - part.x : x == 4 ? part.x : 1.0) * (y == 0 ? 1.0 - part.y : y == 4 ? part.y : 1.0);
      f += s.xy * w;
      sum += w;
    }
    f /= sum;
    // Whoever a teammate sees shows through.
    float clear = 9.0;
    for (int i = 0; i < seenCount; i++) {
      vec3 d = p - seen[i];
      d.y -= clamp(d.y, 0.0, 1.8);
      clear = min(clear, length(d));
    }
    f.x *= 0.97 * mix(0.3, 1.0, smoothstep(0.5, 1.5, clear));
    float sun = pow(max(dot(normalize(p - camera), towardsSun), 0.0), 3.0);
    c = mix(c, mix(mistColor, mistLit, clamp(f.y + sun * 0.3, 0.0, 1.0)), f.x);
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }`;

/**
 * The fog of war: real fog, thin round you and thicker the further off, until nothing shows past where you can see. It
 * is added up at half size, walking through the air from the camera, and laid over the finished picture. What lies
 * behind something is no thicker, only a little duller (surface.ts). That works like a lamp at the eye: a cube of
 * pictures holds how near the first solid thing is in every direction. Holds one over the distance, so empty sky is 0
 * and edges blend as they should.
 */
export class Mist {
  readonly uniforms = {
    mist: { value: 0 },
    mistFar: { value: 1 },
    mistEye: { value: new THREE.Vector3() },
    mistColor: { value: new THREE.Color() },
    mistMap: { value: null as THREE.CubeTexture | null },
  };
  private own = {
    mistLit: { value: new THREE.Color() },
    camera: { value: new THREE.Vector3() },
    unproject: { value: new THREE.Matrix4() },
    towardsSun: { value: TOWARDS_SUN },
    ground: { value: 0 },
    time: { value: 0 },
    seen: { value: Array.from({ length: SEEN }, () => new THREE.Vector3()) },
    seenCount: { value: 0 },
    lumpMap: { value: null as THREE.Data3DTexture | null },
    picture: { value: null as THREE.Texture | null },
    depth: { value: null as THREE.Texture | null },
    fog: { value: null as THREE.Texture | null },
  };
  private picture: THREE.WebGLRenderTarget | null = null;
  private half: THREE.WebGLRenderTarget | null = null;
  private march = this.pass(marching);
  private lay = this.pass(laying);
  private sheet = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    ),
    this.march,
  );
  private flat = new THREE.Camera();
  private size = new THREE.Vector2();
  /** Whatever can be hidden behind. */
  readonly solid = new THREE.Scene();
  private still = new THREE.Group();
  private target: THREE.WebGLCubeRenderTarget | null = null;
  private camera: THREE.CubeCamera | null = null;
  private material = new THREE.ShaderMaterial({
    // Far sides, so a lit face never shades itself.
    side: THREE.BackSide,
    uniforms: { eye: this.uniforms.mistEye },
    vertexShader: `varying vec3 at;
      void main() {
        #ifdef USE_INSTANCING
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 w = modelMatrix * vec4(position, 1.0);
        #endif
        at = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `uniform vec3 eye; varying vec3 at;
      void main() { gl_FragColor = vec4(1.0 / max(distance(at, eye), 0.05), 0.0, 0.0, 1.0); }`,
  });

  constructor() {
    this.solid.overrideMaterial = this.material;
    this.solid.add(this.still);
    this.sheet.frustumCulled = false;
  }

  private pass(fragmentShader: string) {
    return new THREE.ShaderMaterial({
      vertexShader: whole,
      fragmentShader,
      uniforms: { ...this.uniforms, ...this.own },
      depthTest: false,
      depthWrite: false,
    });
  }

  /** The map's own shape, and the tiles that can be shot out of it. */
  setStill(shape: THREE.BufferGeometry, tiles: THREE.InstancedMesh | null) {
    this.still.clear();
    this.still.add(new THREE.Mesh(shape, this.material));
    if (!tiles) return;
    const m = new THREE.InstancedMesh(tiles.geometry, this.material, tiles.count);
    m.instanceMatrix = tiles.instanceMatrix;
    m.frustumCulled = false;
    this.still.add(m);
  }

  /** What color it is, in its own shade and in the sun. */
  tint(shade: THREE.Color, lit: THREE.Color) {
    this.uniforms.mistColor.value.copy(shade);
    this.own.mistLit.value.copy(lit);
  }

  /** From where, how far, and the feet of whoever shows, or null without any. */
  look(from: { eye: V3; far: number; seen: V3[]; time: number } | null, dt = 0) {
    const u = this.uniforms,
      o = this.own,
      // Somebody else's eyes, or your own again: nothing to ease from.
      fresh = !u.mist.value || (!!from && u.mistEye.value.distanceTo(from.eye) > 4);
    u.mist.value = from ? 1 : 0;
    if (!from) return;
    // It lies on the ground you stand on, and doesn't bob when you jump.
    const low = from.eye.y - 1.6;
    o.ground.value = fresh ? low : o.ground.value + (low - o.ground.value) * (1 - Math.exp(-dt * 1.5));
    o.time.value = from.time;
    o.seenCount.value = Math.min(SEEN, from.seen.length);
    for (let i = 0; i < o.seenCount.value; i++)
      o.seen.value[i].set(from.seen[i].x, from.seen[i].y, from.seen[i].z);
    u.mistEye.value.set(from.eye.x, from.eye.y, from.eye.z);
    u.mistFar.value = from.far;
  }

  render(r: THREE.WebGLRenderer) {
    if (!this.uniforms.mist.value) return;
    const size = tier.lite ? 256 : 512;
    if (this.target?.width !== size) {
      this.target?.dispose();
      this.target = new THREE.WebGLCubeRenderTarget(size, {
        type: THREE.HalfFloatType,
        format: THREE.RedFormat,
        generateMipmaps: false,
      });
      this.camera = new THREE.CubeCamera(0.05, 60, this.target);
      this.uniforms.mistMap.value = this.target.texture;
    }
    this.camera!.position.copy(this.uniforms.mistEye.value);
    this.camera!.update(r, this.solid);
  }

  /** The picture with the fog in it. */
  draw(r: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera) {
    if (!this.uniforms.mist.value) {
      // Big pictures aren't kept for matches without.
      this.picture?.dispose();
      this.half?.dispose();
      this.picture = this.half = null;
      r.render(scene, cam);
      return;
    }
    const o = this.own,
      { x: w, y: h } = r.getDrawingBufferSize(this.size),
      part = tier.lite ? 3 : 2,
      samples = tier.lite ? 0 : 4,
      steps = tier.lite ? 16 : 24;
    if (!this.picture || this.picture.samples !== samples) {
      this.picture?.dispose();
      this.picture = new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType,
        samples,
        depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType),
      });
    }
    this.half ??= new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    this.picture.setSize(w, h);
    this.half.setSize(Math.ceil(w / part), Math.ceil(h / part));
    if (this.march.defines.STEPS !== steps) {
      this.march.defines.STEPS = steps;
      this.march.needsUpdate = true;
    }
    o.lumpMap.value ??= lumps();
    r.setRenderTarget(this.picture);
    r.render(scene, cam);
    o.camera.value.setFromMatrixPosition(cam.matrixWorld);
    o.unproject.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
    o.picture.value = this.picture.texture;
    o.depth.value = this.picture.depthTexture;
    o.fog.value = null;
    this.sheet.material = this.march;
    r.setRenderTarget(this.half);
    r.render(this.sheet, this.flat);
    o.fog.value = this.half.texture;
    this.sheet.material = this.lay;
    r.setRenderTarget(null);
    r.render(this.sheet, this.flat);
  }
}
