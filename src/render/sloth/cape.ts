import {
  BufferAttribute,
  Matrix4,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  Sphere,
  UnsignedByteType,
  Vector3,
} from 'three';
import { bodyBackZ, CAPE_CLEAR, CLASP, injectRim, liftShadow, noise3, smooth, torsoProfile, torsoWeights } from './model';

const NS = 56;
const NT = 16;
const S0 = -0.06;
const SPAN = 3.0;
const HALF_WIDTH = 0.7;

/** Leaf outline, 0..1 across, at s (0 stem end, 1 tip): rounded at the stem, tapering to a point. */
function shape(s: number): number {
  if (s < 0) return 0;
  const u = 2 * s - 1;
  if (u < 0) return Math.sqrt(Math.max(0, 1 - (-u) ** 2.6));
  return Math.max(0, 1 - u ** 2.2) * (1 - 0.1 * u);
}

/** Half width of the open leaf at s, metres. */
function width(s: number): number {
  return Math.max(0.014, HALF_WIDTH * shape(s));
}

function sAt(i: number): number {
  return S0 + (1 - S0) * (i / NS);
}

function leafTexture(): DataTexture {
  const W = 512, H = 128;
  const data = new Uint8Array(W * H * 4);
  const base = new Color('#54B65A'), dark = new Color('#3E9A4C'), vein = new Color('#B4E58E'), yellow = new Color('#A9C94F');
  const edgeCol = new Color('#6E8A3A');
  const midrib = new Color('#D6EE9C');
  const c = new Color();
  const tears = [0.17, 0.31, 0.46, 0.63, 0.78, 0.88];
  for (let j = 0; j < H; j++) {
    const t = (j + 0.5) / H * 2 - 1;
    const at = Math.abs(t);
    for (let i = 0; i < W; i++) {
      const s = S0 + (1 - S0) * (i + 0.5) / W;
      c.copy(base).lerp(dark, smooth(0.3, 1, at) * 0.45);
      c.lerp(yellow, (1 - smooth(0, 0.25, at)) * 0.25);
      const n = noise3(s * 40, t * 6, 1.7);
      c.multiplyScalar(0.92 + 0.16 * n);
      // Side veins sweep towards the tip as they go out.
      const q = (s - 0.1 * at ** 1.25) * 64;
      const fq = Math.abs(q - Math.round(q));
      const major = Math.round(q) % 5 === 0 ? 1 : 0.45;
      c.lerp(vein, (1 - smooth(0.04, 0.16, fq)) * major * 0.4 * smooth(0.04, 0.14, at));
      // A broad pale midrib with a darker groove each side, so it reads even on the folded leaf.
      const rib = 0.05 * (1 - 0.5 * Math.max(0, s));
      c.multiplyScalar(1 - 0.3 * Math.exp(-(((at - rib * 1.4) / (rib * 0.45)) ** 2)));
      c.lerp(midrib, 1 - smooth(rib * 0.55, rib * 1.1, at));
      c.lerp(edgeCol, smooth(0.9, 0.97, at) * 0.6);
      let a = 1 - smooth(0.955, 0.975, at + 0.012 * Math.sin(s * 120));
      if (s < 0) a = 1 - smooth(0.6, 0.9, at);
      for (const k of tears) {
        const side = (Math.round(k * 100) % 2) * 2 - 1;
        if (side * t < 0) continue;
        const d = Math.abs(s - 0.1 * at ** 1.25 - k);
        const open = smooth(0.5, 1, at) * 0.006;
        if (at > 0.5 && d < open) a = 0;
      }
      const o = (j * W + i) * 4;
      data[o] = Math.round(toSrgb(c.r) * 255);
      data[o + 1] = Math.round(toSrgb(c.g) * 255);
      data[o + 2] = Math.round(toSrgb(c.b) * 255);
      data[o + 3] = Math.round(a * 255);
    }
  }
  const tex = new DataTexture(data, W, H, RGBAFormat, UnsignedByteType);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function toSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}


