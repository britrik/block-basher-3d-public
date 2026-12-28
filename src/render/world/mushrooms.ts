import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  MeshLambertMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector2,
  Vector3,
} from 'three';
import { makeRng } from '../../core/math';
import type { World } from '../../sim/types';
import type { FrameContext, Tier, View } from '../view';
import { glsl, patchMaterial } from './palette';
import type { Occluder } from './terrain';

/** Giant glossy mushrooms on the bounce pads. Caps squash and spring back on every bounce. */

const CAP_DEPTH = 0.62;
/** Stem scale per metre of pad radius: the lathe's radius is 0.3 mid-stem and 0.42 at the bulge. */
const STEM_WIDTH = 0.95;
/** Seconds a clonked mushroom wobbles. */
const WOBBLE_LIFE = 1.3;

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function capGeometry(radial: number, steps: number): BufferGeometry {
  // Origin at the top centre of the cap, radius 1: a dome with a rolled-under rim.
  const points: Vector2[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const a = t * Math.PI * 0.5;
    points.push(new Vector2(Math.sin(a) * 1.0, -CAP_DEPTH * (1 - Math.cos(a)) * 0.95));
  }
  points.push(new Vector2(1.03, -CAP_DEPTH * 1.02));
  points.push(new Vector2(0.98, -CAP_DEPTH * 1.12));
  points.push(new Vector2(0.9, -CAP_DEPTH * 1.08));
  const lathe = new LatheGeometry(points.reverse(), radial);
  lathe.deleteAttribute('uv');
  return lathe;
}

function gillGeometry(radial: number): BufferGeometry {
  const points: Vector2[] = [];
  for (let i = 0; i <= 5; i += 1) {
    const t = i / 5;
    points.push(new Vector2(0.9 * t + 0.08, -CAP_DEPTH * 1.06 + 0.22 * (1 - t) * (1 - t)));
  }
  const lathe = new LatheGeometry(points, radial);
  lathe.deleteAttribute('uv');
  return lathe;
}

function stemGeometry(radial: number): BufferGeometry {
  // Unit height, origin at the ground; a soft bulge low down and a gentle bow.
  const points: Vector2[] = [];
  for (let i = 0; i <= 10; i += 1) {
    const t = i / 10;
    const r = 0.3 + 0.12 * Math.exp(-((t - 0.12) ** 2) / 0.02) - 0.06 * t + 0.08 * Math.pow(t, 6);
    points.push(new Vector2(r, t));
  }
  const lathe = new LatheGeometry(points, radial);
  const position = lathe.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < position.count; i += 1) {
    const y = position.getY(i);
    position.setX(i, position.getX(i) + Math.sin(y * Math.PI) * 0.12);
  }
  lathe.computeVertexNormals();
  lathe.deleteAttribute('uv');
  return lathe;
}

export interface MushroomView extends View {
  readonly occluders: Occluder[];
}

