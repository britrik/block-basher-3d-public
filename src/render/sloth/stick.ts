import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from 'three';
import { injectRim, noise3, smooth } from './model';

export const STICK_LENGTH = 2.1;

const WOOD = new Color('#8A5A3B');
const WOOD_DARK = new Color('#5C3A25');
const WOOD_LIGHT = new Color('#B07D55');
const CORAL = new Color('#FF7A4D');
const LEAF = new Color('#54B65A');
const LEAF_LIGHT = new Color('#9ED77E');

/** Centreline of the stick: base at z = 0, knot at z = STICK_LENGTH, gently bent. */
function centre(t: number, out: Vector3): Vector3 {
  const z = t * STICK_LENGTH;
  return out.set(
    0.045 * Math.sin(Math.PI * t) + 0.012 * Math.sin(t * 11),
    0.03 * Math.sin(Math.PI * t * 1.3) + 0.01 * Math.sin(t * 17 + 1),
    z,
  );
}

const KNOT_START = 0.915;
const BANDS = [0.83, 0.9];

function radius(t: number, a: number): number {
  let r = 0.021 + 0.017 * smooth(0, 0.8, t);
  // Gnarls: knobbly bumps and a slow twist.
  r *= 1 + 0.16 * (noise3(t * 14, Math.cos(a) * 0.8 + t * 3, Math.sin(a) * 0.8) - 0.5);
  for (const k of [0.22, 0.41, 0.57, 0.7]) r += 0.007 * Math.exp(-((t - k) ** 2) / 0.0003) * (0.6 + 0.4 * Math.cos(a - k * 20));
  // Rounded knot at the fat end.
  const kt = (t - KNOT_START) / (1 - KNOT_START);
  if (kt > 0) {
    const bulb = Math.sqrt(Math.max(0, 1 - (kt * 2 - 1) ** 2));
    const lump = 1 + 0.18 * (noise3(Math.cos(a) * 2.2 + 4, Math.sin(a) * 2.2, kt * 3) - 0.5);
    r = Math.max(r * (1 - smooth(0.5, 1, kt)), 0.072 * bulb * lump);
  }
  for (const b of BANDS) r += 0.006 * (1 - smooth(0.006, 0.011, Math.abs(t - b)));
  // Leaf wrap between the bands.
  if (t > BANDS[0]! && t < BANDS[1]!) r += 0.0035;
  if (t < 0.012) r *= Math.sqrt(Math.max(0.05, 1 - ((0.012 - t) / 0.012) ** 2));
  return r;
}

function colour(t: number, a: number, out: Color): Color {
  const grain = noise3(t * 60, Math.cos(a * 3) * 0.6, Math.sin(a) * 0.6);
  out.copy(WOOD).lerp(WOOD_DARK, smooth(0.45, 0.8, grain) * 0.6);
  if (t > KNOT_START) out.lerp(WOOD_LIGHT, 0.35 + 0.25 * grain);
  if (t > BANDS[0]! + 0.008 && t < BANDS[1]! - 0.008) {
    const vein = Math.abs(Math.sin((t * 90 + a * 1.6)));
    out.copy(LEAF).lerp(LEAF_LIGHT, smooth(0.93, 1, vein) * 0.7);
  }
  for (const b of BANDS) if (Math.abs(t - b) < 0.009) out.copy(CORAL);
  return out;
}

export interface Stick {
  /** Hand socket: rotate this; the stick hangs off it. */
  socket: Group;
  mesh: Mesh;
  material: MeshStandardMaterial;
  /** Local points on the mesh. */
  base: Vector3;
  tip: Vector3;
  triangles: number;
}

export function createStick(): Stick {
  const nu = 12, nv = 84;
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], idx: number[] = [];
  const c = new Vector3(), c2 = new Vector3(), T = new Vector3(), N = new Vector3(), B = new Vector3(), p = new Vector3();
  const ref = new Vector3(0, 1, 0);
  const tmpC = new Color();
  const tAt = (j: number) => {
    // Denser sampling near the knot and bands.
    const u = j / nv;
    return u < 0.7 ? u * 0.78 / 0.7 : 0.78 + (u - 0.7) / 0.3 * 0.22;
  };
  const point = (t: number, a: number, out: Vector3) => {
    centre(t, c);
    centre(Math.min(1, t + 0.001), c2);
    T.copy(c2).sub(centre(Math.max(0, t - 0.001), p)).normalize();
    N.crossVectors(T, ref).normalize();
    B.crossVectors(N, T);
    const r = radius(t, a);
    return out.copy(c).addScaledVector(N, Math.cos(a) * r).addScaledVector(B, Math.sin(a) * r);
  };
  const q = new Vector3(), qa = new Vector3(), qb = new Vector3(), n = new Vector3();
  for (let j = 0; j <= nv; j++) {
    const t = tAt(j);
    for (let i = 0; i <= nu; i++) {
      const a = (i / nu) * Math.PI * 2;
      point(t, a, q);
      const tn = Math.min(0.999, Math.max(0.001, t));
      point(tn, a, p);
      point(tn, a + 0.01, qa);
      point(Math.min(1, tn + 0.002), a, qb);
      n.crossVectors(qa.sub(p), qb.sub(p)).normalize();
      if (j === 0) n.set(0, 0, -1);
      if (j === nv) n.set(0, 0, 1);
      pos.push(q.x, q.y, q.z);
      nrm.push(n.x, n.y, n.z);
      colour(t, a, tmpC);
      col.push(tmpC.r, tmpC.g, tmpC.b);
    }
  }
  const row = nu + 1;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * row + i;
      idx.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
    }
  }
  // The leaf's free end flaring out from the wrap.
  {
    const base = pos.length / 3;
    const t0 = BANDS[0]! + 0.02;
    centre(t0, c);
    const steps = 8;
    for (let k = 0; k <= steps; k++) {
      const s = k / steps;
      const w = 0.035 * Math.sin(Math.PI * Math.min(1, s * 1.1)) + 0.004;
      const along = new Vector3(0.05 + 0.13 * s, -0.02 * s, -0.11 * s - 0.02 * s * s);
      const mid = c.clone().add(along);
      mid.y += 0.03 * Math.sin(s * 3);
      for (const side of [-1, 1]) {
        p.copy(mid).add(new Vector3(0, side * w, side * w * 0.3 + 0.015 * s * s));
        pos.push(p.x, p.y, p.z);
        nrm.push(-0.3, 0, 0.95);
        tmpC.copy(LEAF).lerp(LEAF_LIGHT, side > 0 ? 0 : 0.25);
        col.push(tmpC.r, tmpC.g, tmpC.b);
      }
    }
    for (let k = 0; k < steps; k++) {
      const a = base + k * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0, emissive: new Color('#FF8A3D'), emissiveIntensity: 0 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vT;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvT = position.z / ${STICK_LENGTH.toFixed(2)};`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vT;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= smoothstep( 0.78, 1.0, vT );');
    injectRim(shader, 0.2);
  };
  material.customProgramCacheKey = () => 'slothStick';
  const mesh = new Mesh(g, material);
  mesh.name = 'slothStick';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const socket = new Group();
  socket.add(mesh);
  // The knot's centre is where it connects.
  const tip = centre(0.96, new Vector3());
  return { socket, mesh, material, base: new Vector3(0, 0, 0), tip, triangles: idx.length / 3 };
}