// ---------------------------------------------------------------- folded layout

/** Length of the folded leaf from the clasp to its tip (the backs of his knees), and of the stem above it. */
const FOLD_LEN = 0.8;
const FOLD_STEM = 0.075;
/** Widest half width of the folded leaf: narrower than his back, so brown sides and arms frame it. */
const FOLD_W = 0.2;


/** Body queries are only meaningful over the torso. */
function body(x: number, y: number): number {
  const yy = Math.min(1.0, Math.max(0.2, y));
  const v = Math.acos(Math.min(1, Math.max(-1, (0.6 - yy) / 0.44))) / Math.PI;
  const rx = torsoProfile(v).rx;
  return bodyBackZ(Math.max(-rx, Math.min(rx, x)), yy) - CAPE_CLEAR;
}

function bodyRx(y: number): number {
  const yy = Math.min(1.0, Math.max(0.2, y));
  return torsoProfile(Math.acos(Math.min(1, Math.max(-1, (0.6 - yy) / 0.44))) / Math.PI).rx;
}

interface Rest {
  /** Rest midrib per row, bind space. */
  mid: Vector3[];
  /** Folded half width per row. */
  half: number[];
  /** Arc length down the leaf per row, 0 at the clasp, negative up the stem. */
  u: number[];
}

let rest: Rest | null = null;

/** The folded leaf at rest: from the clasp it lies over his back and bottom, then hangs straight down. */
function restLayout(): Rest {
  if (rest) return rest;
  const poly: Vector3[] = [];
  const arc: number[] = [];
  let deepest = 0;
  for (let y = CLASP.y; y > -0.2; y -= 0.002) {
    const x = CLASP.x * smooth(0.55, CLASP.y, y);
    deepest = Math.min(deepest, body(x, y));
    const p = new Vector3(x, y, deepest);
    if (poly.length) arc.push(arc[arc.length - 1]! + p.distanceTo(poly[poly.length - 1]!));
    else arc.push(0);
    poly.push(p);
  }
  poly[0]!.z = CLASP.z;
  const stemDir = new Vector3(0.5, 0.8, -0.35).normalize();
  const mid: Vector3[] = [], half: number[] = [], u: number[] = [];
  for (let i = 0; i <= NS; i++) {
    const s = sAt(i);
    if (s < 0) {
      const k = s / S0;
      const p = CLASP.clone().addScaledVector(stemDir, k * FOLD_STEM).add(new Vector3(0, 0, -0.02 * k * k));
      mid.push(p);
      half.push(0.006);
      u.push(-k * FOLD_STEM);
      continue;
    }
    const target = s * FOLD_LEN;
    let j = 1;
    while (j < arc.length - 1 && arc[j]! < target) j++;
    const t = (target - arc[j - 1]!) / Math.max(1e-6, arc[j]! - arc[j - 1]!);
    const p = poly[j - 1]!.clone().lerp(poly[j]!, Math.min(1, Math.max(0, t)));
    mid.push(p);
    // Gathered narrow at the clasp, broad over his back, pointed at the tip.
    half.push(Math.max(0.008, FOLD_W * shape(s) * (0.55 + 0.45 * smooth(0.04, 0.42, s))));
    u.push(target);
  }
  rest = { mid, half, u };
  return rest;
}

/** 1 where the folded leaf covers the torso surface point p (bind space), so the fur there is kept short. */
export function capeCover(p: Vector3): number {
  if (p.z > -0.02) return 0;
  const r = restLayout();
  const top = 1 - smooth(CLASP.y + 0.0, CLASP.y + 0.05, p.y);
  if (top <= 0) return 0;
  // Rows run downwards; find the pair bracketing p.y.
  let best = 0;
  for (let i = 1; i <= NS; i++) {
    if (sAt(i) < 0) continue;
    const a = r.mid[i - 1]!, b = r.mid[i]!;
    if (p.y > a.y + 1e-6 || p.y < b.y - 1e-6) continue;
    const t = (a.y - p.y) / Math.max(1e-6, a.y - b.y);
    const x = a.x + (b.x - a.x) * t;
    const hw = Math.max(0.03, r.half[i - 1]! + (r.half[i]! - r.half[i - 1]!) * t);
    best = Math.max(best, 1 - smooth(hw + 0.005, hw + 0.05, Math.abs(p.x - x)));
  }
  if (p.y > r.mid[NS]!.y && p.y < CLASP.y + 0.05 && best === 0) {
    // Above the first full row: the gathered neck.
    best = 1 - smooth(0.04, 0.08, Math.abs(p.x - CLASP.x));
  }
  return best * top * smooth(-0.02, -0.08, p.z);
}

