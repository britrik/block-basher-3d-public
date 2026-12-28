import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  MeshLambertMaterial,
  MeshStandardMaterial,
  Quaternion,
  ShaderMaterial,
  TubeGeometry,
  Vector2,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, makeRng, valueNoise2 } from '../../core/math';
import type { TargetKind, TargetState, World } from '../../sim/types';
import type { FrameContext, Tier, View } from '../view';
import { easeOutBack, icosphere, GLSL_FOG, GLSL_NOISE, GLSL_SKY, glsl, PALETTE, patchMaterial, SUN_DIRECTION, worldUniforms } from './palette';

/**
 * Whackable things, instanced per kind. Idle motion (bob, sway, flapping, glints) lives in the
 * shaders; instance matrices are only rewritten while a target is reacting, dying or regrowing.
 * Per-instance attributes: aPhase (static, 0..1) and aState (x: kind-specific state, y: hit flash).
 */

const KINDS: readonly TargetKind[] = ['puffball', 'floater', 'crystal', 'tree', 'boulder', 'gong'];

function constant(geometry: BufferGeometry, name: string, value: number): BufferGeometry {
  geometry.setAttribute(name, new BufferAttribute(new Float32Array(geometry.getAttribute('position').count).fill(value), 1));
  return geometry;
}

function clean(geometry: BufferGeometry): BufferGeometry {
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv' && name !== 'part') geometry.deleteAttribute(name);
  }
  if (!geometry.getAttribute('uv')) geometry.setAttribute('uv', new BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 2), 2));
  // Everything non-indexed, so parts merge cleanly.
  return geometry.index ? geometry.toNonIndexed() : geometry;
}

// ---------------------------------------------------------------------------------------------
// Geometry

function puffGeometry(detail: number, lift: number): BufferGeometry {
  const g = icosphere(0.62, detail);
  g.scale(1, 0.92, 1);
  g.translate(0, lift, 0);
  return clean(g);
}

