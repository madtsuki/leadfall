import * as THREE from 'three';

/** `lite` is for machines drawing without a graphics card: fewer shadow samples and simpler materials. */
export const tier = { lite: false };

/** How many lights the map can have on it at night, besides the sky and a muzzle flash. */
export const LAMPS = 8;

/** Marks what the moving-shadow pass draws. */
export const CASTER = 1;

/** Smooth material for bodies, guns and lead. The simple version costs about half as much per pixel. */
export function matte(p: THREE.MeshStandardMaterialParameters) {
  if (!tier.lite) return new THREE.MeshStandardMaterial(p);
  const { roughness: _r, metalness: _m, ...rest } = p;
  return new THREE.MeshLambertMaterial(rest);
}

/** The light there is now. Changed in place as the match goes on: see hour.ts. */
export const SUN = new THREE.Color(0xffe8c8).multiplyScalar(2.5 / Math.PI),
  SKY = new THREE.Color(0xf3f1ec).multiplyScalar(1.75 / Math.PI),
  GROUND = new THREE.Color(0xb39f86).multiplyScalar(1.75 / Math.PI);
export const TOWARDS_SUN = new THREE.Vector3(33, 37, 21).normalize();

const vertexShader = `
  uniform mat4 fixedMatrix, movingMatrix;
  uniform vec3 towardsSun, sunColor, skyColor, groundColor;
  varying vec3 vAlbedo, vSun, vShade, vWorld, vNormalW, vFixed, vMoving, vIn, vSize;
  varying float vDepth, vHurt;
  #ifdef USE_INSTANCING
    attribute float hurt;
  #endif
  void main() {
    vAlbedo = color;
    #ifdef USE_INSTANCING
      vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vec3 at = instanceMatrix[3].xyz;
      // No two blocks quite alike, and a little lighter one way than the other: out of the sun it is all there is to see by.
      vAlbedo *= instanceColor * (0.95 + 0.1 * fract(sin(dot(at, vec3(12.99, 78.23, 37.72))) * 437.58)) * (0.94 + 0.12 * abs(normal.x));
      vHurt = hurt;
      vIn = position;
      vSize = vec3(instanceMatrix[0].x, instanceMatrix[1].y, instanceMatrix[2].z);
    #else
      vec4 w = modelMatrix * vec4(position, 1.0);
      vHurt = 0.0;
      vIn = vSize = vec3(0.0);
    #endif
    vNormalW = normal;
    vWorld = w.xyz;
    // The sun never moves and faces are flat, so lighting is worked out per corner, not per pixel.
    vSun = sunColor * max(dot(normal, towardsSun), 0.0);
    vShade = mix(groundColor, skyColor, normal.y * 0.5 + 0.5);
    vec4 off = vec4(w.xyz + normal * 0.04, 1.0);
    vFixed = (fixedMatrix * off).xyz;
    vMoving = (movingMatrix * off).xyz;
    vec4 v = viewMatrix * w;
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }`;