// ---------------------------------------------------------------- cape

export interface CapeState {
  /** Spring value: 0 folded, 1 open, overshoots. */
  open: number;
  /** Paws in chest space. */
  handL: Vector3;
  handR: Vector3;
  /** Animation time (stops in hit-stop) and its step. */
  time: number;
  dt: number;
  /** 0..1 flutter amount from airspeed. */
  flutter: number;
  /** 0..1 dive: the canopy narrows and sweeps back. */
  dive: number;
  /** Airspeed, m/s. */
  speed: number;
  /** Gravity, inertia and air drag on the folded leaf, in hips space (bind axes), m/s^2. */
  force: Vector3;
  /** Skin matrices into the sloth's object space (bone world x bone inverse), as the body uses. */
  hips: Matrix4;
  spine: Matrix4;
  chest: Matrix4;
  /** Chest bone frame in object space, for the open canopy. */
  chestFrame: Matrix4;
}

export interface Cape {
  mesh: Mesh;
  update(state: CapeState): void;
  triangles: number;
}

/** Damped spring with substeps; holds still when dt is 0. */
class Spring {
  x = 0;
  v = 0;
  constructor(private readonly omega: number, private readonly zeta: number) {}
  step(target: number, dt: number): number {
    if (dt <= 0) return this.x;
    const n = Math.ceil(dt / (1 / 120));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (this.omega * this.omega * (target - this.x) - 2 * this.zeta * this.omega * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

export function createCape(): Cape {
  const count = (NS + 1) * (NT + 1);
  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const idx: number[] = [];
  for (let i = 0; i <= NS; i++) {
    for (let j = 0; j <= NT; j++) {
      const k = i * (NT + 1) + j;
      uv[k * 2] = i / NS;
      uv[k * 2 + 1] = j / NT;
    }
  }
  for (let i = 0; i < NS; i++) {
    for (let j = 0; j < NT; j++) {
      const a = i * (NT + 1) + j, b = a + NT + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new BufferGeometry();
  const posAttr = new BufferAttribute(pos, 3);
  const nrmAttr = new BufferAttribute(nrm, 3);
  posAttr.setUsage(DynamicDrawUsage);
  nrmAttr.setUsage(DynamicDrawUsage);
  g.setAttribute('position', posAttr);
  g.setAttribute('normal', nrmAttr);
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.boundingSphere = new Sphere(new Vector3(0, 0.8, 0), 3.5);

  const material = new MeshStandardMaterial({
    map: leafTexture(), side: DoubleSide, alphaTest: 0.5, roughness: 0.5, metalness: 0,
  });
  const sun = new Vector3(-0.5, 0.75, -0.4).normalize();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = { value: sun };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunDir;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec3 sunView = ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz;
          vec3 Ls = sunView * inversesqrt( max( dot( sunView, sunView ), 1e-8 ) );
          float through = saturate( -dot( normal, Ls ) );
          vec3 capeView = -vViewPosition * inversesqrt( max( dot( vViewPosition, vViewPosition ), 1e-8 ) );
          float facing = 0.5 + 0.5 * saturate( dot( capeView, Ls ) );
          totalEmissiveRadiance += diffuseColor.rgb * vec3( 1.25, 1.1, 0.55 ) * through * facing * 0.85;
          // Soft fill so folds and ripples shade gently instead of going dark.
          totalEmissiveRadiance += diffuseColor.rgb * vec3( 0.16, 0.18, 0.12 );
        }`);
    injectRim(shader, 0.15);
    liftShadow(shader, 0.045);
  };
  material.customProgramCacheKey = () => 'slothCape';
  const mesh = new Mesh(g, material);
  mesh.name = 'slothCape';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const R = restLayout();
  const W = R.mid.map((p) => torsoWeights(Math.min(0.97, p.y)));
  const lift = new Spring(8.5, 0.28);
  const swing = new Spring(7, 0.24);
  const D: Vector3[] = R.mid.map((p) => p.clone());
  const T = new Vector3(), Dv = new Vector3(), F = new Vector3(), U = new Vector3(), M = new Vector3(), m = new Vector3();
  const fold = new Vector3(), open = new Vector3(), a = new Vector3(), b = new Vector3(), n = new Vector3();
  const back = new Vector3(), sk = new Vector3();
  const e = new Float32Array(16);
  let i0 = 0;
  while (sAt(i0) < 0) i0++;

  const skin = (p: Vector3, i: number, st: CapeState, out: Vector3) => {
    const w = W[i]!;
    for (let k = 0; k < 16; k++) {
      e[k] = st.hips.elements[k]! * w.hips + st.spine.elements[k]! * w.spine + st.chest.elements[k]! * w.chest;
    }
    const x = p.x, y = p.y, z = p.z;
    out.set(e[0]! * x + e[4]! * y + e[8]! * z + e[12]!, e[1]! * x + e[5]! * y + e[9]! * z + e[13]!, e[2]! * x + e[6]! * y + e[10]! * z + e[14]!);
  };

  const update = (st: CapeState) => {
    const o = st.open > 1 ? 1 + (st.open - 1) * 0.7 : Math.max(0, st.open);

    // Folded: the leaf hangs where gravity, inertia and the airflow point it, lagging on springs.
    const f = st.force;
    const down = Math.max(-f.y, 2.5);
    const falling = smooth(5, -4, -f.y);
    const liftTarget = Math.min(1.35, Math.max(-0.25, Math.atan2(-f.z, down) + 1.1 * falling));
    const swingTarget = Math.min(0.6, Math.max(-0.6, Math.atan2(f.x, down)));
    const al = lift.step(liftTarget, st.dt);
    const be = swing.step(swingTarget, st.dt);
    const speedK = smooth(3, 14, st.speed);
    const rip = 0.008 + 0.014 * speedK;
    const ripW = 16 + st.speed * 1.1;
    for (let i = 0; i <= NS; i++) {
      if (i <= i0) {
        D[i]!.copy(R.mid[i]!);
        continue;
      }
      const gi = smooth(0.15, 0.7, R.u[i]! / FOLD_LEN);
      T.subVectors(R.mid[i]!, R.mid[i - 1]!);
      // Lift backwards about x, then swing sideways about z.
      const ax = al * gi, az = be * gi;
      const ty = T.y * Math.cos(ax) - T.z * Math.sin(ax);
      const tz = T.y * Math.sin(ax) + T.z * Math.cos(ax);
      T.set(T.x * Math.cos(az) - ty * Math.sin(az), T.x * Math.sin(az) + ty * Math.cos(az), tz);
      D[i]!.copy(D[i - 1]!).add(T);
      const di = D[i]!;
      di.z = Math.min(di.z, body(di.x, di.y));
    }
    const spanScale = 1 - 0.3 * st.dive;
    M.copy(st.handL).add(st.handR).multiplyScalar(0.5);
    Dv.copy(st.handL).sub(st.handR);
    if (Dv.lengthSq() < 1e-4) Dv.set(1, 0, 0);
    Dv.normalize();
    F.set(0, 1, 0).addScaledVector(Dv, -Dv.y).normalize();
    U.crossVectors(F, Dv).normalize();
    M.addScaledVector(U, 0.07).addScaledVector(F, 0.24);
    const pop = Math.sin(Math.PI * Math.min(1, o));
    back.set(0, 0, -1).transformDirection(st.chestFrame);
    for (let i = 0; i <= NS; i++) {
      const s = sAt(i);
      const w = width(s);
      const sig = (s - 0.5) * 2;
      const ui = R.u[i]!;
      const gi = smooth(0.15, 0.7, ui / FOLD_LEN);
      const mi = D[i]!;
      const ca = Math.cos(be * gi), sa = Math.sin(be * gi);
      const wrap = (1 - gi * Math.min(1, 0.35 + al)) * 0.9;
      const ripple = rip * gi * gi * Math.sin(ui * 17 - st.time * ripW);
      for (let j = 0; j <= NT; j++) {
        const t = (j / NT) * 2 - 1;
        const at = Math.abs(t);
        const k = (i * (NT + 1) + j) * 3;
        {
          const d = t * R.half[i]!;
          const x = mi.x + ca * d, y = mi.y + sa * d;
          // Midrib proud, halves angled towards him, gathered into soft pleats at the clasp.
          let z = mi.z + (body(x, y) - body(mi.x, mi.y)) * wrap + 0.12 * Math.abs(d);
          z += 0.012 * Math.sin(t * Math.PI * 2.5) * (1 - smooth(0, 0.16, s)) * at;
          z -= ripple * (0.6 + 0.4 * at) + rip * 0.6 * gi * at * at * Math.sin(st.time * ripW * 1.3 + ui * 11 + t * 3);
          z = Math.min(z, body(x, y));
          sk.set(x, y, z);
          skin(sk, i, st, fold);
        }
        if (o > 1e-4) {
          // Open: a cambered canopy through both paws, in chest space.
          const along = sig * SPAN * 0.5 * spanScale;
          m.copy(M).addScaledVector(Dv, along).addScaledVector(U, -0.32 * sig * sig).addScaledVector(F, -(0.12 + 0.45 * st.dive) * sig * sig);
          const flutter = st.flutter * (0.02 + 0.05 * at) * Math.sin(st.time * 23 + s * 14 + t * 2.5);
          const edge = 0.03 * at * at * Math.sin(s * 47);
          open.copy(m).addScaledVector(F, t * w * (1 - 0.15 * st.dive)).addScaledVector(U, -0.15 * t * t + edge + flutter);
          open.applyMatrix4(st.chestFrame);
          a.copy(fold).lerp(open, o).addScaledVector(back, pop * 0.3 * (0.35 + 0.65 * at));
        } else a.copy(fold);
        pos[k] = a.x;
        pos[k + 1] = a.y;
        pos[k + 2] = a.z;
      }
    }
    // Normals from neighbours.
    for (let i = 0; i <= NS; i++) {
      for (let j = 0; j <= NT; j++) {
        const i1 = Math.min(NS, i + 1), ia = Math.max(0, i - 1), j0 = Math.max(0, j - 1), j1 = Math.min(NT, j + 1);
        const p0 = (ia * (NT + 1) + j) * 3, p1 = (i1 * (NT + 1) + j) * 3;
        const q0 = (i * (NT + 1) + j0) * 3, q1 = (i * (NT + 1) + j1) * 3;
        a.set(pos[p1]! - pos[p0]!, pos[p1 + 1]! - pos[p0 + 1]!, pos[p1 + 2]! - pos[p0 + 2]!);
        b.set(pos[q1]! - pos[q0]!, pos[q1 + 1]! - pos[q0 + 1]!, pos[q1 + 2]! - pos[q0 + 2]!);
        n.crossVectors(a, b);
        if (n.lengthSq() < 1e-12) n.set(0, 0, -1);
        n.normalize();
        const k = (i * (NT + 1) + j) * 3;
        nrm[k] = n.x;
        nrm[k + 1] = n.y;
        nrm[k + 2] = n.z;
      }
    }
    posAttr.needsUpdate = true;
    nrmAttr.needsUpdate = true;
  };

  return { mesh, update, triangles: idx.length / 3 };
}