function wingGeometry(): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (const side of [-1, 1]) {
    const base = positions.length / 3;
    for (let k = 0; k <= 3; k += 1) {
      const t = k / 3;
      const w = Math.sin(t * Math.PI) * 0.22 + 0.02;
      const x = side * (0.5 + t * 0.62);
      const y = 0.08 + t * 0.18 - t * t * 0.1;
      positions.push(x, y, -w + 0.05, x, y + 0.02, w + 0.05);
      uvs.push(t, 0, t, 1);
    }
    for (let k = 0; k < 3; k += 1) {
      const p = base + k * 2;
      if (side > 0) index.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
      else index.push(p, p + 1, p + 2, p + 1, p + 3, p + 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function crystalGeometry(prismCount: number): BufferGeometry {
  // A cluster of bevelled hexagonal prisms, faceted.
  const rng = makeRng(71);
  const parts: BufferGeometry[] = [];
  const prisms = [
    { x: 0, z: 0, h: 1.75, r: 0.3, tx: 0.05, tz: 0.02 },
    { x: 0.34, z: 0.1, h: 1.1, r: 0.22, tx: 0.42, tz: 0.12 },
    { x: -0.3, z: 0.18, h: 1.25, r: 0.24, tx: -0.36, tz: 0.2 },
    { x: 0.06, z: -0.34, h: 0.95, r: 0.2, tx: 0.08, tz: -0.45 },
    { x: -0.12, z: 0.36, h: 0.7, r: 0.16, tx: -0.1, tz: 0.5 },
  ];
  for (const p of prisms.slice(0, prismCount)) {
    const profile = [
      new Vector2(0.001, -0.25), new Vector2(p.r * 0.92, -0.25), new Vector2(p.r, -0.15),
      new Vector2(p.r, p.h * 0.72), new Vector2(p.r * 0.86, p.h * 0.78), new Vector2(0.001, p.h),
    ];
    const lathe = new LatheGeometry(profile, 6, rng() * 1.0);
    lathe.rotateX(p.tz * 0.9);
    lathe.rotateZ(-p.tx * 0.9);
    lathe.translate(p.x, 0, p.z);
    parts.push(clean(lathe.toNonIndexed()));
  }
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  return g;
}

/** Where the blossom crown sits on a whackable tree, in its own space. */
const CROWN = { x: 0.32, y: 4.35, z: 0.1, rx: 1.75, ry: 1.3 } as const;

function treeGeometry(detail: number): BufferGeometry {
  // Slim curved trunk (part 0) under a clustered coral blossom crown (part 1), origin at the base.
  // The trunk starts 0.9 m underground with a flare, so it roots into slopes as well as flat ground.
  const points: Vector3[] = [];
  for (let i = 0; i <= 7; i += 1) {
    const t = i / 7;
    points.push(new Vector3(Math.sin(Math.max(0, t - 0.2) * 2.6) * 0.38, -0.9 + t * 4.6, Math.sin(Math.max(0, t - 0.2) * 1.6) * 0.12));
  }
  const curve = new CatmullRomCurve3(points);
  const rings = detail > 2 ? 9 : 7;
  const radial = detail > 2 ? 7 : 6;
  const trunk = new TubeGeometry(curve, rings, 0.2, radial, false);
  const position = trunk.getAttribute('position') as BufferAttribute;
  const centre = new Vector3();
  for (let i = 0; i < position.count; i += 1) {
    const ring = Math.floor(i / (radial + 1));
    curve.getPointAt(clamp(ring / rings, 0, 1), centre);
    const y = centre.y;
    const taper = 1.25 - clamp(y / 3.7, 0, 1) * 0.5;
    // Root flare: wide at the ground, with three soft buttress lobes.
    const k = i % (radial + 1);
    const lobe = 1 + 0.35 * Math.max(0, Math.cos(k / radial * Math.PI * 2 * 3));
    const flare = 1 + 1.5 * Math.exp(-Math.max(0, y + 0.15) * 2.4) * lobe;
    const shrink = taper * flare;
    position.setX(i, centre.x + (position.getX(i) - centre.x) * shrink);
    position.setZ(i, centre.z + (position.getZ(i) - centre.z) * shrink);
  }
  trunk.computeVertexNormals();
  const trunkPart = constant(clean(trunk), 'part', 0);
  const crown = icosphere(1, detail);
  const cp = crown.getAttribute('position') as BufferAttribute;
  // A cluster of rounded lumps, heavier on top, so the crown reads as heaped blossom.
  const lumps = [
    new Vector3(0, 1, 0), new Vector3(0.8, 0.45, 0.2), new Vector3(-0.7, 0.5, 0.45), new Vector3(0.1, 0.4, -0.9),
    new Vector3(-0.35, 0.3, -0.75), new Vector3(0.45, 0.2, 0.85), new Vector3(-0.9, 0.1, -0.2), new Vector3(0.9, -0.1, -0.4),
  ].map(v => v.normalize());
  const dir = new Vector3();
  for (let i = 0; i < cp.count; i += 1) {
    dir.set(cp.getX(i), cp.getY(i), cp.getZ(i)).normalize();
    let lump = 0;
    for (const l of lumps) lump = Math.max(lump, Math.pow(Math.max(0, dir.dot(l)), 6));
    const r = 0.8 + 0.3 * lump + 0.05 * valueNoise2(dir.x * 5 + dir.z, dir.y * 5, 42);
    const under = dir.y < 0 ? 1 - 0.25 * -dir.y : 1;
    cp.setXYZ(i, dir.x * r * CROWN.rx + CROWN.x, dir.y * r * under * CROWN.ry + CROWN.y, dir.z * r * CROWN.rx + CROWN.z);
  }
  crown.computeVertexNormals();
  // Bend the normals outward from the crown centre so it shades as one soft mass.
  const cn = crown.getAttribute('normal') as BufferAttribute;
  for (let i = 0; i < cn.count; i += 1) {
    const ox = cp.getX(i) - CROWN.x;
    const oy = (cp.getY(i) - CROWN.y) * 1.2;
    const oz = cp.getZ(i) - CROWN.z;
    const l = Math.hypot(ox, oy, oz) || 1;
    const nx = cn.getX(i) * 0.5 + ox / l * 0.5;
    const ny = cn.getY(i) * 0.5 + oy / l * 0.5;
    const nz = cn.getZ(i) * 0.5 + oz / l * 0.5;
    const m = Math.hypot(nx, ny, nz) || 1;
    cn.setXYZ(i, nx / m, ny / m, nz / m);
  }
  const crownPart = constant(clean(crown), 'part', 1);
  return mergeGeometries([trunkPart, crownPart])!;
}

function boulderGeometry(detail: number): BufferGeometry {
  const g = icosphere(1, detail);
  const p = g.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < p.count; i += 1) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const n = 1 + 0.13 * valueNoise2(x * 1.7 + y, z * 1.7 - y, 51) + 0.05 * valueNoise2(x * 4 + z, y * 4, 52);
    p.setXYZ(i, x * 1.15 * n, Math.max(y * 0.82 * n, -0.55) + 0.62, z * 1.0 * n);
  }
  g.computeVertexNormals();
  return clean(g);
}

const GONG = { hingeY: 3.55, discY: 2.2, discR: 1.12, swing: 4 } as const;

function archGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const post = new CylinderGeometry(0.13, 0.19, 4.1, 8, 4);
    post.translate(side * 1.62, 2.05, 0);
    const pp = post.getAttribute('position') as BufferAttribute;
    for (let i = 0; i < pp.count; i += 1) pp.setX(i, pp.getX(i) + Math.sin(pp.getY(i) * 1.3 + side) * 0.05);
    parts.push(constant(clean(post), 'part', 0));
    const foot = icosphere(0.32, 1);
    foot.scale(1, 0.55, 1);
    foot.translate(side * 1.62, 0.1, 0);
    parts.push(constant(clean(foot), 'part', 0));
  }
  const beamPoints: Vector3[] = [];
  for (let i = 0; i <= 8; i += 1) {
    const t = i / 8;
    beamPoints.push(new Vector3(-2.05 + 4.1 * t, 3.92 + Math.sin(t * Math.PI) * 0.32 - (t < 0.1 || t > 0.9 ? 0.06 : 0), 0));
  }
  const beam = new TubeGeometry(new CatmullRomCurve3(beamPoints), 12, 0.15, 7, false);
  parts.push(constant(clean(beam), 'part', 0));
  // Vines twisting up each post and along the beam, with leaves cut in the shader.
  const vinePoints: Vector3[] = [];
  for (let i = 0; i <= 40; i += 1) {
    const t = i / 40;
    if (t < 0.4) {
      const u = t / 0.4;
      const a = u * Math.PI * 5;
      vinePoints.push(new Vector3(-1.62 + Math.cos(a) * 0.2, u * 3.9, Math.sin(a) * 0.2));
    } else {
      const u = (t - 0.4) / 0.6;
      const a = u * Math.PI * 6;
      vinePoints.push(new Vector3(-1.62 + u * 3.0, 3.95 + Math.sin(u * Math.PI) * 0.3 + Math.cos(a) * 0.17, Math.sin(a) * 0.17));
    }
  }
  const vine = new TubeGeometry(new CatmullRomCurve3(vinePoints), 60, 0.07, 3, false);
  parts.push(constant(clean(vine), 'part', 1));
  const leafCount = 18;
  const leafPositions: number[] = [];
  const leafIndex: number[] = [];
  const curve = new CatmullRomCurve3(vinePoints);
  const point = new Vector3();
  for (let i = 0; i < leafCount; i += 1) {
    curve.getPointAt((i + 0.5) / leafCount, point);
    const a = i * 2.4;
    const dx = Math.cos(a) * 0.32;
    const dz = Math.sin(a) * 0.32;
    const b = leafPositions.length / 3;
    leafPositions.push(point.x, point.y, point.z, point.x + dx - dz * 0.3, point.y + 0.12, point.z + dz + dx * 0.3, point.x + dx * 1.6, point.y - 0.05, point.z + dz * 1.6, point.x + dx + dz * 0.3, point.y - 0.12, point.z + dz - dx * 0.3);
    leafIndex.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const leaves = new BufferGeometry();
  leaves.setAttribute('position', new BufferAttribute(new Float32Array(leafPositions), 3));
  leaves.setIndex(leafIndex);
  leaves.computeVertexNormals();
  parts.push(constant(clean(leaves), 'part', 1));
  return mergeGeometries(parts)!;
}

function discGeometry(): BufferGeometry {
  const r = GONG.discR;
  const profile = [
    new Vector2(0.001, 0.13), new Vector2(0.22, 0.12), new Vector2(0.3, 0.06), new Vector2(r * 0.88, 0.05),
    new Vector2(r, 0.09), new Vector2(r * 1.04, 0.0), new Vector2(r, -0.09), new Vector2(r * 0.88, -0.05), new Vector2(0.001, -0.06),
  ];
  const lathe = new LatheGeometry(profile, 36);
  lathe.rotateX(Math.PI / 2);
  lathe.translate(0, GONG.discY, 0);
  const disc = constant(clean(lathe), 'part', 0);
  const parts = [disc];
  for (const side of [-1, 1]) {
    const rope = new CylinderGeometry(0.025, 0.025, GONG.hingeY - GONG.discY - r + 0.45, 4, 1, true);
    rope.translate(side * 0.38, (GONG.hingeY + GONG.discY + r * 0.9) / 2, 0);
    rope.rotateZ(0);
    parts.push(constant(clean(rope), 'part', 1));
  }
  return mergeGeometries(parts)!;
}

function quadGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

// ---------------------------------------------------------------------------------------------
// Materials

const STATE_PARS = 'attribute float aPhase; attribute vec2 aState; varying float vPhase; varying vec2 vState;';
const STATE_PASS = 'vPhase = aPhase; vState = aState;';
const FLASH = `outgoingLight += diffuseColor.rgb * vState.y * 0.7 + ${glsl('#FFE6C8')} * vState.y * 0.15;`;

/** Soft fuzzy ball with a tiny sleepy face that turns towards the camera. */
function puffMaterial(key: string, bob: number, centreY: number): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key,
    vertexPars: `${STATE_PARS} varying vec3 vPuffLocal; varying vec3 vFaceDir;`,
    vertex: `transformed.y += sin(uTime * 1.9 + aPhase * 6.2831) * ${bob.toFixed(3)};`,
    vertexEnd: /* glsl */`
      ${STATE_PASS}
      vPuffLocal = position - vec3(0.0, ${centreY.toFixed(3)}, 0.0);
      vec3 puffCentre = (modelMatrix * instanceMatrix * vec4(0.0, ${centreY.toFixed(3)}, 0.0, 1.0)).xyz;
      vec3 toCam = cameraPosition - puffCentre;
      toCam.y = 0.0;
      mat3 puffRot = mat3(instanceMatrix);
      vec3 local = transpose(puffRot) * safeNormalise(toCam, vec3(0.0, 0.0, 1.0));
      local.y = 0.0;
      vFaceDir = safeNormalise(local, vec3(0.0, 0.0, 1.0));
    `,
    fragmentPars: 'varying float vPhase; varying vec2 vState; varying vec3 vPuffLocal; varying vec3 vFaceDir;',
    colour: /* glsl */`
      vec3 p = safeNormalise(vPuffLocal, vec3(0.0, 0.0, 1.0));
      vec3 viewN = safeNormalise(vNormal, vec3(0.0, 1.0, 0.0));
      float facing = abs(dot(viewN, safeNormalise(vViewPosition, vec3(0.0, 0.0, 1.0))));
      float fuzz = vnoise3(vPuffLocal * 26.0 + vPhase * 10.0);
      if (facing < 0.16 * fuzz) discard;
      vec3 base = diffuseColor.rgb;
      vec3 c = base * (0.92 + 0.16 * fuzz);
      c = mix(c, base * vec3(1.08, 1.12, 1.2) + 0.06, pow(max(1.0 - facing, 0.0), 2.0) * 0.6);
      // Face: closed sleepy eyes, rosy cheeks, a tiny smile.
      vec3 F = vFaceDir;
      vec3 R = safeNormalise(cross(vec3(0.0, 1.0, 0.0), F), vec3(1.0, 0.0, 0.0));
      float front = dot(p, F);
      vec2 f = vec2(dot(p, R), p.y - 0.06);
      float ink = 0.0;
      if (front > 0.2) {
        for (int s = 0; s < 2; s += 1) {
          float sx = s == 0 ? -0.27 : 0.27;
          vec2 q = f - vec2(sx, 0.08);
          float arc = abs(length(q - vec2(0.0, 0.07)) - 0.085);
          ink = max(ink, (1.0 - smoothstep(0.012, 0.026, arc)) * step(q.y, 0.05));
          float cheek = 1.0 - smoothstep(0.06, 0.12, length((f - vec2(sx * 1.45, -0.06)) * vec2(1.0, 1.4)));
          c = mix(c, ${glsl('#FF8FA6')}, cheek * 0.55);
        }
        vec2 m = f - vec2(0.0, -0.06);
        float smile = abs(length(m - vec2(0.0, 0.05)) - 0.06);
        ink = max(ink, (1.0 - smoothstep(0.01, 0.022, smile)) * step(m.y, 0.02) * step(abs(m.x), 0.05));
      }
      c = mix(c, ${glsl('#4A2638')}, ink);
      diffuseColor.rgb = c;
    `,
    light: /* glsl */`
      // Light scattering through the fuzz: shadows stay warm and soft.
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#FFB08A')} * 0.18;
      float puffRim = pow(max(1.0 - clamp(dot(normal, safeNormalise(vViewPosition, vec3(0.0, 0.0, 1.0))), 0.0, 1.0), 0.0), 2.0);
      reflectedLight.directDiffuse += diffuseColor.rgb * puffRim * 0.35;
    `,
    end: FLASH,
  });
}

function wingMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide }), {
    key: 'world-floater-wings',
    vertexPars: `${STATE_PARS} varying vec2 vWingUv;`,
    vertex: /* glsl */`
      float side = sign(position.x);
      float flap = sin(uTime * 9.0 + aPhase * 6.2831) * 0.55 + 0.15;
      vec3 pivot = vec3(side * 0.48, 0.08, 0.0);
      vec3 d = transformed - pivot;
      float a = side * flap;
      d = vec3(d.x * cos(a) - d.y * sin(a), d.x * sin(a) + d.y * cos(a), d.z);
      transformed = pivot + d;
      transformed.y += sin(uTime * 1.9 + aPhase * 6.2831) * 0.25;
    `,
    vertexEnd: `${STATE_PASS} vWingUv = uv;`,
    fragmentPars: 'varying float vPhase; varying vec2 vState; varying vec2 vWingUv;',
    colour: /* glsl */`
      float across = abs(vWingUv.y - 0.5) * 2.0;
      if (across > sin(vWingUv.x * 3.14159) * 1.05 + 0.05) discard;
      float rib = 1.0 - smoothstep(0.0, 0.12, across);
      diffuseColor.rgb = mix(${glsl('#4CC070')}, ${glsl('#B8F0A0')}, rib * 0.6 + vWingUv.x * 0.2);
    `,
  });
}

function crystalMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', flatShading: true }), {
    key: 'world-crystal',
    vertexPars: `${STATE_PARS} varying vec3 vCrystalLocal;`,
    vertex: 'transformed.y += sin(uTime * 1.3 + aPhase * 6.2831) * 0.03;',
    vertexEnd: `${STATE_PASS} vCrystalLocal = position;`,
    fragmentPars: 'varying float vPhase; varying vec2 vState; varying vec3 vCrystalLocal;',
    normal: /* glsl */`
      vec3 V = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      vec3 N = safeNormalise((vec4(normal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      // Fake refraction: bands of colour seen "through" the crystal along the bent ray.
      vec3 Rr = refract(V, N, 0.68);
      float bands = 0.5 + 0.5 * sin(dot(Rr, vec3(6.0, 9.0, 4.0)) + vCrystalLocal.y * 3.0 + vPhase * 12.0);
      vec3 inner = mix(${glsl('#B0186A')}, ${glsl('#FF5FA8')}, bands);
      inner = mix(inner, ${glsl('#FFC2E4')}, pow(bands, 6.0) * 0.6);
      float tipGlow = smoothstep(0.6, 1.7, vCrystalLocal.y);
      diffuseColor.rgb = mix(inner, ${glsl('#FF8CC6')}, tipGlow * 0.3);
    `,
    end: /* glsl */`
      vec3 V2 = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      vec3 N2 = safeNormalise((vec4(normal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      float fres = pow(max(1.0 - abs(dot(N2, V2)), 0.0), 3.0);
      outgoingLight += ${glsl('#57E6FF')} * fres * 0.9;
      float glint = pow(max(dot(reflect(V2, N2), SUN_DIR), 0.0), 60.0);
      vec3 cellG = floor(vCrystalLocal * 7.0);
      float twinkle = step(0.93, hash11(dot(cellG, vec3(1.0, 31.0, 97.0)) + floor(uTime * 2.5 + vPhase * 9.0)));
      outgoingLight += ${glsl('#C8FBFF')} * (glint * 2.2 + twinkle * 0.55 * (0.3 + fres));
      outgoingLight += diffuseColor.rgb * 0.22;
      ${FLASH}
    `,
  });
}

function treeMaterial(): MeshLambertMaterial {
  const crown = `vec3(${CROWN.x.toFixed(2)}, ${CROWN.y.toFixed(2)}, ${CROWN.z.toFixed(2)})`;
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide }), {
    key: 'world-whack-tree',
    vertexPars: `${STATE_PARS} attribute float part; varying float vPart; varying vec3 vTreeLocal; varying vec3 vTreeNormalW;`,
    vertex: /* glsl */`
      // Crown thins after the first hit; the whole tree sways a little from the base.
      vec3 crownC = ${crown};
      if (part > 0.5) transformed = crownC + (transformed - crownC) * vec3(1.0 - 0.24 * aState.x, 1.0 - 0.18 * aState.x, 1.0 - 0.24 * aState.x);
      float h = max(transformed.y, 0.0) / 5.0;
      transformed.x += sin(uTime * 1.4 + aPhase * 6.2831) * 0.12 * h * h;
      transformed.z += cos(uTime * 1.1 + aPhase * 6.2831) * 0.08 * h * h;
    `,
    vertexEnd: `${STATE_PASS} vPart = part; vTreeLocal = position; vTreeNormalW = safeNormalise(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal, vec3(0.0, 1.0, 0.0));`,
    fragmentPars: /* glsl */`
      varying float vPhase; varying vec2 vState; varying float vPart; varying vec3 vTreeLocal; varying vec3 vTreeNormalW;
      float tBlossom;
      /** Small blossoms as cells: x distance to the nearest centre, y the gap to the next, z its id. */
      vec3 blossoms(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        float f1 = 9.0;
        float f2 = 9.0;
        float id = 0.0;
        for (int z = -1; z <= 1; z += 1)
        for (int y = -1; y <= 1; y += 1)
        for (int x = -1; x <= 1; x += 1) {
          vec3 o = vec3(float(x), float(y), float(z));
          float h = hash11(dot(i + o, vec3(1.0, 57.0, 113.0)));
          vec3 c = o + vec3(h, fract(h * 17.3), fract(h * 41.9)) * 0.8 + 0.1;
          float d = length(c - f);
          if (d < f1) { f2 = f1; f1 = d; id = h; } else if (d < f2) { f2 = d; }
        }
        return vec3(f1, f2 - f1, id);
      }
    `,
    colour: /* glsl */`
      if (vPart > 0.5) {
        vec3 q = (vTreeLocal - ${crown}) * 5.6 + vPhase * 9.0;
        vec3 b = blossoms(q);
        // Round blossoms with softly scalloped rims, scattered over a smooth crown. Using the
        // distance to each centre, not the cell borders, keeps them from reading as tiles.
        vec3 nl = safeNormalise(vTreeLocal - ${crown}, vec3(0.0, 1.0, 0.0));
        float ang = atan(nl.z, nl.x) * 3.0 + nl.y * 7.0;
        float petals = 0.06 * cos(ang * 5.0 + b.z * 30.0 + b.x * 18.0);
        tBlossom = 1.0 - smoothstep(0.3, 0.52, b.x + petals);
        // Each blossom is a little dome: bright in the middle, rolling off to its rim.
        float dome = 1.0 - smoothstep(0.1, 0.7, b.x);
        if (vState.x > 0.5 && b.z > 0.62) discard;
        // Petal-edge alpha: at the silhouette only blossom bodies remain, so the outline is scalloped.
        float facing = abs(dot(safeNormalise(vNormal, vec3(0.0, 1.0, 0.0)), safeNormalise(vViewPosition, vec3(0.0, 0.0, 1.0))));
        if (facing < 0.32 * (1.0 - tBlossom) + 0.04) discard;
        float below = smoothstep(0.15, -0.85, nl.y);
        float sunny = clamp(dot(safeNormalise(vTreeNormalW, vec3(0.0, 1.0, 0.0)), SUN_DIR) * 0.5 + 0.5, 0.0, 1.0);
        vec3 coral = diffuseColor.rgb;
        vec3 bloom = mix(coral, ${glsl('#FF8DB0')}, smoothstep(0.45, 0.75, b.z) * 0.75);
        bloom = mix(bloom, ${glsl('#FFB59A')}, smoothstep(0.75, 0.95, b.z) * 0.6);
        bloom = mix(bloom, ${glsl('#FFA48E')}, sunny * sunny * 0.35);
        bloom *= 0.86 + 0.2 * dome;
        // A tiny pale heart in each blossom.
        bloom = mix(bloom, ${glsl('#FFE4D2')}, (1.0 - smoothstep(0.0, 0.07, b.x)) * 0.35);
        vec3 crease = mix(coral * vec3(0.97, 0.86, 0.88), ${glsl('#CC5C8E')}, below);
        vec3 c = mix(crease, bloom, 0.25 + 0.75 * tBlossom);
        c = mix(c, c * vec3(0.82, 0.6, 0.92), below * 0.6);
        diffuseColor.rgb = c;
        wAO = (0.86 + 0.14 * tBlossom) * (1.0 - 0.25 * below);
      } else {
        float streak = vnoise(vec2(atan(vTreeLocal.z, vTreeLocal.x) * 3.0, vTreeLocal.y * 2.0));
        diffuseColor.rgb = mix(${glsl('#A87452')}, ${glsl('#80553F')}, streak * 0.6);
        diffuseColor.rgb = mix(diffuseColor.rgb, ${glsl('#5E9A5A')}, smoothstep(0.35, -0.2, vTreeLocal.y) * 0.4);
        wAO = 0.7 + 0.3 * smoothstep(3.6, 0.5, vTreeLocal.y);
      }
    `,
    light: /* glsl */`
      float treeRim = pow(max(1.0 - clamp(abs(dot(normal, safeNormalise(vViewPosition, vec3(0.0, 0.0, 1.0)))), 0.0, 1.0), 0.0), 2.0);
      reflectedLight.directDiffuse += diffuseColor.rgb * treeRim * 0.3;
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#FF9F8A')} * 0.14 * vPart;
    `,
    end: FLASH,
  });
}

function boulderMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key: 'world-boulder',
    vertexPars: `${STATE_PARS} varying vec3 vRockLocal;`,
    vertexEnd: `${STATE_PASS} vRockLocal = position;`,
    fragmentPars: 'varying float vPhase; varying vec2 vState; varying vec3 vRockLocal; float bCrack;',
    colour: /* glsl */`
      vec3 q = vRockLocal * 1.7 + vPhase * 13.0;
      float n = vnoise3(q);
      float n2 = vnoise3(q * 2.3 + 5.0);
      // Cracks: thin level-set lines of the noise, opening wider with each hit.
      float width = 0.018 + 0.06 * vState.x;
      float line = abs(n - 0.5) + (n2 - 0.5) * 0.05;
      bCrack = 1.0 - smoothstep(width * 0.5, width, line);
      float stone = vnoise3(vRockLocal * 5.0);
      vec3 c = mix(${glsl('#D98A3A')}, ${glsl('#EDB25A')}, stone * 0.6 + smoothstep(0.3, 1.3, vRockLocal.y) * 0.4);
      c = mix(c, ${glsl('#B86A34')}, smoothstep(0.55, 0.8, n2) * 0.4);
      diffuseColor.rgb = mix(c, ${glsl('#7A3A1E')}, bCrack);
    `,
    end: /* glsl */`
      float pulse = 0.85 + 0.15 * sin(uTime * 2.4 + vPhase * 6.28);
      outgoingLight += mix(${glsl('#FF9A2E')}, ${glsl('#FFE07A')}, vState.x) * bCrack * (0.55 + 1.6 * vState.x) * pulse;
      ${FLASH}
    `,
  });
}

function archMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide }), {
    key: 'world-gong-arch',
    vertexPars: `${STATE_PARS} attribute float part; varying float vPart; varying vec3 vArchLocal;`,
    vertexEnd: `${STATE_PASS} vPart = part; vArchLocal = position;`,
    fragmentPars: 'varying float vPhase; varying vec2 vState; varying float vPart; varying vec3 vArchLocal;',
    colour: /* glsl */`
      float grain = vnoise(vec2(vArchLocal.x * 2.0 + vArchLocal.z * 4.0, vArchLocal.y * 9.0));
      vec3 wood = mix(${glsl('#8E5E3C')}, ${glsl('#B07A4C')}, grain);
      vec3 leaf = mix(${glsl('#2E9C5E')}, ${glsl('#5CC46A')}, vnoise(vArchLocal.xy * 6.0));
      diffuseColor.rgb = mix(wood, leaf, vPart);
    `,
    end: `outgoingLight += ${glsl('#FFC860')} * vState.x * 0.12 * (1.0 - vPart);`,
  });
}

function discMaterial(): MeshStandardMaterial {
  return patchMaterial(new MeshStandardMaterial({ color: '#ffffff', metalness: 0.75, roughness: 0.38 }), {
    key: 'world-gong-disc',
    vertexPars: `${STATE_PARS} attribute float part; varying float vPart; varying vec3 vDiscLocal; varying vec3 vDiscT; varying vec3 vDiscB;`,
    vertexEnd: `${STATE_PASS} vPart = part; vDiscLocal = position;
      vDiscT = safeNormalise(mat3(modelViewMatrix) * mat3(instanceMatrix) * vec3(1.0, 0.0, 0.0), vec3(1.0, 0.0, 0.0));
      vDiscB = safeNormalise(mat3(modelViewMatrix) * mat3(instanceMatrix) * vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0));`,
    fragmentPars: 'varying float vPhase; varying vec2 vState; varying float vPart; varying vec3 vDiscLocal; varying vec3 vDiscT; varying vec3 vDiscB;',
    colour: /* glsl */`
      vec2 d = vDiscLocal.xy - vec2(0.0, ${GONG.discY.toFixed(2)});
      float r = length(d);
      float rings = 0.5 + 0.5 * sin(r * 26.0);
      vec3 dull = mix(${glsl('#9C6A32')}, ${glsl('#B98242')}, rings * 0.4);
      vec3 bright = mix(${glsl('#E0A040')}, ${glsl('#FFD36A')}, rings * 0.5);
      diffuseColor.rgb = mix(dull, bright, vState.x);
      diffuseColor.rgb = mix(diffuseColor.rgb, ${glsl('#C9B48A')}, vPart);
    `,
    normal: /* glsl */`
      // Hammered: shallow dimples across the face.
      vec2 hd = (vDiscLocal.xy - vec2(0.0, ${GONG.discY.toFixed(2)})) * 6.0;
      vec2 cell = floor(hd);
      vec2 f = fract(hd) - 0.5 - (vec2(hash12(cell), hash12(cell + 7.0)) - 0.5) * 0.5;
      normal = safeNormalise(normal + (vDiscT * f.x + vDiscB * f.y) * (1.0 - vPart) * 0.55, vec3(0.0, 1.0, 0.0));
    `,
    light: /* glsl */`
      vec3 discV = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      vec3 discN = safeNormalise((vec4(normal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      reflectedLight.indirectSpecular += skyColour(reflect(discV, discN)) * diffuseColor.rgb * 0.9;
    `,
    end: /* glsl */`
      float shimmer = 0.85 + 0.15 * sin(uTime * 1.6 + length(vDiscLocal.xy) * 4.0);
      outgoingLight += ${glsl('#FFC24A')} * vState.x * 0.75 * shimmer * (1.0 - vPart);
      outgoingLight += ${glsl('#FFE6A8')} * vState.y * 0.6;
    `,
  });
}

