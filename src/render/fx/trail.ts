import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import type { PlayerState } from '../../sim/types';
import type { SlothView } from '../sloth';
import { SHAPE, type Sprites } from './bursts';

/**
 * Ribbons: every strip-shaped effect (the stick swoosh, wingtip and wind streaks, ground rings, cracks,
 * the rescue spiral) is written into one dynamic buffer each frame and drawn in a single call.
 * Same premultiplied blending as the sprites, so each pair of vertices picks how additive it is.
 */

const VERTEX = /* glsl */ `
attribute vec4 aColour;
attribute vec2 aUv;
attribute vec2 aMisc;
uniform float fogNear;
uniform float fogFar;
varying vec4 vColour;
varying vec2 vUv;
varying vec2 vMisc;
void main() {
  vec4 mv = viewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float fog = smoothstep(fogNear, fogFar, -mv.z);
  vColour = vec4(aColour.rgb, aColour.a * (1.0 - fog));
  vUv = aUv;
  vMisc = aMisc;
}
`;

const FRAGMENT = /* glsl */ `
// 1 below lo, 0 above hi: smoothstep with its edges the right way round, as GLSL requires.
float fall(float hi, float lo, float x) { return 1.0 - smoothstep(lo, hi, x); }
varying vec4 vColour;
varying vec2 vUv;
varying vec2 vMisc;
void main() {
  // vUv.y runs -1..1 across the strip; vMisc.y is how much of each side is soft.
  float soft = max(vMisc.y, 0.02);
  float a = vColour.a * fall(1.0, 1.0 - soft, abs(vUv.y));
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColour.rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * a, a * (1.0 - vMisc.x));
}
`;

export class Ribbons {
  readonly mesh: Mesh;
  private readonly maxVerts: number;
  private readonly maxIndices: number;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly uv: Float32Array;
  private readonly misc: Float32Array;
  private readonly idx: Uint16Array;
  private readonly attrs: BufferAttribute[];
  private readonly index: BufferAttribute;
  private readonly geometry: BufferGeometry;
  private verts = 0;
  private indices = 0;
  private stripStart = -1;
  /** Camera position for this frame's strips. */
  readonly cam = new Vector3();
  private readonly side = new Vector3();

