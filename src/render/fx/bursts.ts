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
  type Color,
  type PerspectiveCamera,
} from 'three';

/**
 * Camera-facing sprites for every soft or glowing particle: flashes, rings, sparks, sparkles, dust and
 * fireworks, all in one draw call. Blending is premultiplied, so each sprite chooses how additive it is:
 * add 1 glows, add 0 is ordinary see-through dust. Sprites are drawn back to front.
 */

export const SHAPE = { star: 0, glow: 1, ring: 2, crescent: 3, puff: 4, spark: 5, twinkle: 6, shock: 7, note: 8 } as const;

/** Settings for the next emit(); reset by begin() so every caller starts from the same defaults. */
export interface SpriteSpec {
  shape: number;
  size0: number;
  size1: number;
  /** 0 linear, otherwise the exponent of an ease-out on growth. */
  growEase: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  /** 0 normal blend .. 1 additive. */
  add: number;
  life: number;
  /** Negative age: moves but stays hidden until it reaches zero. */
  delay: number;
  /** Seconds of fade in. */
  fadeIn: number;
  /** Exponent of the fade out, (1 - t)^fadeOut: 1 linear, bigger fades sooner, below 1 holds then drops. */
  fadeOut: number;
  rot: number;
  spin: number;
  /** Fraction of velocity lost per second (exponential). */
  drag: number;
  gravity: number;
  /** Seconds of velocity drawn as a streak, for sparks. */
  stretch: number;
  /** Ring thickness as a fraction of the radius. */
  thickness: number;
  /** Crescent facing, world space. */
  ax: number;
  ay: number;
  az: number;
  /** Lowest y a sprite may sink to (dust stays above the ground). */
  floor: number;
  /** Rings only: world height of the ground under them. They fade out towards it, so it never cuts them. */
  ground: number;
  /** False for sprites far off in the sky (fireworks), which the distance haze would wash out. */
  fog: boolean;
}

const STRIDE = 22;
const enum F {
  px, py, pz, vx, vy, vz, age, life, size0, size1, grow, r, g, b, alpha, add, shape, rot, spin, drag, gravity, misc,
}
// Second block of per-sprite values that most sprites leave at defaults.
const STRIDE2 = 9;
const enum G { stretch, thickness, ax, ay, az, fadeIn, fadeOut, floor, ground }
/** Rings fade in over this height above the ground under them (m). */
const GROUND_FADE = 1.6;

const VERTEX = /* glsl */ `
attribute vec3 aCentre;
attribute vec4 aColour;
attribute vec4 aParams;
attribute vec4 aAxis;
uniform float fogNear;
uniform float fogFar;
varying vec2 vUv;
varying vec4 vColour;
varying float vShape;
varying float vAdd;
varying float vThick;
varying float vStretch;
varying float vAbove;

void main() {
  vec4 mv = viewMatrix * vec4(aCentre, 1.0);
  vAbove = 1e9;
  float size = aParams.x;
  float shape = aParams.z;
  vec2 c = position.xy;
  vec2 offset;
  vStretch = 1.0;
  vThick = aAxis.w;
  if (shape > 4.5 && shape < 5.5) {
    // Spark: a streak trailing back along its velocity.
    vec3 axisV = (viewMatrix * vec4(aAxis.xyz, 0.0)).xyz;
    float len = length(axisV.xy);
    vec2 d = len > 1e-5 ? axisV.xy / len : vec2(1.0, 0.0);
    vec2 n = vec2(-d.y, d.x);
    float halfLen = size + len * 0.5;
    offset = d * c.x * halfLen + n * c.y * size;
    mv.xy -= d * len * 0.5;
    vStretch = halfLen / size;
  } else if (shape > 2.5 && shape < 3.5) {
    vec3 axisV = (viewMatrix * vec4(aAxis.xyz, 0.0)).xyz;
    vec2 d = length(axisV.xy) > 1e-5 ? normalize(axisV.xy) : vec2(1.0, 0.0);
    vec2 n = vec2(-d.y, d.x);
    offset = (d * c.x + n * c.y) * size;
  } else {
    float s = sin(aParams.y);
    float k = cos(aParams.y);
    offset = vec2(c.x * k - c.y * s, c.x * s + c.y * k) * size;
  }
  if (shape > 1.5 && shape < 2.5) {
    // Height of this corner of the ring above the ground under it (aAxis.x), measured in the ring's own plane.
    vAbove = aCentre.y + dot(vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y), vec3(offset, 0.0)) - aAxis.x;
  }
  if (shape < 4.5) {
    // Flashes, rings and dust puffs slide towards the camera along the view ray so the ground does not cut
    // them with a hard edge; scaling by the same factor keeps their size and place on screen. Behind-camera
    // sprites must stay behind the camera rather than being reflected onto the opposite view ray.
    float depth = -mv.z;
    if (depth > 0.0) {
      float pull = min(size * (shape > 3.5 ? 1.0 : 0.5), max(0.0, depth - 0.6));
      float k = (depth - pull) / max(depth, 1e-3);
      mv.xyz *= k;
      offset *= k;
    }
  }
  mv.xy += offset;
  gl_Position = projectionMatrix * mv;
  // The shock ring is never cut by the ground: it sits on the near plane, so it passes every depth test
  // while keeping its place and size on screen.
  if (shape > 6.5 && shape < 7.5) gl_Position.z = -0.9999 * gl_Position.w;
  // add above 1.5 marks a sprite the haze leaves alone.
  float clear = step(1.5, aParams.w);
  float fog = smoothstep(fogNear, fogFar, -mv.z) * (1.0 - clear);
  vUv = c;
  vColour = vec4(aColour.rgb, aColour.a * (1.0 - fog));
  vShape = shape;
  vAdd = aParams.w - 2.0 * clear;
}
`;