const GLOW_VERTEX = /* glsl */`
  uniform float uTime;
  attribute float aPhase;
  attribute vec2 aState;
  varying vec3 vWPos;
  varying vec2 vQuad;
  varying vec2 vState;
  varying float vPhase;
`;

function haloMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */`
      ${GLOW_VERTEX}
      void main() {
        vec4 centre = modelMatrix * instanceMatrix * vec4(0.0, ${GONG.discY.toFixed(2)}, -0.15, 1.0);
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float size = 2.6 * (1.0 + 0.08 * sin(uTime * 1.1 + aPhase * 6.28));
        vec3 wp = centre.xyz + (right * position.x + up * position.y) * size;
        vWPos = wp; vQuad = position.xy; vState = aState; vPhase = aPhase;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWPos;
      varying vec2 vQuad;
      varying vec2 vState;
      varying float vPhase;
      ${GLSL_NOISE}
      ${GLSL_SKY}
      ${GLSL_FOG}
      void main() {
        float r = length(vQuad);
        float ringOffset = (r - 0.62) / 0.12;
        float ring = exp(-(ringOffset * ringOffset));
        float glow = exp(-r * r * 3.2);
        float a = (ring * 0.55 + glow * 0.45) * vState.x * (1.0 - smoothstep(0.85, 1.0, r)) * 0.32;
        vec3 c = worldFog(mix(${glsl('#FFD98A')}, ${glsl('#FFF2D0')}, glow), vWPos, 0.6);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function columnMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    vertexShader: /* glsl */`
      ${GLOW_VERTEX}
      ${GLSL_NOISE}
      varying vec3 vN;
      varying float vAlong;
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vN = safeNormalise(mat3(instanceMatrix) * normal, vec3(0.0, 1.0, 0.0));
        vAlong = position.y / 150.0;
        vWPos = wp.xyz; vQuad = vec2(0.0); vState = aState; vPhase = aPhase;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWPos;
      varying vec2 vQuad;
      varying vec2 vState;
      varying float vPhase;
      varying vec3 vN;
      varying float vAlong;
      ${GLSL_NOISE}
      ${GLSL_SKY}
      ${GLSL_FOG}
      void main() {
        vec3 v = safeNormalise(cameraPosition - vWPos, vec3(0.0, 0.0, 1.0));
        float through = pow(abs(dot(vN, v)), 1.5);
        float rise = 0.75 + 0.25 * sin(vAlong * 40.0 - uTime * 2.0 + vPhase * 6.28);
        float fade = smoothstep(0.0, 0.02, vAlong) * pow(max(1.0 - vAlong, 0.0), 1.6);
        float keep = 0.6 + 0.4 * pow(max(fogKeep(vWPos), 0.0), 0.25);
        float near = smoothstep(3.0, 12.0, length(vWPos - cameraPosition));
        float a = through * rise * fade * 0.2 * keep * near;
        vec3 c = worldFog(${glsl('#FFDFA0')}, vWPos, 0.4);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function blobMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: /* glsl */`
      varying vec2 vQuad;
      void main() {
        vQuad = position.xy;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position.x, 0.0, position.y, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      varying vec2 vQuad;
      void main() {
        float r = length(vQuad);
        float a = (1.0 - smoothstep(0.15, 1.0, r)) * 0.42;
        gl_FragColor = vec4(${glsl(PALETTE.shadow)} * 0.55, a);
        #include <colorspace_fragment>
      }
    `,
  });
}

// ---------------------------------------------------------------------------------------------

type PartRole = 'body' | 'arch' | 'disc' | 'column' | 'fixed';

interface Part {
  mesh: InstancedMesh;
  role: PartRole;
  high: BufferGeometry;
  low: BufferGeometry;
}

interface KindSet {
  kind: TargetKind;
  members: number[];
  parts: Part[];
  state: InstancedBufferAttribute;
  lean: number;
  dirty: boolean;
}

function geometriesFor(kind: TargetKind): Array<{ role: PartRole; high: BufferGeometry; low: BufferGeometry; material: Material; colours?: readonly string[] }> {
  switch (kind) {
    case 'puffball':
      return [{ role: 'body', high: puffGeometry(2, 0.57), low: puffGeometry(1, 0.57), material: puffMaterial('world-puffball', 0.05, 0.57), colours: ['#FF7A4D', '#FFC145', '#FF8A55'] }];
    case 'floater':
      return [
        { role: 'body', high: puffGeometry(2, 0), low: puffGeometry(1, 0), material: puffMaterial('world-floater', 0.25, 0), colours: ['#FFC145', '#FF7A4D'] },
        { role: 'body', high: wingGeometry(), low: wingGeometry(), material: wingMaterial() },
      ];
    case 'crystal': {
      return [{ role: 'body', high: crystalGeometry(5), low: crystalGeometry(4), material: crystalMaterial() }];
    }
    case 'tree':
      return [{ role: 'body', high: treeGeometry(3), low: treeGeometry(2), material: treeMaterial(), colours: ['#FF7A6B', '#FF8F6A', '#FF6F80'] }];
    case 'boulder':
      return [{ role: 'body', high: boulderGeometry(2), low: boulderGeometry(1), material: boulderMaterial() }];
    case 'gong': {
      const arch = archGeometry();
      const disc = discGeometry();
      const halo = quadGeometry();
      const column = new CylinderGeometry(0.55, 0.8, 150, 12, 1, true).translate(0, 75 + GONG.discY, 0);
      return [
        { role: 'arch', high: arch, low: arch, material: archMaterial() },
        { role: 'disc', high: disc, low: disc, material: discMaterial() },
        { role: 'fixed', high: halo, low: halo, material: haloMaterial() },
        { role: 'column', high: column, low: column, material: columnMaterial() },
      ];
    }
  }
}

const LEAN: Readonly<Record<TargetKind, number>> = { puffball: 0.34, floater: 0.4, crystal: 0.16, tree: 0.42, boulder: 0.1, gong: 0.03 };
const BLOB: Readonly<Partial<Record<TargetKind, number>>> = { puffball: 0.75, crystal: 0.9, tree: 1.5, boulder: 1.5, gong: 2.2 };