const fragmentShader = `
  uniform sampler2DShadow fixedMap, movingMap;
  uniform float fixedTexel, movingTexel, glow;
  uniform vec4 lamps[LAMPS];
  uniform int lampCount;
  uniform vec3 fogColor, flashPos, flashColor;
  uniform vec2 fogRange;
  uniform float mist;
  uniform vec3 mistEye;
  uniform samplerCube mistMap;
  varying vec3 vAlbedo, vSun, vShade, vWorld, vNormalW, vFixed, vMoving, vIn, vSize;
  varying float vDepth, vHurt;
  /** Dark veins that spread as a tile weakens. */
  float cracks(vec2 p, float k) {
    float n = abs(sin(p.x * 3.1 + 2.0 * sin(p.y * 2.3)) + sin(p.y * 3.7 + 1.7 * sin(p.x * 2.9)));
    return 1.0 - smoothstep(0.03, 0.06 + 0.2 * k, n);
  }
  float gridLine(vec2 p, vec2 w, float width) {
    vec2 g = abs(fract(p - 0.5) - 0.5);
    vec2 a = 1.0 - smoothstep(vec2(width), vec2(width) + w * 1.5, g);
    return max(a.x, a.y) * (1.0 - smoothstep(0.25, 0.6, max(w.x, w.y)));
  }
  float lit(sampler2DShadow map, vec3 p, float r) {
    if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
    p.z -= 0.0004;
    #ifdef LITE
      return texture(map, p);
    #else
      return (texture(map, p) * 2.0 + texture(map, p + vec3(-r, -0.4 * r, 0.0)) + texture(map, p + vec3(0.4 * r, -r, 0.0))
        + texture(map, p + vec3(r, 0.4 * r, 0.0)) + texture(map, p + vec3(-0.4 * r, r, 0.0))) / 6.0;
    #endif
  }
  /** How much of this spot the eye reaches through the fog of war: see mist.ts. */
  float reached() {
    vec3 d = vWorld + vNormalW * 0.05 - mistEye;
    float l = length(d), k;
    d /= l;
    // Faces turned away can't be seen whatever stands between.
    k = smoothstep(0.0, 0.04, -dot(vNormalW, d));
    if (k <= 0.0) return 0.0;
    vec3 a = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), b = cross(d, a);
    #ifdef LITE
      return k * smoothstep(l - 0.5, l - 0.1, 1.0 / max(textureLod(mistMap, d, 0.0).r, 0.001));
    #else
      float s = 0.0;
      for (int i = 0; i < 8; i++) {
        float q = float(i) * 2.4, r = 0.003 * sqrt(float(i) + 0.5) * 1.6;
        s += smoothstep(l - 0.5, l - 0.1, 1.0 / max(textureLod(mistMap, d + (a * cos(q) + b * sin(q)) * r, 0.0).r, 0.001));
      }
      return k * s / 8.0;
    #endif
  }
  void main() {
    vec3 c = vAlbedo;
    if (vNormalW.y > 0.5) {
      vec2 w = fwidth(vWorld.xz);
      c *= 1.0 - gridLine(vWorld.xz, w, 0.006) * 0.05 - gridLine(vWorld.xz * 0.25, w * 0.25, 0.0035) * 0.09;
    } else c *= 0.86 + 0.14 * smoothstep(0.0, 2.2, vWorld.y);
    if (vSize.x > 0.0) {
      // Worn edges, so each block can be told from the next.
      vec3 d = (0.5 - abs(vIn)) * vSize, n = abs(vNormalW);
      float e = n.y > 0.5 ? min(d.x, d.z) : n.x > 0.5 ? min(d.y, d.z) : min(d.x, d.y);
      c *= 1.0 - 0.3 * (1.0 - smoothstep(0.015, 0.075, e)) * (1.0 - smoothstep(10.0, 30.0, vDepth));
    }
    vec3 light = vShade;
    // A face turned from the sun is dark whatever stands in front of it: skip the lookups.
    if (vSun.r > 0.0) {
      float k = lit(fixedMap, vFixed, fixedTexel);
      if (k > 0.0) k *= lit(movingMap, vMoving, movingTexel);
      light += vSun * k;
    }
    if (flashColor.r > 0.01) {
      vec3 d = flashPos - vWorld;
      float l = length(d), fall = clamp(1.0 - l / 9.0, 0.0, 1.0);
      light += flashColor * max(dot(vNormalW, d / l), 0.0) * fall * fall / (0.3 + l * l);
    }
    // Whatever is hot, by night: where it is, and how bright.
    for (int i = 0; i < lampCount; i++) {
      vec3 d = lamps[i].xyz - vWorld;
      float l = length(d), fall = clamp(1.0 - l / 6.5, 0.0, 1.0);
      light += vec3(1.0, 0.42, 0.12) * lamps[i].w * (0.25 + 0.75 * max(dot(vNormalW, d / l), 0.0)) * fall * fall / (0.35 + 0.35 * l * l);
    }
    c *= light;
    if (vHurt > 0.0) {
      vec3 n = abs(vNormalW);
      float k = cracks(n.y > 0.5 ? vWorld.xz : n.x > 0.5 ? vWorld.zy : vWorld.xy, vHurt) * min(1.0, 0.45 + vHurt);
      c = mix(c, mix(vec3(0.09, 0.075, 0.065), vec3(1.0, 0.25, 0.03), vHurt * vHurt), k);
    }
    // Molten lead below lights whatever is near it.
    c += vAlbedo * vec3(0.95, 0.26, 0.04) * glow * smoothstep(4.6, 0.3, vWorld.y) * (vNormalW.y < -0.5 ? 1.2 : 0.75);
    // Ground you can't see is a little duller, so a corner the camera looks round doesn't pass for empty. On walls it
    // would only draw the outline of whatever stands in front.
    if (mist > 0.0 && vNormalW.y > 0.5) c = mix(mix(c, vec3(dot(c, vec3(0.3, 0.6, 0.1))), 0.35) * 0.8, c, reached());
    c = mix(c, fogColor, smoothstep(fogRange.x, fogRange.y, vDepth));
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }`;