const FRAGMENT = /* glsl */ `
// 1 below lo, 0 above hi: smoothstep with its edges the right way round, as GLSL requires.
float fall(float hi, float lo, float x) { return 1.0 - smoothstep(lo, hi, x); }
varying vec2 vUv;
varying vec4 vColour;
varying float vShape;
varying float vAdd;
varying float vThick;
varying float vStretch;
varying float vAbove;

void main() {
  vec2 uv = vUv;
  float r = length(uv);
  float a = 0.0;
  vec3 col = vColour.rgb;
  if (vShape < 0.5) {
    // Star burst: four long thin spikes, four short ones and a white-hot core.
    float ang = atan(uv.y, uv.x);
    float spikes = pow(abs(cos(ang * 2.0)), 18.0);
    float minor = pow(abs(cos(ang * 2.0 + 0.7854)), 18.0) * 0.5;
    float edge = 0.2 + 0.8 * max(spikes, minor);
    float body = fall(edge + 0.03, edge - 0.03, r);
    float core = exp(-r * r * 30.0);
    a = max(body, core);
    col = mix(col, vec3(1.0, 0.98, 0.92), clamp(core * 1.5, 0.0, 1.0));
  } else if (vShape < 1.5) {
    a = exp(-r * r * 4.5) * fall(1.0, 0.75, r);
  } else if (vShape < 2.5) {
    float w = max(vThick, 0.02);
    float d = abs(r - (1.0 - w));
    a = fall(w, w * 0.35, d) * smoothstep(0.1, ${GROUND_FADE.toFixed(2)}, vAbove);
  } else if (vShape < 3.5) {
    // Crescent bulging along +x.
    float outer = fall(1.0, 0.9, r);
    float inner = smoothstep(0.0, 0.1, length(uv - vec2(-0.42, 0.0)) - 0.86);
    a = outer * inner * smoothstep(-0.55, 0.2, uv.x);
    col = mix(col, vec3(1.0, 0.97, 0.88), smoothstep(0.75, 0.97, r) * 0.6);
  } else if (vShape < 4.5) {
    // Puff: a lumpy soft ball, lit from above.
    float ang = atan(uv.y, uv.x);
    float lump = 1.0 + 0.07 * sin(ang * 5.0 + vThick * 6.283) + 0.05 * sin(ang * 3.0 - vThick * 9.0);
    float rr = r * lump;
    a = fall(1.0, 0.72, rr);
    float light = 0.82 + 0.28 * uv.y - 0.08 * uv.x - 0.12 * rr * rr;
    col *= light;
  } else if (vShape < 5.5) {
    // The quad is already stretched, so a circle in uv is a streak on screen; the head leads at +x.
    float head = 1.0 - 1.0 / vStretch;
    float d = length(vec2(uv.x > head ? (uv.x - head) / (1.0 - head + 1e-3) : (uv.x - head) / (1.0 + head), uv.y));
    a = fall(1.0, 0.2, d) * (0.3 + 0.7 * smoothstep(-1.0, head, uv.x));
    col = mix(col, vec3(1.0, 0.97, 0.9), fall(0.45, 0.0, d) * 0.5);
  } else if (vShape > 7.5) {
    // A little music note: a tilted oval head, a stem and a flag, soft edged.
    vec2 h = uv - vec2(-0.22, -0.42);
    h = vec2(h.x * 0.92 + h.y * 0.39, -h.x * 0.39 + h.y * 0.92);
    float head = fall(1.0, 0.82, length(h / vec2(0.36, 0.26)));
    float stem = fall(0.07, 0.035, abs(uv.x - 0.1)) * fall(0.82, 0.76, uv.y) * smoothstep(-0.5, -0.4, uv.y);
    vec2 fl = uv - vec2(0.3, 0.5);
    fl = vec2(fl.x * 0.76 + fl.y * 0.65, -fl.x * 0.65 + fl.y * 0.76);
    float flag = fall(1.0, 0.75, length(fl / vec2(0.27, 0.1))) * step(0.06, uv.x);
    a = max(head, max(stem, flag));
    col *= 0.9 + 0.25 * clamp(uv.y * 0.5 - uv.x * 0.3 + 0.4, 0.0, 1.0);
  } else if (vShape > 6.5) {
    // Shock ring: thin, slightly lumpy and broken, its thickness a fraction of the radius.
    float ang = atan(uv.y, uv.x);
    float seed = vThick * 6.283;
    float wob = 1.0 + 0.05 * sin(ang * 5.0 + seed) + 0.03 * sin(ang * 11.0 - seed * 2.0);
    float w = 0.06;
    float d = abs(r / wob - (1.0 - w));
    float broken = 0.5 + 0.5 * smoothstep(-0.6, 0.6, sin(ang * 3.0 + seed * 3.0));
    a = fall(w, w * 0.15, d) * broken;
  } else {
    float cx = exp(-abs(uv.y) * 16.0) * fall(1.0, 0.0, abs(uv.x));
    float cy = exp(-abs(uv.x) * 16.0) * fall(1.0, 0.0, abs(uv.y));
    a = clamp(max(cx, cy) + exp(-r * r * 28.0), 0.0, 1.0);
    col = mix(col, vec3(1.0), exp(-r * r * 40.0) * 0.7);
  }
  a *= vColour.a;
  if (a < 0.003) discard;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * a, a * (1.0 - vAdd));
}
`;

