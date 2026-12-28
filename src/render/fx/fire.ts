import {
  AddEquation,
  BufferAttribute,
  CustomBlending,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  type PerspectiveCamera,
} from 'three';

/**
 * Dragon fire: a warm sneeze of soft, fat, toon-shaded puffs that roll out along a cone and turn from
 * cream to honey to coral and then lilac smoke. One pooled instanced mesh, one draw call, drawn back to
 * front with ordinary (not additive) blending, so it can never brighten the picture. Each frame the
 * puffs' share of the screen is estimated and held under FIRE_COVER by shrinking and thinning them,
 * and puffs right in front of the camera fade away, so fire never fills the view.
 */

/** Seconds from the first puff to the last one gone. */
export const FIRE_LIFE = 0.55;
/** Seconds over which a breath releases its puffs. */
const RELEASE = 0.22;
/** Largest estimated share of the screen the fire may cover. */
export const FIRE_COVER = 0.2;
/** Half-angle of the visible cone, radians (the simulation's cone is wider, so targets at its edge still get licked). */
const SPREAD = 0.2;

const STRIDE = 16;
const enum P { ox, oy, oz, dx, dy, dz, vx, vy, vz, reach, age, life, size0, size1, seed, spin }

/** Opacity of a puff at u, its fraction of life: in fast, solid through the colours, thinning as smoke. */
export function fireOpacity(u: number): number {
  const fadeIn = Math.min(1, u / 0.08);
  const smoke = 1 - smoothstep(0.62, 1, u);
  return 0.95 * fadeIn * smoke;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

const VERTEX = /* glsl */`
attribute vec4 aA;
attribute vec4 aB;
attribute vec3 aC;
uniform float fogNear;
uniform float fogFar;
varying vec2 vUv;
varying float vAge;
varying float vSeed;
varying float vAlpha;
varying float vRot;
varying vec2 vLight;
void main() {
  vec4 mv = viewMatrix * vec4(aA.xyz, 1.0);
  vec4 mo = viewMatrix * vec4(aC, 1.0);
  // Lit from above and from the heart of the cone, so the core side of every puff glows.
  vec2 toCore = mo.xy - mv.xy;
  float coreLength = length(toCore);
  vec2 core = coreLength > 1e-3 ? toCore / coreLength : vec2(0.0);
  vec2 light = vec2(0.2, 0.85) + core * 0.75;
  float lightLength = length(light);
  vLight = lightLength > 1e-3 ? light / lightLength : vec2(0.0, 1.0);
  vUv = position.xy;
  // Slid towards the camera by its own size (and scaled to match, so it keeps its place on screen),
  // so the ground never slices a puff with a hard edge.
  float size = aA.w;
  float depth = -mv.z;
  if (depth > 0.0) {
    float k = (depth - min(size, max(0.0, depth - 0.6))) / max(depth, 1e-3);
    mv.xyz *= k;
    size *= k;
  }
  mv.xy += position.xy * size;
  gl_Position = projectionMatrix * mv;
  vAge = aB.x;
  vSeed = aB.y;
  vRot = aB.w;
  vAlpha = aB.z * (1.0 - smoothstep(fogNear, fogFar, -mv.z));
}
`;

const c = (hex: string): string => {
  const v = parseInt(hex.slice(1), 16);
  const lin = (x: number): number => {
    const s = x / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return `vec3(${lin(v >> 16).toFixed(4)}, ${lin((v >> 8) & 255).toFixed(4)}, ${lin(v & 255).toFixed(4)})`;
};

const FRAGMENT = /* glsl */`
varying vec2 vUv;
varying float vAge;
varying float vSeed;
varying float vAlpha;
varying float vRot;
varying vec2 vLight;
vec3 fireRamp(float u) {
  vec3 col = mix(${c('#FFEBC2')}, ${c('#FFBA4A')}, smoothstep(0.0, 0.2, u));
  col = mix(col, ${c('#FF7A55')}, smoothstep(0.28, 0.6, u));
  col = mix(col, ${c('#B8A4DE')}, smoothstep(0.68, 0.95, u));
  return col;
}
void main() {
  float r0 = length(vUv);
  float ang = atan(vUv.y, vUv.x) + vRot;
  float seed = vSeed * 6.2831;
  // A fat, lumpy puff whose bumps roll round as it tumbles.
  float lump = 1.0 + 0.085 * sin(ang * 5.0 + seed) + 0.05 * sin(ang * 3.0 - seed * 1.7) + 0.03 * sin(ang * 8.0 + seed * 0.6);
  float r = r0 * lump;
  // Smoke breaks up from the edge inwards as it thins.
  float rim = 0.95 - 0.3 * smoothstep(0.6, 1.0, vAge);
  float a = 1.0 - smoothstep(rim - 0.05, rim, r);
  a *= vAlpha;
  if (a < 0.004) discard;
  vec2 q = vUv / 0.95;
  vec3 n = vec3(q, sqrt(max(0.0, 1.0 - dot(q, q))));
  float lit = dot(n, normalize(vec3(vLight * 0.8, 0.6)));
  // Three flat toon bands: shade, body and a soft cream highlight that fades once it turns to smoke.
  vec3 base = fireRamp(vAge);
  vec3 shade = mix(fireRamp(min(vAge + 0.24, 0.72)), ${c('#8F7FC8')}, 0.5 * smoothstep(0.6, 1.0, vAge));
  vec3 col = mix(shade, base, smoothstep(0.0, 0.07, lit));
  col = mix(col, mix(base, ${c('#FFF3D8')}, 0.4), smoothstep(0.55, 0.62, lit) * (1.0 - smoothstep(0.45, 0.75, vAge)));
  // A slightly deeper rim keeps each puff readable against the next.
  col *= 1.0 - 0.12 * smoothstep(rim - 0.16, rim - 0.05, r);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * a, a);
}
`;

export class Fire {
  readonly mesh: Mesh;
  /** Live puffs, including those waiting to be released. */
  count = 0;
  /** Estimated share of the screen the puffs covered in the last write, after holding it down. */
  coverage = 0;
  /** The same before holding it down. */
  rawCoverage = 0;
  private readonly cap: number;
  private readonly state: Float32Array;
  private readonly geometry: InstancedBufferGeometry;
  private readonly a: InstancedBufferAttribute;
  private readonly b: InstancedBufferAttribute;
  private readonly cAttr: InstancedBufferAttribute;
  private readonly attributes: InstancedBufferAttribute[];
  private readonly depth: Float32Array;
  private readonly size: Float32Array;
  private readonly alpha: Float32Array;
  private readonly pos: Float32Array;
  private readonly extra: Float32Array;
  private readonly order: Uint16Array;

  constructor(cap: number) {
    this.cap = cap;
    this.state = new Float32Array(cap * STRIDE);
    this.depth = new Float32Array(cap);
    this.size = new Float32Array(cap);
    this.alpha = new Float32Array(cap);
    this.pos = new Float32Array(cap * 6);
    this.extra = new Float32Array(cap * 3);
    this.order = new Uint16Array(cap);
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const make = (size: number): InstancedBufferAttribute => {
      const attribute = new InstancedBufferAttribute(new Float32Array(cap * size), size);
      attribute.setUsage(DynamicDrawUsage);
      return attribute;
    };
    this.a = make(4);
    this.b = make(4);
    this.cAttr = make(3);
    geometry.setAttribute('aA', this.a);
    geometry.setAttribute('aB', this.b);
    geometry.setAttribute('aC', this.cAttr);
    geometry.instanceCount = 0;
    this.geometry = geometry;
    this.attributes = [this.a, this.b, this.cAttr];
    const material = new ShaderMaterial({
      uniforms: UniformsUtils.clone(UniformsLib.fog),
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: true,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'fxFire';
    this.mesh.frustumCulled = false;
    // Under the sprites, so embers and sparks show on top of the puffs.
    this.mesh.renderOrder = 19;
    this.mesh.visible = false;
  }

  /**
   * One breath of n puffs from (x, y, z) along the unit (dx, dy, dz) to range metres. (vx, vy, vz) is the
   * dragon's velocity, which the puffs carry, so the cone stays at its mouth while it flies.
   */
  breathe(
    x: number, y: number, z: number, dx: number, dy: number, dz: number, range: number, n: number,
    vx: number, vy: number, vz: number, rand: () => number,
  ): void {
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-6 || n <= 0) return;
    dx /= length; dy /= length; dz /= length;
    // Two directions across the cone.
    let ax = -dz, ay = 0, az = dx;
    let al = Math.hypot(ax, ay, az);
    if (al < 1e-4) { ax = 1; ay = 0; az = 0; al = 1; }
    ax /= al; ay /= al; az /= al;
    const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax;
    for (let k = 0; k < n; k += 1) {
      let i: number;
      if (this.count < this.cap) i = this.count++;
      else i = this.oldest();
      const o = i * STRIDE;
      const s = this.state;
      const f = k / Math.max(1, n - 1);
      const delay = f * RELEASE + rand() * 0.012;
      const life = Math.min(FIRE_LIFE - delay, 0.31 + rand() * 0.05);
      const phi = rand() * Math.PI * 2;
      // The core of the breath stays narrow; the cone fills out towards its edge.
      const theta = Math.sqrt(rand()) * SPREAD;
      const st = Math.sin(theta), ct = Math.cos(theta);
      const ux = dx * ct + (ax * Math.cos(phi) + bx * Math.sin(phi)) * st;
      const uy = dy * ct + (ay * Math.cos(phi) + by * Math.sin(phi)) * st;
      const uz = dz * ct + (az * Math.cos(phi) + bz * Math.sin(phi)) * st;
      // The first puffs run furthest; the later ones fill in the cone behind them, back to the mouth.
      const reach = range * (1 - 0.72 * f) * (0.8 + 0.2 * rand());
      s[o + P.ox] = x + vx * delay; s[o + P.oy] = y + vy * delay; s[o + P.oz] = z + vz * delay;
      s[o + P.dx] = ux; s[o + P.dy] = uy; s[o + P.dz] = uz;
      s[o + P.vx] = vx * 0.85; s[o + P.vy] = vy * 0.85; s[o + P.vz] = vz * 0.85;
      s[o + P.reach] = reach;
      s[o + P.age] = -delay;
      s[o + P.life] = life;
      s[o + P.size0] = 0.45 + rand() * 0.2;
      s[o + P.size1] = Math.max(0.8, reach * 0.105 * (0.8 + rand() * 0.4));
      s[o + P.seed] = rand();
      s[o + P.spin] = (rand() < 0.5 ? -1 : 1) * (3 + rand() * 4);
    }
  }

  step(dt: number): void {
    const s = this.state;
    let i = 0;
    while (i < this.count) {
      const o = i * STRIDE;
      const age = s[o + P.age]! + dt;
      if (age >= s[o + P.life]!) {
        this.kill(i);
        continue;
      }
      s[o + P.age] = age;
      i += 1;
    }
  }

  clear(): void {
    this.count = 0;
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
    this.coverage = 0;
    this.rawCoverage = 0;
  }

  /** Places, sizes and sorts the live puffs for this camera, holding their screen share down. */
  write(camera: PerspectiveCamera): void {
    const s = this.state;
    const e = camera.matrixWorld.elements;
    const fx = -e[8]!, fy = -e[9]!, fz = -e[10]!;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    const focal = 1 / Math.tan((camera.fov * Math.PI) / 360);
    const aspect = Math.max(0.2, camera.aspect);
    let visible = 0;
    let cover = 0;
    // The puffs' bounds on screen, in half-heights: seen from behind they lie over one another, so the
    // sum of their areas alone would overstate the fire and thin it to a haze.
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    for (let i = 0; i < this.count; i += 1) {
      const o = i * STRIDE;
      const age = s[o + P.age]!;
      if (age < 0) continue;
      const u = age / s[o + P.life]!;
      const ease = 1 - Math.pow(1 - u, 1.7);
      const reach = s[o + P.reach]! * ease;
      const ox = s[o + P.ox]! + s[o + P.vx]! * age;
      const oy = s[o + P.oy]! + s[o + P.vy]! * age;
      const oz = s[o + P.oz]! + s[o + P.vz]! * age;
      // Spent fire rises a little as it turns to smoke.
      const x = ox + s[o + P.dx]! * reach;
      const y = oy + s[o + P.dy]! * reach + 1.4 * u * u;
      const z = oz + s[o + P.dz]! * reach;
      const grow = 1 - Math.pow(1 - u, 1.8);
      const size = (s[o + P.size0]! + (s[o + P.size1]! - s[o + P.size0]!) * grow) * (0.55 + 0.45 * Math.min(1, age / 0.04));
      const d = (x - cx) * fx + (y - cy) * fy + (z - cz) * fz;
      if (d < 0.2) continue;
      // Nothing in the camera's face: puffs this close fade out.
      const near = smoothstep(0.6, 3, d - size);
      const alpha = fireOpacity(u) * near;
      if (alpha < 0.004) continue;
      const k = visible;
      this.order[k] = k;
      this.depth[k] = d;
      this.size[k] = size;
      this.alpha[k] = alpha;
      this.pos[k * 6] = x; this.pos[k * 6 + 1] = y; this.pos[k * 6 + 2] = z;
      this.pos[k * 6 + 3] = ox; this.pos[k * 6 + 4] = oy; this.pos[k * 6 + 5] = oz;
      this.extra[k * 3] = u;
      this.extra[k * 3 + 1] = s[o + P.seed]!;
      this.extra[k * 3 + 2] = s[o + P.seed]! * 6.283 + s[o + P.spin]! * age;
      const r = (size / d) * focal;
      cover += Math.min(4, (Math.PI * r * r) / aspect) * 0.25 * alpha;
      const sx = (((x - cx) * e[0]! + (y - cy) * e[1]! + (z - cz) * e[2]!) / d) * focal;
      const sy = (((x - cx) * e[4]! + (y - cy) * e[5]! + (z - cz) * e[6]!) / d) * focal;
      left = Math.min(left, sx - r); right = Math.max(right, sx + r);
      low = Math.min(low, sy - r); high = Math.max(high, sy + r);
      visible += 1;
    }
    if (visible > 0) {
      const width = Math.max(0, Math.min(right, aspect) - Math.max(left, -aspect));
      const height = Math.max(0, Math.min(high, 1) - Math.max(low, -1));
      cover = Math.min(cover, (width * height) / (4 * aspect));
    }
    this.rawCoverage = cover;
    // Hold the share down: shrink first (area goes with the square), then thin.
    const g = cover > FIRE_COVER ? FIRE_COVER / cover : 1;
    const shrink = Math.max(0.5, Math.sqrt(g));
    const thin = Math.min(1, g / (shrink * shrink));
    this.coverage = cover * shrink * shrink * thin;
    // Far first, so the ordinary blending layers them correctly.
    const order = this.order;
    const depth = this.depth;
    for (let i = 1; i < visible; i += 1) {
      const v = order[i]!;
      const dv = depth[v]!;
      let j = i - 1;
      while (j >= 0 && depth[order[j]!]! < dv) {
        order[j + 1] = order[j]!;
        j -= 1;
      }
      order[j + 1] = v;
    }
    const A = this.a.array as Float32Array;
    const B = this.b.array as Float32Array;
    const C = this.cAttr.array as Float32Array;
    for (let k = 0; k < visible; k += 1) {
      const src = order[k]!;
      A[k * 4] = this.pos[src * 6]!;
      A[k * 4 + 1] = this.pos[src * 6 + 1]!;
      A[k * 4 + 2] = this.pos[src * 6 + 2]!;
      A[k * 4 + 3] = this.size[src]! * shrink;
      B[k * 4] = this.extra[src * 3]!;
      B[k * 4 + 1] = this.extra[src * 3 + 1]!;
      B[k * 4 + 2] = this.alpha[src]! * thin;
      B[k * 4 + 3] = this.extra[src * 3 + 2]!;
      C[k * 3] = this.pos[src * 6 + 3]!;
      C[k * 3 + 1] = this.pos[src * 6 + 4]!;
      C[k * 3 + 2] = this.pos[src * 6 + 5]!;
    }
    this.geometry.instanceCount = visible;
    this.mesh.visible = visible > 0;
    if (visible > 0) {
      for (let k = 0; k < this.attributes.length; k += 1) {
        const attribute = this.attributes[k]!;
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, visible * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    }
  }

  private oldest(): number {
    let best = 0;
    let bestU = -Infinity;
    for (let i = 0; i < this.count; i += 1) {
      const o = i * STRIDE;
      const u = this.state[o + P.age]! / this.state[o + P.life]!;
      if (u > bestU) { bestU = u; best = i; }
    }
    return best;
  }

  private kill(i: number): void {
    const last = this.count - 1;
    if (i !== last) this.state.copyWithin(i * STRIDE, last * STRIDE, last * STRIDE + STRIDE);
    this.count = last;
  }
}