export function createMushrooms(world: World, tier: Tier): MushroomView {
  const object = new Group();
  object.name = 'mushrooms';
  const pads = world.bouncePads;
  const count = pads.length;

  const capMaterial = patchMaterial(new MeshStandardMaterial({ color: '#ffffff', roughness: 0.28, metalness: 0 }), {
    key: 'world-mushroom-cap',
    vertexPars: 'varying vec3 vCapLocal;',
    vertexEnd: 'vCapLocal = position;',
    fragmentPars: 'varying vec3 vCapLocal;',
    colour: /* glsl */`
      vec3 d = safeNormalise(vCapLocal + vec3(0.0, 0.25, 0.0), vec3(0.0, 1.0, 0.0));
      // Pale spots: jittered cells on the dome.
      vec3 cellP = d * 4.2;
      vec3 cid = floor(cellP);
      float spot = 0.0;
      for (int k = 0; k < 8; k += 1) {
        vec3 o = vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
        vec3 c = cid + o;
        float h = hash11(dot(c, vec3(1.0, 57.0, 113.0)));
        vec3 centre = c + vec3(h, fract(h * 13.1), fract(h * 71.7)) * 0.7 + 0.15;
        float r = 0.22 + 0.18 * fract(h * 5.3);
        spot = max(spot, 1.0 - smoothstep(r * 0.75, r, length(cellP - centre)));
      }
      spot *= smoothstep(-0.5, -0.3, vCapLocal.y);
      vec3 tint = diffuseColor.rgb;
      float rimDark = smoothstep(-0.3, -0.62, vCapLocal.y);
      vec3 c = tint * mix(1.08, 0.72, rimDark);
      diffuseColor.rgb = mix(c, ${glsl('#EAF7FF')}, spot * 0.9);
    `,
    light: /* glsl */`
      // Glossy: the sky mirrored in the cap, strongest at grazing angles.
      vec3 capV = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      vec3 capN = safeNormalise((vec4(normal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      float capF = pow(1.0 - clamp(dot(-capV, capN), 0.0, 1.0), 3.0);
      reflectedLight.indirectSpecular += skyColour(reflect(capV, capN)) * (0.08 + 0.6 * capF);
    `,
  });
  const gillMaterial = patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key: 'world-mushroom-gills',
    vertexPars: 'varying vec3 vGillLocal;',
    vertexEnd: 'vGillLocal = position;',
    fragmentPars: 'varying vec3 vGillLocal;',
    colour: /* glsl */`
      float a = atan(vGillLocal.z, vGillLocal.x);
      float r = length(vGillLocal.xz);
      float ridges = 0.5 + 0.5 * sin(a * 70.0);
      diffuseColor.rgb = mix(${glsl('#BFE9F0')}, ${glsl('#7FC9DA')}, ridges * 0.6) ;
      wAO = 0.6 + 0.4 * ridges;
    `,
    end: /* glsl */`
      float gr = length(vGillLocal.xz);
      outgoingLight += ${glsl('#7FF4FF')} * (0.22 + 0.12 * sin(uTime * 1.3 + gr * 6.0)) * (0.5 + 0.5 * smoothstep(0.9, 0.2, gr));
    `,
  });
  const stemMaterial = patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key: 'world-mushroom-stem',
    vertexPars: 'varying vec3 vStemLocal;',
    vertexEnd: 'vStemLocal = position;',
    fragmentPars: 'varying vec3 vStemLocal;',
    colour: /* glsl */`
      float fib = vnoise(vec2(atan(vStemLocal.z, vStemLocal.x) * 4.0, vStemLocal.y * 3.0));
      diffuseColor.rgb = mix(${glsl('#DDEDEA')}, ${glsl('#B4D8DE')}, fib * 0.6 + (1.0 - vStemLocal.y) * 0.25);
      wAO = 0.65 + 0.35 * smoothstep(0.0, 0.3, vStemLocal.y) * (1.0 - 0.4 * smoothstep(0.8, 1.0, vStemLocal.y));
    `,
  });

  const shapes = {
    high: { cap: capGeometry(28, 11), gill: gillGeometry(28), stem: stemGeometry(14) },
    low: { cap: capGeometry(22, 8), gill: gillGeometry(22), stem: stemGeometry(10) },
  };
  let current = tier;
  const caps = new InstancedMesh(shapes[tier].cap, capMaterial, count);
  const gills = new InstancedMesh(shapes[tier].gill, gillMaterial, count);
  const stems = new InstancedMesh(shapes[tier].stem, stemMaterial, count);
  const tints = ['#2BB3C4', '#3E86E8', '#25A7A0', '#4E6FE0', '#36C1D8'];
  const rng = makeRng(61);
  const yaws: number[] = [];
  const grounds: number[] = [];
  const occluders: Occluder[] = [];
  const colour = new Color();
  for (let i = 0; i < count; i += 1) {
    const pad = pads[i]!;
    yaws.push(rng() * Math.PI * 2);
    grounds.push(world.terrainHeight(pad.pos.x, pad.pos.z));
    caps.setColorAt(i, colour.set(tints[i % tints.length]!));
    occluders.push({ x: pad.pos.x, y: pad.pos.y - pad.radius * 0.3, z: pad.pos.z, rx: pad.radius, ry: pad.radius * 0.35, rz: pad.radius, density: 0.8 });
  }

  const squash = new Float32Array(count).fill(10);
  // A clonk on the stem: seconds since, and the push direction in xz.
  const wobble = new Float32Array(count).fill(10);
  const wobbleDir = new Float32Array(count * 2);
  const matrix = new Matrix4();
  const jelly = new Matrix4();
  const tilt = new Matrix4();
  const step = new Matrix4();
  const position = new Vector3();
  const scale = new Vector3();
  const rotation = new Quaternion();
  const turn = new Quaternion();
  const axis = new Vector3();
  const up = new Vector3(0, 1, 0);
  /**
   * The jelly wobble about the stem's foot: the stem leans along the push and back, the cap lags it a
   * little, and the whole mushroom bulges along the push then across it. Written into jelly (stem) and
   * tilt (cap, relative to the stem's top).
   */
  const wobbleAt = (i: number, foot: number, stemTop: number): boolean => {
    const t = wobble[i]!;
    if (t >= WOBBLE_LIFE) return false;
    const pad = pads[i]!;
    const dx = wobbleDir[i * 2]!;
    const dz = wobbleDir[i * 2 + 1]!;
    const end = 1 - smooth(0.9, WOBBLE_LIFE, t);
    const lean = 0.17 * Math.sin(t * 15) * Math.exp(-t * 3) * end;
    const lag = 0.1 * Math.sin(Math.max(0, t - 0.05) * 15) * Math.exp(-t * 3) * end;
    const bulge = 0.18 * Math.cos(t * 19) * Math.exp(-t * 3.6) * end * Math.min(1, t / 0.03);
    // Mostly along the push, with a smaller rock across it a quarter-turn later, so the wobble circles
    // like jelly and reads from behind as well as from the side.
    const across = 0.09 * Math.sin(Math.max(0, t - 0.06) * 13) * Math.exp(-t * 2.8) * end;
    const leanX = dz * lean - dx * across;
    const leanZ = -dx * lean - dz * across;
    const leanA = Math.hypot(leanX, leanZ);
    if (leanA > 1e-6) axis.set(leanX / leanA, 0, leanZ / leanA);
    else axis.set(dz, 0, -dx);
    // Stem: squash along the push about the foot, then lean.
    turn.setFromAxisAngle(up, Math.atan2(-dz, dx));
    jelly.makeRotationFromQuaternion(turn);
    step.makeScale(1 + bulge, 1 - bulge * 0.45, 1 - bulge * 0.5);
    jelly.multiply(step);
    step.makeRotationFromQuaternion(turn.invert());
    jelly.multiply(step);
    step.makeRotationAxis(axis, leanA);
    jelly.premultiply(step);
    step.makeTranslation(pad.pos.x, foot, pad.pos.z);
    jelly.premultiply(step);
    step.makeTranslation(-pad.pos.x, -foot, -pad.pos.z);
    jelly.multiply(step);
    // Cap: follows the stem's top, plus its own lag about that point.
    tilt.makeTranslation(-pad.pos.x, -stemTop, -pad.pos.z);
    axis.set(dz, 0, -dx);
    step.makeRotationAxis(axis, lag);
    tilt.premultiply(step);
    step.makeTranslation(pad.pos.x, stemTop, pad.pos.z);
    tilt.premultiply(step);
    tilt.premultiply(jelly);
    return true;
  };
  const compose = (i: number): void => {
    const pad = pads[i]!;
    const t = squash[i]!;
    let k = 0;
    if (t < 0.06) k = t / 0.06;
    else if (t < 1.2) k = Math.exp(-(t - 0.06) * 5) * Math.cos((t - 0.06) * 15);
    // A clonk also makes the cap quiver up and down like jelly.
    const w = wobble[i]!;
    const j = w < WOBBLE_LIFE ? Math.sin(w * 17) * Math.exp(-w * 3.4) * (1 - smooth(0.9, WOBBLE_LIFE, w)) : 0;
    const sy = 1 - 0.3 * k - 0.14 * j;
    const sxz = 1 + 0.16 * k + 0.08 * j;
    rotation.setFromAxisAngle(up, yaws[i]!);
    const capTop = pad.pos.y - (1 - sy) * pad.radius * CAP_DEPTH;
    const stemTop = capTop - pad.radius * CAP_DEPTH * sy * 0.85;
    const foot = grounds[i]! - 0.2;
    const wobbling = wobbleAt(i, foot, stemTop);
    position.set(pad.pos.x, capTop, pad.pos.z);
    scale.set(pad.radius * sxz, pad.radius * sy, pad.radius * sxz);
    matrix.compose(position, rotation, scale);
    if (wobbling) matrix.premultiply(tilt);
    caps.setMatrixAt(i, matrix);
    gills.setMatrixAt(i, matrix);
    position.set(pad.pos.x, foot, pad.pos.z);
    // Stems are solid to the player out to 0.42 of the pad radius (spec section 2), so they are drawn
    // that stout at the foot, tapering to about 0.27 of it under the cap.
    scale.set(pad.radius * STEM_WIDTH * (1 + 0.1 * k), Math.max(0.3, stemTop - foot), pad.radius * STEM_WIDTH * (1 + 0.1 * k));
    matrix.compose(position, rotation, scale);
    if (wobbling) matrix.premultiply(jelly);
    stems.setMatrixAt(i, matrix);
  };
  for (let i = 0; i < count; i += 1) compose(i);
  for (const mesh of [caps, gills, stems]) {
    mesh.computeBoundingSphere();
    mesh.receiveShadow = true;
    object.add(mesh);
  }
  caps.name = 'mushroom-caps';
  gills.name = 'mushroom-gills';
  stems.name = 'mushroom-stems';

  let animating = 0;
  return {
    object,
    occluders,
    update(frame: FrameContext): void {
      if (frame.tier !== current) {
        current = frame.tier;
        caps.geometry = shapes[current].cap;
        gills.geometry = shapes[current].gill;
        stems.geometry = shapes[current].stem;
      }
      for (const event of frame.events) {
        if (event.type === 'clonk' && event.surface === 'mushroom' && event.id >= 0 && event.id < count) {
          const length = Math.hypot(event.dir.x, event.dir.z) || 1;
          wobble[event.id] = 0;
          wobbleDir[event.id * 2] = event.dir.x / length;
          wobbleDir[event.id * 2 + 1] = event.dir.z / length;
          animating = 1.4;
          continue;
        }
        if (event.type !== 'bounce') continue;
        let best = -1;
        let bestD = 6;
        for (let i = 0; i < count; i += 1) {
          const d = Math.hypot(pads[i]!.pos.x - event.pos.x, pads[i]!.pos.z - event.pos.z);
          if (d < bestD) { bestD = d; best = i; }
        }
        if (best >= 0) {
          squash[best] = 0;
          animating = 1.4;
        }
      }
      if (animating <= 0) return;
      animating -= frame.realDt;
      for (let i = 0; i < count; i += 1) {
        if (squash[i]! > 1.3 && wobble[i]! > WOBBLE_LIFE + 0.1) continue;
        squash[i] = squash[i]! + frame.realDt;
        wobble[i] = wobble[i]! + frame.realDt;
        compose(i);
      }
      caps.instanceMatrix.needsUpdate = true;
      gills.instanceMatrix.needsUpdate = true;
      stems.instanceMatrix.needsUpdate = true;
    },
  };
}