export class Sprites {
  readonly mesh: Mesh;
  readonly spec: SpriteSpec = Sprites.defaults();
  count = 0;
  private readonly cap: number;
  private readonly state: Float32Array;
  private readonly state2: Float32Array;
  private readonly centre: InstancedBufferAttribute;
  private readonly colour: InstancedBufferAttribute;
  private readonly params: InstancedBufferAttribute;
  private readonly axis: InstancedBufferAttribute;
  private readonly geometry: InstancedBufferGeometry;
  private readonly attributes: InstancedBufferAttribute[];
  private readonly depth: Float32Array;
  private readonly order: Uint16Array;
  private readonly bucket: Uint16Array;
  private readonly counts = new Uint32Array(257);
  private cursor = 0;

  constructor(cap: number) {
    this.cap = cap;
    this.state = new Float32Array(cap * STRIDE);
    this.state2 = new Float32Array(cap * STRIDE2);
    this.depth = new Float32Array(cap);
    this.order = new Uint16Array(cap);
    this.bucket = new Uint16Array(cap);
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const make = (size: number): InstancedBufferAttribute => {
      const attribute = new InstancedBufferAttribute(new Float32Array(cap * size), size);
      attribute.setUsage(DynamicDrawUsage);
      return attribute;
    };
    this.centre = make(3);
    this.colour = make(4);
    this.params = make(4);
    this.axis = make(4);
    geometry.setAttribute('aCentre', this.centre);
    geometry.setAttribute('aColour', this.colour);
    geometry.setAttribute('aParams', this.params);
    geometry.setAttribute('aAxis', this.axis);
    geometry.instanceCount = 0;
    this.geometry = geometry;
    this.attributes = [this.centre, this.colour, this.params, this.axis];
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
    this.mesh.name = 'fxSprites';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  static defaults(): SpriteSpec {
    return {
      shape: SHAPE.glow, size0: 0.5, size1: 0.5, growEase: 0, r: 1, g: 1, b: 1, alpha: 1, add: 1, life: 0.5, delay: 0,
      fadeIn: 0, fadeOut: 1, rot: 0, spin: 0, drag: 0, gravity: 0, stretch: 0, thickness: 0.15, ax: 1, ay: 0, az: 0, floor: -1e9,
      ground: -1e9, fog: true,
    };
  }

  /** Resets the spec to defaults with the given shape and colour, and returns it for tweaking. */
  begin(shape: number, colour: Color, alpha = 1, add = 1): SpriteSpec {
    const s = this.spec;
    s.shape = shape;
    s.size0 = 0.5; s.size1 = 0.5; s.growEase = 0;
    s.r = colour.r; s.g = colour.g; s.b = colour.b;
    s.alpha = alpha; s.add = add;
    s.life = 0.5; s.delay = 0; s.fadeIn = 0; s.fadeOut = 1;
    s.rot = 0; s.spin = 0; s.drag = 0; s.gravity = 0; s.stretch = 0; s.thickness = 0.15;
    s.ax = 1; s.ay = 0; s.az = 0; s.floor = -1e9; s.ground = -1e9; s.fog = true;
    return s;
  }

  emit(x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): void {
    let i: number;
    if (this.count < this.cap) i = this.count++;
    else {
      // Full: recycle in turn, so the newest effect always shows.
      i = this.cursor;
      this.cursor = (this.cursor + 1) % this.cap;
    }
    const s = this.spec;
    const o = i * STRIDE;
    const st = this.state;
    st[o + F.px] = x; st[o + F.py] = y; st[o + F.pz] = z;
    st[o + F.vx] = vx; st[o + F.vy] = vy; st[o + F.vz] = vz;
    st[o + F.age] = -s.delay; st[o + F.life] = Math.max(0.001, s.life);
    st[o + F.size0] = s.size0; st[o + F.size1] = s.size1; st[o + F.grow] = s.growEase;
    st[o + F.r] = s.r; st[o + F.g] = s.g; st[o + F.b] = s.b; st[o + F.alpha] = s.alpha; st[o + F.add] = s.fog ? s.add : s.add + 2;
    st[o + F.shape] = s.shape; st[o + F.rot] = s.rot; st[o + F.spin] = s.spin;
    st[o + F.drag] = s.drag; st[o + F.gravity] = s.gravity;
    // Ring lumps and puff shapes vary by sprite.
    st[o + F.misc] = (i * 0.618034) % 1;
    const p = i * STRIDE2;
    const s2 = this.state2;
    s2[p + G.stretch] = s.stretch; s2[p + G.thickness] = s.thickness;
    s2[p + G.ax] = s.ax; s2[p + G.ay] = s.ay; s2[p + G.az] = s.az;
    s2[p + G.fadeIn] = s.fadeIn; s2[p + G.fadeOut] = s.fadeOut; s2[p + G.floor] = s.floor; s2[p + G.ground] = s.ground;
  }

  clear(): void {
    this.count = 0;
  }

  /** Ages and moves every sprite. Call before emitting this frame's sprites, so new ones show at full strength. */
  step(dt: number): void {
    const st = this.state;
    const s2 = this.state2;
    let i = 0;
    while (i < this.count) {
      const o = i * STRIDE;
      const age = st[o + F.age]! + dt;
      if (age >= st[o + F.life]!) {
        this.kill(i);
        continue;
      }
      st[o + F.age] = age;
      const drag = st[o + F.drag]!;
      if (drag > 0) {
        const k = Math.exp(-drag * dt);
        st[o + F.vx]! *= k; st[o + F.vy]! *= k; st[o + F.vz]! *= k;
      }
      st[o + F.vy]! -= st[o + F.gravity]! * dt;
      st[o + F.px]! += st[o + F.vx]! * dt;
      st[o + F.py]! += st[o + F.vy]! * dt;
      st[o + F.pz]! += st[o + F.vz]! * dt;
      const floor = s2[i * STRIDE2 + G.floor]!;
      if (st[o + F.py]! < floor) {
        st[o + F.py] = floor;
        if (st[o + F.vy]! < 0) st[o + F.vy] = 0;
      }
      st[o + F.rot]! += st[o + F.spin]! * dt;
      i += 1;
    }
  }

  private kill(i: number): void {
    const last = this.count - 1;
    if (i !== last) {
      this.state.copyWithin(i * STRIDE, last * STRIDE, last * STRIDE + STRIDE);
      this.state2.copyWithin(i * STRIDE2, last * STRIDE2, last * STRIDE2 + STRIDE2);
    }
    this.count = last;
    if (this.cursor >= this.count) this.cursor = 0;
  }

  /** Uploads the live sprites, far first. */
  write(camera: PerspectiveCamera): void {
    const n = this.count;
    const st = this.state;
    const s2 = this.state2;
    const e = camera.matrixWorld.elements;
    // Camera looks down its -Z; depth grows away from the camera.
    const fx = -e[8]!, fy = -e[9]!, fz = -e[10]!;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    let visible = 0;
    let minD = Infinity;
    let maxD = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const o = i * STRIDE;
      if (st[o + F.age]! < 0) continue;
      const d = (st[o + F.px]! - cx) * fx + (st[o + F.py]! - cy) * fy + (st[o + F.pz]! - cz) * fz;
      this.depth[i] = d;
      this.order[visible++] = i;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    // Counting sort into 256 depth buckets, far first.
    const counts = this.counts;
    counts.fill(0);
    const span = maxD - minD > 1e-4 ? 255.999 / (maxD - minD) : 0;
    for (let k = 0; k < visible; k += 1) {
      const b = 255 - Math.floor((this.depth[this.order[k]!]! - minD) * span);
      counts[b + 1]! += 1;
    }
    for (let b = 1; b < 257; b += 1) counts[b]! += counts[b - 1]!;
    for (let k = 0; k < visible; k += 1) {
      const idx = this.order[k]!;
      const b = 255 - Math.floor((this.depth[idx]! - minD) * span);
      this.bucket[counts[b]!++] = idx;
    }

    const centre = this.centre.array as Float32Array;
    const colour = this.colour.array as Float32Array;
    const params = this.params.array as Float32Array;
    const axis = this.axis.array as Float32Array;
    for (let k = 0; k < visible; k += 1) {
      const i = this.bucket[k]!;
      const o = i * STRIDE;
      const p = i * STRIDE2;
      const t = st[o + F.age]! / st[o + F.life]!;
      const ease = st[o + F.grow]!;
      const g = ease > 0 ? 1 - Math.pow(1 - t, ease) : t;
      const size = st[o + F.size0]! + (st[o + F.size1]! - st[o + F.size0]!) * g;
      const fadeIn = s2[p + G.fadeIn]!;
      let fade = Math.pow(1 - t, s2[p + G.fadeOut]!);
      if (fadeIn > 0) fade *= Math.min(1, st[o + F.age]! / fadeIn);
      centre[k * 3] = st[o + F.px]!;
      centre[k * 3 + 1] = st[o + F.py]!;
      centre[k * 3 + 2] = st[o + F.pz]!;
      colour[k * 4] = st[o + F.r]!;
      colour[k * 4 + 1] = st[o + F.g]!;
      colour[k * 4 + 2] = st[o + F.b]!;
      colour[k * 4 + 3] = st[o + F.alpha]! * fade;
      params[k * 4] = size;
      params[k * 4 + 1] = st[o + F.rot]!;
      params[k * 4 + 2] = st[o + F.shape]!;
      params[k * 4 + 3] = st[o + F.add]!;
      const shape = st[o + F.shape]!;
      if (shape === SHAPE.spark) {
        const stretch = s2[p + G.stretch]!;
        axis[k * 4] = st[o + F.vx]! * stretch;
        axis[k * 4 + 1] = st[o + F.vy]! * stretch;
        axis[k * 4 + 2] = st[o + F.vz]! * stretch;
      } else if (shape === SHAPE.ring) {
        axis[k * 4] = s2[p + G.ground]!;
      } else {
        axis[k * 4] = s2[p + G.ax]!;
        axis[k * 4 + 1] = s2[p + G.ay]!;
        axis[k * 4 + 2] = s2[p + G.az]!;
      }
      axis[k * 4 + 3] = shape === SHAPE.puff || shape === SHAPE.shock ? st[o + F.misc]! : s2[p + G.thickness]!;
    }
    this.geometry.instanceCount = visible;
    this.mesh.visible = visible > 0;
    if (visible > 0) {
      const list = this.attributes;
      for (let a = 0; a < list.length; a += 1) {
        const attribute = list[a]!;
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, visible * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    }
  }
}