/** The pool of molten lead: slow bright veins through a cooling skin. */
export const molten = () =>
  new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 } },
    vertexShader: `varying vec2 p;
      void main() { p = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 p; uniform float time;
      void main() {
        vec2 q = p * 0.55;
        float t = time * 0.22;
        for (int i = 1; i < 4; i++) {
          float k = float(i);
          q += vec2(sin(q.y * 1.3 * k + t * 1.1 + k), cos(q.x * 1.2 * k - t + k * 2.0)) * 0.55 / k;
        }
        float n = 0.5 + 0.5 * sin(q.x * 1.7 + q.y * 1.4);
        vec3 c = mix(vec3(0.55, 0.055, 0.005), vec3(1.0, 0.24, 0.02), smoothstep(0.05, 0.6, n));
        c = mix(c, vec3(1.0, 0.72, 0.26), smoothstep(0.72, 1.0, n));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });

/** One light-space camera and the depth picture it takes. */
class DepthMap {
  readonly camera = new THREE.OrthographicCamera();
  readonly matrix = new THREE.Matrix4();
  target: THREE.WebGLRenderTarget;
  constructor(public size: number) {
    this.target = this.make(size);
  }
  private make(size: number) {
    const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    depthTexture.compareFunction = THREE.LessEqualCompare;
    depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
    return new THREE.WebGLRenderTarget(size, size, { depthTexture, format: THREE.RedFormat });
  }
  resize(size: number) {
    if (size === this.size) return false;
    this.size = size;
    this.target.depthTexture!.dispose();
    this.target.dispose();
    this.target = this.make(size);
    return true;
  }
  /** Looks along the sun at `centre`, covering `r` metres either way. */
  aim(centre: THREE.Vector3, r: number) {
    const c = this.camera;
    Object.assign(c, { left: -r, right: r, top: r, bottom: -r, near: 0, far: r * 4 });
    c.position.copy(TOWARDS_SUN).multiplyScalar(r * 2);
    c.lookAt(0, 0, 0);
    c.updateMatrixWorld();
    // Move in whole texels, or shadow edges crawl as you walk.
    const step = (r * 2) / this.size,
      inv = c.matrixWorld.clone().setPosition(0, 0, 0).invert(),
      p = centre.clone().applyMatrix4(inv);
    p.set(Math.round(p.x / step) * step, Math.round(p.y / step) * step, p.z);
    c.position.add(p.applyMatrix4(c.matrixWorld.clone().setPosition(0, 0, 0)));
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    this.matrix
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(c.projectionMatrix)
      .multiply(c.matrixWorldInverse);
  }
}

/**
 * Sunlight in two parts, as big engines do it. The map's own shadows are drawn once when it loads and kept. Only
 * people, guns, lead and cast walls near you are drawn again each frame, into a small second picture.
 */
export class Sunlight {
  private fixed = new DepthMap(4096);
  private moving = new DepthMap(2048);
  private ink = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.BackSide });
  private still = new THREE.Scene();
  private stale = true;
  private mid = 0;
  private half = 1;
  private shape: THREE.BufferGeometry | null = null;
  readonly material: THREE.ShaderMaterial;

  constructor(fog: THREE.Fog, mist: Record<string, THREE.IUniform>) {
    this.moving.camera.layers.set(CASTER);
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      vertexColors: true,
      uniforms: {
        ...mist,
        fixedMap: { value: null },
        movingMap: { value: null },
        fixedMatrix: { value: this.fixed.matrix },
        movingMatrix: { value: this.moving.matrix },
        fixedTexel: { value: 0 },
        movingTexel: { value: 0 },
        towardsSun: { value: TOWARDS_SUN },
        sunColor: { value: SUN },
        skyColor: { value: SKY },
        groundColor: { value: GROUND },
        fogColor: { value: fog.color },
        fogRange: { value: new THREE.Vector2(fog.near, fog.far) },
        glow: { value: 0 },
        lamps: { value: Array.from({ length: LAMPS }, () => new THREE.Vector4()) },
        lampCount: { value: 0 },
        flashPos: { value: new THREE.Vector3() },
        flashColor: { value: new THREE.Color(0, 0, 0) },
      },
    });
    this.quality();
  }

  /** Applies `tier.lite`. */
  quality() {
    const l = tier.lite;
    this.moving.resize(l ? 1024 : 2048);
    this.material.defines = { LAMPS, ...(l && { LITE: '' }) };
    this.material.needsUpdate = true;
  }

  /** The map's solid shape. Drawn into the kept shadow picture once. */
  setStill(
    shape: THREE.BufferGeometry,
    half: number,
    floor: { mesh: THREE.InstancedMesh; top: number } | null = null,
  ) {
    this.shape?.dispose();
    this.shape = shape;
    this.still.clear();
    this.still.add(new THREE.Mesh(shape, this.ink));
    if (floor) {
      // The same tiles in the same places, drawn as shadow.
      const m = new THREE.InstancedMesh(floor.mesh.geometry, this.ink, floor.mesh.count);
      m.instanceMatrix = floor.mesh.instanceMatrix;
      m.frustumCulled = false;
      this.still.add(m);
    }
    this.mid = floor ? floor.top * 0.75 : 0;
    this.half = half;
    this.turned();
  }
  /** The sun has moved, or the map is another. */
  turned() {
    this.fixed.aim(new THREE.Vector3(0, this.mid, 0), this.half * 1.5 + this.mid);
    this.stale = true;
  }
  /** Something in the map's own shape is different: its shadows are drawn once more. */
  changed() {
    this.stale = true;
  }

  render(r: THREE.WebGLRenderer, scene: THREE.Scene, near: THREE.Vector3, flash: THREE.PointLight) {
    const u = this.material.uniforms;
    if (this.stale) {
      this.stale = false;
      r.setRenderTarget(this.fixed.target);
      r.render(this.still, this.fixed.camera);
    }
    this.moving.aim(near, tier.lite ? 20 : 28);
    scene.overrideMaterial = this.ink;
    r.setRenderTarget(this.moving.target);
    r.render(scene, this.moving.camera);
    r.setRenderTarget(null);
    scene.overrideMaterial = null;
    u.fixedMap.value = this.fixed.target.depthTexture;
    u.movingMap.value = this.moving.target.depthTexture;
    u.fixedTexel.value = 1.6 / this.fixed.size;
    u.movingTexel.value = 1.4 / this.moving.size;
    u.flashPos.value.copy(flash.position);
    u.flashColor.value.copy(flash.color).multiplyScalar(flash.intensity / Math.PI);
  }
}