class TargetsView implements View {
  readonly object = new Group();
  private built = false;
  private readonly sets: KindSet[] = [];
  private since = new Float32Array(0);
  private lit = new Float32Array(0);
  private crack = new Float32Array(0);
  private thin = new Float32Array(0);
  private lastAlive = new Uint8Array(0);
  private lastHits = new Int8Array(0);
  private lastLit = new Uint8Array(0);
  private active = new Uint8Array(0);
  private slot = new Int32Array(0);
  private setOf = new Int16Array(0);
  private indexOfId = new Int32Array(0);
  private blobSlot = new Int32Array(0);
  private blobs: InstancedMesh | null = null;
  private blobDirty = false;
  private tier: Tier;
  private readonly matrix = new Matrix4();
  private readonly baseMatrix = new Matrix4();
  private readonly local = new Matrix4();
  private readonly position = new Vector3();
  private readonly scale = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly yawQ = new Quaternion();
  private readonly tilt = new Quaternion();
  private readonly axis = new Vector3();
  private readonly up = new Vector3(0, 1, 0);
  private readonly xAxis = new Vector3(1, 0, 0);
  private readonly zAxis = new Vector3(0, 0, 1);
  private readonly hinge = new Matrix4();
  private readonly unhinge = new Matrix4();
  private readonly blobNormals: Vector3[] = [];

  constructor(private readonly world: World, tier: Tier) {
    this.object.name = 'targets';
    this.tier = tier;
    this.hinge.makeTranslation(0, GONG.hingeY, 0);
    this.unhinge.makeTranslation(0, -GONG.hingeY, 0);
  }