  constructor(maxVerts: number) {
    this.maxVerts = maxVerts;
    this.maxIndices = maxVerts * 3;
    this.pos = new Float32Array(maxVerts * 3);
    this.col = new Float32Array(maxVerts * 4);
    this.uv = new Float32Array(maxVerts * 2);
    this.misc = new Float32Array(maxVerts * 2);
    this.idx = new Uint16Array(this.maxIndices);
    const geometry = new BufferGeometry();
    const make = (array: Float32Array, size: number): BufferAttribute => {
      const attribute = new BufferAttribute(array, size);
      attribute.setUsage(DynamicDrawUsage);
      return attribute;
    };
    const position = make(this.pos, 3);
    const colour = make(this.col, 4);
    const uv = make(this.uv, 2);
    const misc = make(this.misc, 2);
    geometry.setAttribute('position', position);
    geometry.setAttribute('aColour', colour);
    geometry.setAttribute('aUv', uv);
    geometry.setAttribute('aMisc', misc);
    this.index = new BufferAttribute(this.idx, 1);
    this.index.setUsage(DynamicDrawUsage);
    geometry.setIndex(this.index);
    geometry.setDrawRange(0, 0);
    this.geometry = geometry;
    this.attrs = [position, colour, uv, misc];
    const material = new ShaderMaterial({
      uniforms: UniformsUtils.clone(UniformsLib.fog),
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      fog: true,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'fxRibbons';
    this.mesh.frustumCulled = false;
    // Ground rings and strokes first, so dust and sparks sit over them.
    this.mesh.renderOrder = 10;
    this.mesh.visible = false;
  }

  begin(camera: PerspectiveCamera): void {
    this.verts = 0;
    this.indices = 0;
    this.stripStart = -1;
    this.cam.copy(camera.position);
  }

  /** Starts a new strip; the next pairs join each other but not the previous strip. */
  start(): void {
    this.stripStart = this.verts;
  }

  /**
   * One cross-section of a strip: a is the v = -1 side, b the v = +1 side. Alphas per side let a stroke fade
   * from its inner edge to a crisp outer one; softB (default soft) sets the softness of the b side alone.
   * Returns false when the buffer is full.
   */
  pair(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    r: number, g: number, b: number, alphaA: number, alphaB: number, u: number, add: number, soft: number,
    softB = soft,
  ): boolean {
    if (this.verts + 2 > this.maxVerts || this.indices + 6 > this.maxIndices) return false;
    const v = this.verts;
    const p = this.pos, c = this.col, t = this.uv, m = this.misc;
    p[v * 3] = ax; p[v * 3 + 1] = ay; p[v * 3 + 2] = az;
    p[v * 3 + 3] = bx; p[v * 3 + 4] = by; p[v * 3 + 5] = bz;
    c[v * 4] = r; c[v * 4 + 1] = g; c[v * 4 + 2] = b; c[v * 4 + 3] = alphaA;
    c[v * 4 + 4] = r; c[v * 4 + 5] = g; c[v * 4 + 6] = b; c[v * 4 + 7] = alphaB;
    t[v * 2] = u; t[v * 2 + 1] = -1; t[v * 2 + 2] = u; t[v * 2 + 3] = 1;
    m[v * 2] = add; m[v * 2 + 1] = soft; m[v * 2 + 2] = add; m[v * 2 + 3] = softB;
    if (this.stripStart >= 0 && v - 2 >= this.stripStart) {
      const i = this.idx;
      const n = this.indices;
      i[n] = v - 2; i[n + 1] = v - 1; i[n + 2] = v;
      i[n + 3] = v - 1; i[n + 4] = v + 1; i[n + 5] = v;
      this.indices = n + 6;
    }
    this.verts = v + 2;
    return true;
  }

  /** A camera-facing cross-section centred on (x, y, z) for a strip heading along (tx, ty, tz). */
  facing(
    x: number, y: number, z: number, tx: number, ty: number, tz: number, halfWidth: number,
    r: number, g: number, b: number, alpha: number, u: number, add: number, soft: number,
  ): boolean {
    const vx = this.cam.x - x, vy = this.cam.y - y, vz = this.cam.z - z;
    const s = this.side.set(ty * vz - tz * vy, tz * vx - tx * vz, tx * vy - ty * vx);
    const len = s.length();
    if (len < 1e-6) s.set(0, halfWidth, 0);
    else s.multiplyScalar(halfWidth / len);
    return this.pair(x - s.x, y - s.y, z - s.z, x + s.x, y + s.y, z + s.z, r, g, b, alpha, alpha, u, add, soft);
  }

  end(): void {
    this.geometry.setDrawRange(0, this.indices);
    this.mesh.visible = this.indices > 0;
    if (this.indices === 0) return;
    for (let a = 0; a < this.attrs.length; a += 1) {
      const attribute = this.attrs[a]!;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, this.verts * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    this.index.clearUpdateRanges();
    this.index.addUpdateRange(0, this.indices);
    this.index.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------------------------
// The stick swoosh: a crescent brush stroke swept by the outer half of the stick, like a sword arc in
// a feature-animated film. Widest and brightest just behind the tip, feathered on the inside, crisp on
// the outside, with a few fine streaks along it. It holds through hit-stop with the action.

const HISTORY = 40;
/** Seconds each part of the stroke lives after the stick passes. */
const LIFE = 0.14;
/** Spline segments across the visible arc, however few frames it spans. */
const SEGMENTS = 40;
const MAX_SUB = 14;
const MAX_POINTS = HISTORY * MAX_SUB + 1;
/** Per evaluated point: tip xyz, mid-stick xyz, age, arc length from the tail. */
const PT = 8;
/** Recording stops here at the latest, before the follow-through swings back. */
const END_T = 0.3;
/** Tip moves shorter than this (m) add no sample, so a slowing stick does not bunch the head into a knot. */
const MIN_STEP = 0.02;
/** Where the stroke is widest, as a fraction of its length from the tail. */
const PEAK = 0.8;
/** Streaks: across the width (0 the tip path, 1 the inner edge), then where each starts and ends along it. */
const STREAKS = [
  [0.26, 0.2, 0.93],
  [0.45, 0.32, 0.98],
  [0.63, 0.14, 0.84],
  [0.8, 0.42, 0.95],
] as const;

const CREAM = new Color('#FFE4C4');
const CORAL = new Color('#FF7A4D');
const CORAL_TAIL = new Color('#FF6A5E');
const MOLTEN = new Color('#FFB43A');
const MAGENTA = new Color('#FF3D9E');
const GOLD = new Color('#FFC94D');
const RIM_COLD = new Color('#FFF6E8');
const RIM_WARM = new Color('#FFC8A0');
const RIM_HOT = new Color('#FFD65C');

function heatColour(heat: number, a: Color, b: Color, c: Color, out: Color): Color {
  if (heat < 0.5) return out.copy(a).lerp(b, heat * 2);
  return out.copy(b).lerp(c, (heat - 0.5) * 2);
}

function smooth(lo: number, hi: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

export class Swoosh {
  private readonly base = new Float32Array(HISTORY * 3);
  private readonly tip = new Float32Array(HISTORY * 3);
  private readonly age = new Float32Array(HISTORY);
  private readonly swing = new Int32Array(HISTORY);
  private readonly pts = new Float32Array(MAX_POINTS * PT);
  /** Inner direction per point after the camera correction, unit length times the half-stick. */
  private readonly inward = new Float32Array(MAX_POINTS * 3);
  private readonly widthK = new Float32Array(MAX_POINTS);
  private readonly alphaK = new Float32Array(MAX_POINTS);
  private head = 0;
  private size = 0;
  private swingId = 0;
  private lastSwing = -1;
  /** The swing still adding samples, or -1. Once a swing stops, its stroke only drains away from the tail. */
  private liveId = -1;
  /** Full length of each recent swing's stroke when it stopped, by swing id modulo 4. */
  private readonly fullLength = new Float32Array(4);
  private readonly lastMove = new Vector3();
  private haveMove = false;
  private readonly head0 = new Color();
  private readonly tail0 = new Color();
  private readonly rim = new Color();
  private readonly col = new Color();
  private readonly b = new Vector3();
  private readonly d = new Vector3();
  private readonly n = new Vector3();
  private readonly s = new Vector3();
  private readonly lastTip = new Vector3();
  private haveTip = false;

  constructor(
    private readonly sloth: SlothView,
    private readonly sprites: Sprites,
    private readonly rand: () => number,
  ) {}

  update(player: PlayerState, dt: number): void {
    for (let i = 0; i < this.size; i += 1) this.age[this.slot(i)]! += dt;
    while (this.size > 0 && this.age[this.slot(this.size - 1)]! > LIFE) this.size -= 1;

    const t = player.swingTime;
    if (t >= 0 && (this.lastSwing < 0 || t < this.lastSwing)) {
      this.swingId += 1;
      this.liveId = this.swingId;
      this.fullLength[this.swingId & 3] = 0;
      this.haveTip = false;
      this.haveMove = false;
    }
    this.lastSwing = t;
    // Frozen frames (hit-stop) change nothing, so the stroke holds with the action.
    if (dt <= 0) return;
    // Trace from the end of the cock until the stick stops sweeping forward.
    if (this.liveId === this.swingId && (t < 0 || t > END_T)) this.liveId = -1;
    if (this.liveId !== this.swingId || t < 0.045) return;
    const tip = this.sloth.stickTip;
    const base = this.sloth.stickBase;
    if (this.haveTip) {
      const mx = tip.x - this.lastTip.x, my = tip.y - this.lastTip.y, mz = tip.z - this.lastTip.z;
      if (Math.hypot(mx, my, mz) < MIN_STEP) return;
      // The follow-through turning back would fold the stroke over itself: the swing is over.
      if (this.haveMove && mx * this.lastMove.x + my * this.lastMove.y + mz * this.lastMove.z < 0) {
        this.liveId = -1;
        return;
      }
      this.lastMove.set(mx, my, mz);
      this.haveMove = true;
    }
    const h = this.head;
    this.tip[h * 3] = tip.x; this.tip[h * 3 + 1] = tip.y; this.tip[h * 3 + 2] = tip.z;
    this.base[h * 3] = base.x; this.base[h * 3 + 1] = base.y; this.base[h * 3 + 2] = base.z;
    this.age[h] = 0;
    this.swing[h] = this.swingId;
    this.head = (h + 1) % HISTORY;
    this.size = Math.min(HISTORY, this.size + 1);

    // Molten sparks shed from the tip at full heat.
    const heat = player.chainHeat;
    if (heat > 0.6 && this.haveTip) {
      const rate = 170 * (heat - 0.6) / 0.4;
      const count = Math.floor(rate * dt + this.rand());
      const ivx = (tip.x - this.lastTip.x) / dt, ivy = (tip.y - this.lastTip.y) / dt, ivz = (tip.z - this.lastTip.z) / dt;
      for (let i = 0; i < count; i += 1) {
        const k = this.rand();
        const inner = this.rand() * 0.25;
        const x = this.lastTip.x + (tip.x - this.lastTip.x) * k + (base.x - tip.x) * inner;
        const y = this.lastTip.y + (tip.y - this.lastTip.y) * k + (base.y - tip.y) * inner;
        const z = this.lastTip.z + (tip.z - this.lastTip.z) * k + (base.z - tip.z) * inner;
        const spark = this.sprites.begin(SHAPE.spark, this.rand() < 0.55 ? GOLD : MAGENTA, 0.85, 1);
        spark.size0 = 0.06;
        spark.size1 = 0.02;
        spark.life = 0.22 + this.rand() * 0.2;
        spark.drag = 3;
        spark.gravity = 7;
        spark.stretch = 0.03;
        spark.fadeOut = 1.4;
        sparkVelocity(this.rand, ivx, ivy, ivz, this.s);
        this.sprites.emit(x, y, z, this.s.x, this.s.y, this.s.z);
      }
    }
    this.lastTip.copy(tip);
    this.haveTip = true;
  }

  draw(ribbons: Ribbons, heat: number): void {
    if (this.size < 2) return;
    heatColour(heat, CREAM, CORAL, MOLTEN, this.head0);
    heatColour(heat, CREAM, CORAL_TAIL, MAGENTA, this.tail0);
    heatColour(heat, RIM_COLD, RIM_WARM, RIM_HOT, this.rim);
    // Oldest first: each run of samples from one swing is its own stroke.
    let k = this.size - 1;
    while (k >= 0) {
      const id = this.swing[this.slot(k)]!;
      let end = k;
      while (end - 1 >= 0 && this.swing[this.slot(end - 1)] === id) end -= 1;
      this.stroke(ribbons, heat, k, end, id);
      k = end - 1;
    }
  }

  /** One stroke over history entries oldest..newest (k indices, oldest > newest). */
  private stroke(ribbons: Ribbons, heat: number, oldest: number, newest: number, id: number): void {
    const samples = oldest - newest + 1;
    if (samples < 2) return;
    const sub = Math.min(MAX_SUB, Math.max(1, Math.ceil(SEGMENTS / (samples - 1))));
    const pts = this.pts;
    let m = 0;
    for (let k = oldest; k > newest; k -= 1) {
      const i1 = this.slot(k), i2 = this.slot(k - 1);
      const i0 = k + 1 <= oldest ? this.slot(k + 1) : i1;
      const i3 = k - 2 >= newest ? this.slot(k - 2) : i2;
      for (let s = 0; s < sub; s += 1) m = this.evaluate(i0, i1, i2, i3, s / sub, m);
    }
    const last = this.slot(newest);
    m = this.evaluate(last, last, last, last, 0, m);

    // Arc length from the tail.
    let total = 0;
    pts[7] = 0;
    for (let i = 1; i < m; i += 1) {
      const o = i * PT, p = o - PT;
      total += Math.hypot(pts[o]! - pts[p]!, pts[o + 1]! - pts[p + 1]!, pts[o + 2]! - pts[p + 2]!);
      pts[o + 7] = total;
    }
    if (total < 0.01) return;
    // While the swing is live, the stroke's shape spans its whole length. Once it stops, the tail drains
    // along the path towards the tip and what is left is the same crescent scaled down with its length,
    // so it thins to nothing at the tip rather than bunching into a patch.
    let full = total;
    if (id === this.liveId) this.fullLength[id & 3] = total;
    else if (this.fullLength[id & 3]! > 0) full = Math.max(total, this.fullLength[id & 3]!);
    const left = total / full;
    // A stroke that has barely started is narrow, so the stick does not drag a slab behind it.
    const grown = Math.min(1, full / 1.4) * Math.pow(left, 0.85);

    // Width and inward direction per point. The swept band lies between the tip and mid-stick paths; when
    // that band turns edge-on to the camera it leans towards facing it, so the crescent always reads.
    const cam = ribbons.cam;
    let sign = 1;
    for (let i = 0; i < m; i += 1) {
      const o = i * PT;
      const a = Math.max(0, i - 1) * PT, c = Math.min(m - 1, i + 1) * PT;
      const tx = pts[c]! - pts[a]!, ty = pts[c + 1]! - pts[a + 1]!, tz = pts[c + 2]! - pts[a + 2]!;
      const wx = pts[o + 3]! - pts[o]!, wy = pts[o + 4]! - pts[o + 1]!, wz = pts[o + 5]! - pts[o + 2]!;
      const half = Math.hypot(wx, wy, wz);
      const vx = cam.x - pts[o]!, vy = cam.y - pts[o + 1]!, vz = cam.z - pts[o + 2]!;
      const vl = Math.hypot(vx, vy, vz) || 1;
      // Normal of the swept band, and how squarely it faces the camera.
      this.n.set(ty * wz - tz * wy, tz * wx - tx * wz, tx * wy - ty * wx);
      const nl = this.n.length();
      const facing = nl > 1e-8 ? Math.abs(this.n.x * vx + this.n.y * vy + this.n.z * vz) / (nl * vl) : 0;
      // Camera-facing side, on the same side as the stick.
      this.s.set(ty * vz - tz * vy, tz * vx - tx * vz, tx * vy - ty * vx);
      const sl = this.s.length();
      if (sl > 1e-8) {
        const dot = this.s.x * wx + this.s.y * wy + this.s.z * wz;
        if (Math.abs(dot) > 1e-6 * sl * half) sign = dot >= 0 ? 1 : -1;
        this.s.multiplyScalar(sign / sl);
      } else this.s.set(0, 0, 0);
      const lean = 1 - smooth(0.2, 0.6, facing);
      const ix = (half > 1e-6 ? wx / half : 0) * (1 - lean) + this.s.x * lean;
      const iy = (half > 1e-6 ? wy / half : 0) * (1 - lean) + this.s.y * lean;
      const iz = (half > 1e-6 ? wz / half : 0) * (1 - lean) + this.s.z * lean;
      const il = Math.hypot(ix, iy, iz) || 1;
      const f = half / il;
      this.inward[i * 3] = ix * f; this.inward[i * 3 + 1] = iy * f; this.inward[i * 3 + 2] = iz * f;

      const along = pts[o + 7]! / total;
      const life = Math.max(0, 1 - pts[o + 6]! / LIFE);
      const q = (along - PEAK) / (1 - PEAK);
      // Draining, the head end narrows to a point too, so the last of it is a sliver rather than a block.
      const profile = along < PEAK ? Math.pow(along / PEAK, 1.5) : Math.sqrt(Math.max(0, 1 - (0.6 + 0.4 * (1 - left)) * q * q));
      this.widthK[i] = profile * Math.pow(life, 0.45) * grown * (0.85 + 0.15 * heat);
      this.alphaK[i] = (0.3 + 0.7 * smooth(0.15, 0.85, along)) * smooth(0, 0.18, along) * Math.min(1, life * 2.2) * (0.35 + 0.65 * left);
    }

    // Body: feathered inner edge (alpha 0, fully soft) to a crisp outer edge on the tip path.
    const bodyAdd = 0.05 + 0.15 * heat;
    // When hot, the magenta of the tail runs up most of the body and the molten gold gathers at the head.
    const hot = Math.max(0, heat - 0.5) * 2;
    const goldFrom = 0.1 + 0.55 * hot;
    ribbons.start();
    for (let i = 0; i < m; i += 1) {
      const o = i * PT;
      const along = pts[o + 7]! / total;
      this.col.copy(this.tail0).lerp(this.head0, smooth(goldFrom, 0.97, along));
      const w = this.widthK[i]!;
      const px = pts[o]!, py = pts[o + 1]!, pz = pts[o + 2]!;
      ribbons.pair(
        px + this.inward[i * 3]! * w, py + this.inward[i * 3 + 1]! * w, pz + this.inward[i * 3 + 2]! * w, px, py, pz,
        this.col.r, this.col.g, this.col.b, 0.5 * this.alphaK[i]!, this.alphaK[i]!, along, bodyAdd, 1, 0.08,
      );
    }
    // Rim: a hot sliver along the outer edge.
    ribbons.start();
    const rim = this.rim;
    for (let i = 0; i < m; i += 1) {
      const o = i * PT;
      const w = this.widthK[i]! * 0.28;
      const px = pts[o]!, py = pts[o + 1]!, pz = pts[o + 2]!;
      ribbons.pair(
        px + this.inward[i * 3]! * w, py + this.inward[i * 3 + 1]! * w, pz + this.inward[i * 3 + 2]! * w, px, py, pz,
        rim.r, rim.g, rim.b, 0.2 * this.alphaK[i]!, this.alphaK[i]!, pts[o + 7]! / total, 0.25 + 0.15 * heat, 1, 0.1,
      );
    }
    // Fine streaks along the stroke, each over its own stretch so none reads as a centre stripe.
    for (let st = 0; st < STREAKS.length; st += 1) {
      const across = STREAKS[st]![0], from = STREAKS[st]![1], to = STREAKS[st]![2];
      ribbons.start();
      for (let i = 0; i < m; i += 1) {
        const o = i * PT;
        const along = pts[o + 7]! / total;
        if (along < from || along > to) continue;
        const fade = Math.sin(Math.PI * (along - from) / (to - from));
        const w = this.widthK[i]! * across;
        const a = Math.max(0, i - 1) * PT, c = Math.min(m - 1, i + 1) * PT;
        ribbons.facing(
          pts[o]! + this.inward[i * 3]! * w, pts[o + 1]! + this.inward[i * 3 + 1]! * w, pts[o + 2]! + this.inward[i * 3 + 2]! * w,
          pts[c]! - pts[a]!, pts[c + 1]! - pts[a + 1]!, pts[c + 2]! - pts[a + 2]!,
          0.008 + 0.012 * this.widthK[i]!, rim.r, rim.g, rim.b, 0.5 * fade * this.alphaK[i]! * (1 - across * 0.4), along, 0.4, 1,
        );
      }
    }
  }

  /** Writes one point of the stroke: the stick swept as a rotating segment, so the tip follows an arc between frames. */
  private evaluate(i0: number, i1: number, i2: number, i3: number, u: number, m: number): number {
    const b = this.b, d = this.d;
    spline(this.base, i0, i1, i2, i3, u, b);
    // Direction of the stick: Catmull-Rom on base-to-tip, renormalised to the interpolated length.
    const t = this.tip, B = this.base;
    const len1 = Math.hypot(t[i1 * 3]! - B[i1 * 3]!, t[i1 * 3 + 1]! - B[i1 * 3 + 1]!, t[i1 * 3 + 2]! - B[i1 * 3 + 2]!);
    const len2 = Math.hypot(t[i2 * 3]! - B[i2 * 3]!, t[i2 * 3 + 1]! - B[i2 * 3 + 1]!, t[i2 * 3 + 2]! - B[i2 * 3 + 2]!);
    spline(t, i0, i1, i2, i3, u, d);
    d.sub(b);
    const len = len1 + (len2 - len1) * u;
    const dl = d.length();
    if (dl > 1e-6) d.multiplyScalar(len / dl);
    const o = m * PT;
    const p = this.pts;
    p[o] = b.x + d.x; p[o + 1] = b.y + d.y; p[o + 2] = b.z + d.z;
    p[o + 3] = b.x + d.x * 0.5; p[o + 4] = b.y + d.y * 0.5; p[o + 5] = b.z + d.z * 0.5;
    p[o + 6] = this.age[i1]! + (this.age[i2]! - this.age[i1]!) * u;
    return m + 1;
  }

  private slot(k: number): number {
    return (this.head - 1 - k + HISTORY * 2) % HISTORY;
  }
}

/** Sparks drift on with a little of the tip's speed and fall away. */
function sparkVelocity(rand: () => number, vx: number, vy: number, vz: number, out: Vector3): void {
  out.set(vx * 0.12 + (rand() - 0.5) * 3, vy * 0.12 + rand() * 2.2, vz * 0.12 + (rand() - 0.5) * 3);
}

function spline(src: Float32Array, i0: number, i1: number, i2: number, i3: number, u: number, out: Vector3): void {
  const u2 = u * u, u3 = u2 * u;
  const w0 = -0.5 * u3 + u2 - 0.5 * u;
  const w1 = 1.5 * u3 - 2.5 * u2 + 1;
  const w2 = -1.5 * u3 + 2 * u2 + 0.5 * u;
  const w3 = 0.5 * u3 - 0.5 * u2;
  out.set(
    src[i0 * 3]! * w0 + src[i1 * 3]! * w1 + src[i2 * 3]! * w2 + src[i3 * 3]! * w3,
    src[i0 * 3 + 1]! * w0 + src[i1 * 3 + 1]! * w1 + src[i2 * 3 + 1]! * w2 + src[i3 * 3 + 1]! * w3,
    src[i0 * 3 + 2]! * w0 + src[i1 * 3 + 2]! * w1 + src[i2 * 3 + 2]! * w2 + src[i3 * 3 + 2]! * w3,
  );
}
