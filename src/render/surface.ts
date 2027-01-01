import * as THREE from 'three';

/** `lite` is for machines drawing without a graphics card: fewer shadow samples and simpler materials. */
export const tier = { lite: false };

/** Marks what the moving-shadow pass draws. */
export const CASTER = 1;

/** Smooth material for bodies, guns and lead. The simple version costs about half as much per pixel. */
export function matte(p: THREE.MeshStandardMaterialParameters) {
  if (!tier.lite) return new THREE.MeshStandardMaterial(p);
  const { roughness: _r, metalness: _m, ...rest } = p;
  return new THREE.MeshLambertMaterial(rest);
}

const SUN = new THREE.Color(0xffe8c8).multiplyScalar(2.5 / Math.PI),
  SKY = new THREE.Color(0xf3f1ec).multiplyScalar(1.75 / Math.PI),
  GROUND = new THREE.Color(0xb39f86).multiplyScalar(1.75 / Math.PI);
export const TOWARDS_SUN = new THREE.Vector3(33, 37, 21).normalize();

const vertexShader = `
  uniform mat4 fixedMatrix, movingMatrix;
  uniform vec3 towardsSun, sunColor, skyColor, groundColor;
  varying vec3 vAlbedo, vSun, vShade, vWorld, vNormalW, vFixed, vMoving;
  varying float vDepth;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vAlbedo = color;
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
  uniform float fixedTexel, movingTexel;
  uniform vec3 fogColor, flashPos, flashColor;
  uniform vec2 fogRange;
  varying vec3 vAlbedo, vSun, vShade, vWorld, vNormalW, vFixed, vMoving;
  varying float vDepth;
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
  void main() {
    vec3 c = vAlbedo;
    if (vNormalW.y > 0.5) {
      vec2 w = fwidth(vWorld.xz);
      c *= 1.0 - gridLine(vWorld.xz, w, 0.006) * 0.05 - gridLine(vWorld.xz * 0.25, w * 0.25, 0.0035) * 0.09;
    } else c *= 0.86 + 0.14 * smoothstep(0.0, 2.2, vWorld.y);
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
    c = mix(c * light, fogColor, smoothstep(fogRange.x, fogRange.y, vDepth));
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }`;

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
  readonly material: THREE.ShaderMaterial;

  constructor(fog: THREE.Fog) {
    this.moving.camera.layers.set(CASTER);
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      vertexColors: true,
      uniforms: {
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
    this.material.defines = l ? { LITE: '' } : {};
    this.material.needsUpdate = true;
  }

  /** The map's solid shape. Drawn into the kept shadow picture once. */
  setStill(shape: THREE.BufferGeometry, half: number) {
    for (const m of this.still.children as THREE.Mesh[]) m.geometry.dispose();
    this.still.clear();
    this.still.add(new THREE.Mesh(shape, this.ink));
    this.fixed.aim(new THREE.Vector3(), half * 1.5);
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