  update(frame: FrameContext): void {
    const targets = frame.sim.targets;
    if (!this.built) this.build(targets);
    if (frame.tier !== this.tier) this.setTier(frame.tier);
    for (const event of frame.events) {
      if (event.type === 'hit' || event.type === 'gong') {
        const i = event.id < this.indexOfId.length ? this.indexOfId[event.id]! : -1;
        if (i >= 0) {
          this.since[i] = 0;
          this.active[i] = 1;
        }
      }
    }
    const dt = frame.realDt;
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i]!;
      const alive = t.alive ? 1 : 0;
      const litNow = t.lit ? 1 : 0;
      if (alive !== this.lastAlive[i] || t.hitsLeft !== this.lastHits[i] || litNow !== this.lastLit[i] || (t.alive && t.grow < 1)) this.active[i] = 1;
      this.lastAlive[i] = alive;
      this.lastHits[i] = t.hitsLeft;
      this.lastLit[i] = litNow;
      if (this.active[i] === 0) continue;
      this.since[i] = this.since[i]! + dt;
      this.animate(i, t, dt);
    }
    this.syncColumns(targets);
    for (const set of this.sets) {
      if (!set.dirty) continue;
      set.dirty = false;
      for (const part of set.parts) part.mesh.instanceMatrix.needsUpdate = true;
      set.state.needsUpdate = true;
    }
    if (this.blobDirty && this.blobs) {
      this.blobs.instanceMatrix.needsUpdate = true;
      this.blobDirty = false;
    }
  }

  private syncColumns(targets: readonly TargetState[]): void {
    const set = this.sets.find(candidate => candidate.kind === 'gong');
    const column = set?.parts.find(part => part.role === 'column')?.mesh;
    if (!set || !column) return;
    let count = 0;
    for (const index of set.members) {
      const target = targets[index]!;
      if (!target.lit) continue;
      const def = target.def;
      this.position.set(def.pos.x, def.pos.y, def.pos.z);
      this.yawQ.setFromAxisAngle(this.up, def.yaw);
      this.scale.setScalar(def.scale);
      this.matrix.compose(this.position, this.yawQ, this.scale);
      column.setMatrixAt(count, this.matrix);
      count += 1;
    }
    column.count = count;
    if (count > 0) column.instanceMatrix.needsUpdate = true;
  }

  private setTier(tier: Tier): void {
    this.tier = tier;
    for (const set of this.sets) for (const part of set.parts) part.mesh.geometry = tier === 'high' ? part.high : part.low;
  }

  private animate(i: number, t: TargetState, dt: number): void {
    const set = this.sets[this.setOf[i]!]!;
    const n = this.slot[i]!;
    const since = this.since[i]!;
    // Kind-specific state, eased.
    let state = 0;
    if (set.kind === 'tree') {
      const goal = t.alive && t.hitsLeft < 2 ? 1 : 0;
      this.thin[i] = goal > this.thin[i]! ? Math.min(1, this.thin[i]! + dt * 12) : goal;
      state = this.thin[i]!;
    } else if (set.kind === 'boulder') {
      const goal = t.alive ? clamp((3 - t.hitsLeft) / 2, 0, 1) : 0;
      this.crack[i] = goal > this.crack[i]! ? Math.min(goal, this.crack[i]! + dt * 6) : goal;
      state = this.crack[i]!;
    } else if (set.kind === 'gong') {
      const goal = t.lit ? 1 : 0;
      this.lit[i] = this.lit[i]! + clamp(goal - this.lit[i]!, -dt * 0.8, dt * 1.6);
      state = this.lit[i]!;
    }
    const flash = since < 0.6 ? Math.exp(-since * 9) : 0;
    set.state.setXY(n, state, flash);
    this.compose(i, t, set);
    set.dirty = true;
    const settled = since > (set.kind === 'gong' ? GONG.swing : 1.6) && (t.grow >= 1 || !t.alive)
      && (set.kind !== 'gong' || Math.abs(this.lit[i]! - (t.lit ? 1 : 0)) < 1e-3)
      && (set.kind !== 'tree' || this.thin[i] === (t.alive && t.hitsLeft < 2 ? 1 : 0))
      && (set.kind !== 'boulder' || this.crack[i] === (t.alive ? clamp((3 - t.hitsLeft) / 2, 0, 1) : 0));
    if (settled) this.active[i] = 0;
  }

  private compose(i: number, t: TargetState, set: KindSet): void {
    const def = t.def;
    const n = this.slot[i]!;
    let size = def.scale;
    if (!t.alive) size = 0;
    else if (t.grow < 1) size *= Math.max(0, easeOutBack(clamp(t.grow, 0, 1)));
    const since = this.since[i]!;
    let sy = 1;
    let lean = 0;
    if (since < 0.04) {
      const k = since / 0.04;
      sy = 1 - 0.28 * k;
      lean = k;
    } else if (since < 1.6) {
      const e = since - 0.04;
      sy = 1 - 0.28 * Math.exp(-6.5 * e) * Math.cos(17 * e);
      lean = Math.exp(-4.5 * e) * Math.cos(11 * e);
    }
    if (set.kind === 'gong') sy = 1;
    const sxz = 1 / Math.sqrt(sy);
    this.yawQ.setFromAxisAngle(this.up, def.yaw);
    this.rotation.copy(this.yawQ);
    if (lean !== 0) {
      this.axis.set(t.hitDir.z, 0, -t.hitDir.x);
      if (this.axis.lengthSq() > 1e-6) {
        this.axis.normalize();
        this.tilt.setFromAxisAngle(this.axis, set.lean * lean);
        this.rotation.premultiply(this.tilt);
      }
    }
    this.position.set(def.pos.x, def.pos.y, def.pos.z);
    if (size === 0) this.scale.set(0, 0, 0);
    else this.scale.set(size * sxz, size * sy, size * sxz);
    this.baseMatrix.compose(this.position, this.rotation, this.scale);
    for (const part of set.parts) {
      if (part.role === 'column') continue;
      if (part.role === 'disc') {
        // Swing about the hinge on the beam, away from the blow, with a fast shiver on top.
        const facing = Math.sin(def.yaw) * t.hitDir.x + Math.cos(def.yaw) * t.hitDir.z;
        // The disc hangs below its hinge, so a negative turn carries it forwards.
        const sign = facing >= 0 ? -1 : 1;
        const swing = since < GONG.swing ? Math.sin(since * 6.5) * Math.exp(-since * 1.3) * 0.42 * sign : 0;
        const shiver = since < 1.2 ? Math.sin(since * 70) * Math.exp(-since * 5) * 0.05 : 0;
        this.tilt.setFromAxisAngle(this.xAxis, swing);
        this.local.makeRotationFromQuaternion(this.tilt);
        this.matrix.multiplyMatrices(this.hinge, this.local);
        this.tilt.setFromAxisAngle(this.zAxis, shiver);
        this.local.makeRotationFromQuaternion(this.tilt);
        this.matrix.multiply(this.local).multiply(this.unhinge);
        this.matrix.premultiply(this.baseMatrix);
        part.mesh.setMatrixAt(n, this.matrix);
      } else {
        part.mesh.setMatrixAt(n, this.baseMatrix);
      }
    }
    const b = this.blobSlot[i]!;
    if (b >= 0 && this.blobs) {
      const r = (BLOB[def.kind] ?? 1) * size;
      const normal = this.blobNormals[b]!;
      this.tilt.setFromUnitVectors(this.up, normal);
      const [sx, , sz] = SUN_DIRECTION;
      const away = (def.kind === 'tree' ? 1.6 : 0.35) * size;
      this.position.set(def.pos.x - sx * away, def.pos.y + 0.04, def.pos.z - sz * away);
      this.scale.set(r * (def.kind === 'tree' ? 1.3 : 1), 1, r * (def.kind === 'tree' ? 1.3 : 1));
      this.matrix.compose(this.position, this.tilt, this.scale);
      this.blobs.setMatrixAt(b, this.matrix);
      this.blobDirty = true;
    }
  }

  private build(targets: readonly TargetState[]): void {
    this.built = true;
    const count = targets.length;
    this.since = new Float32Array(count).fill(10);
    this.lit = new Float32Array(count);
    this.crack = new Float32Array(count);
    this.thin = new Float32Array(count);
    this.lastAlive = new Uint8Array(count);
    this.lastHits = new Int8Array(count);
    this.lastLit = new Uint8Array(count);
    this.active = new Uint8Array(count).fill(1);
    this.slot = new Int32Array(count);
    this.setOf = new Int16Array(count);
    this.blobSlot = new Int32Array(count).fill(-1);
    let maxId = 0;
    for (const t of targets) maxId = Math.max(maxId, t.def.id);
    this.indexOfId = new Int32Array(maxId + 1).fill(-1);
    targets.forEach((t, i) => { this.indexOfId[t.def.id] = i; });
    const rng = makeRng(17);
    const colour = new Color();
    const blobMembers: number[] = [];
    for (const kind of KINDS) {
      const members: number[] = [];
      for (let i = 0; i < count; i += 1) if (targets[i]!.def.kind === kind) members.push(i);
      if (members.length === 0) continue;
      const phase = new InstancedBufferAttribute(new Float32Array(members.length).map(() => rng()), 1);
      const state = new InstancedBufferAttribute(new Float32Array(members.length * 2), 2);
      const set: KindSet = { kind, members, parts: [], state, lean: LEAN[kind], dirty: true };
      members.forEach((m, n) => {
        this.slot[m] = n;
        this.setOf[m] = this.sets.length;
        if (BLOB[kind] !== undefined) {
          this.blobSlot[m] = blobMembers.length;
          blobMembers.push(m);
        }
      });
      for (const spec of geometriesFor(kind)) {
        for (const g of [spec.high, spec.low]) {
          g.setAttribute('aPhase', phase);
          g.setAttribute('aState', state);
        }
        const mesh = new InstancedMesh(this.tier === 'high' ? spec.high : spec.low, spec.material, members.length);
        mesh.frustumCulled = false;
        mesh.name = `targets-${kind}-${spec.role}`;
        if (spec.colours) {
          members.forEach((m, n) => {
            colour.set(spec.colours![(targets[m]!.def.id * 7 + n) % spec.colours!.length]!);
            mesh.setColorAt(n, colour);
          });
        }
        if (spec.role === 'fixed' || spec.role === 'column') mesh.renderOrder = 7;
        if (spec.role === 'column') mesh.count = 0;
        else if (spec.role !== 'fixed') mesh.receiveShadow = true;
        set.parts.push({ mesh, role: spec.role, high: spec.high, low: spec.low });
        this.object.add(mesh);
      }
      this.sets.push(set);
    }
    // Soft contact shadows, tilted to the ground under each target.
    const blobs = new InstancedMesh(quadGeometry(), blobMaterial(), blobMembers.length);
    blobs.frustumCulled = false;
    blobs.name = 'target-shadows';
    blobs.renderOrder = 1;
    const normal = { x: 0, y: 1, z: 0 };
    for (const m of blobMembers) {
      const def = targets[m]!.def;
      this.world.terrainNormal(def.pos.x, def.pos.z, normal);
      const onIsland = Math.abs(this.world.terrainHeight(def.pos.x, def.pos.z) - def.pos.y) > 0.5;
      this.blobNormals.push(onIsland ? new Vector3(0, 1, 0) : new Vector3(normal.x, normal.y, normal.z));
    }
    // The quad lies in XY; the blob shader maps it onto XZ.
    this.blobs = blobs;
    this.object.add(blobs);
    for (let i = 0; i < count; i += 1) {
      this.compose(i, targets[i]!, this.sets[this.setOf[i]!]!);
    }
  }
}

export function createTargets(world: World, tier: Tier): View {
  return new TargetsView(world, tier);
}

