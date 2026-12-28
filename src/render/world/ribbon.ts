import {
  AddEquation, BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, Mesh, OneFactor, OneMinusSrcAlphaFactor,
  ShaderMaterial,
} from 'three';
import { clamp } from '../../core/math';
import type { CoasterSample, World } from '../../sim/types';
import type { Tier, View } from '../view';
import { GLSL_FOG, GLSL_NOISE, GLSL_SKY, glsl, worldUniforms } from './palette';

/**
 * The sky coaster: a translucent golden and coral band of wind with arrows of light running along
 * it and sparkles drifting on it, and breathing hoops at the start gate. One mesh, one draw. Near
 * the camera it narrows, sinks and thins out, so that riding it never hides the view.
 */

/** Half the band's width: he slides 2.2 m either way across it. */
const HALF_WIDTH = 2.6;
/** Hoops at the gate: distances along the track and their radius. */
const HOOPS = [-3, 3, 9] as const;
const HOOP_RADIUS = 3.3;
const HOOP_TUBE = 0.17;
/** Nothing on the ribbon is ever more opaque than this. */
const MAX_ALPHA = 0.78;
/** The band adds this much of its own light over what is behind it, so gold stays gold on blue sky. */
const GLOW = 1.2;

const GOLD = glsl('#FFC24A');
const GOLD_PALE = glsl('#FFF1C2');
const CORAL = glsl('#FF7A5A');

interface Frame { ux: number; uy: number; uz: number; rx: number; ry: number; rz: number }

/** The track's up and right at a sample: yaw turns left, pitch noses up, roll leans right. */
function frameOf(sample: CoasterSample, out: Frame): Frame {
  const { yaw, pitch, roll } = sample;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const liftX = -Math.sin(yaw) * sp;
  const liftY = cp;
  const liftZ = -Math.cos(yaw) * sp;
  const rightX = -Math.cos(yaw);
  const rightZ = Math.sin(yaw);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  out.ux = liftX * cr + rightX * sr;
  out.uy = liftY * cr;
  out.uz = liftZ * cr + rightZ * sr;
  // Right turns with the roll the other way round, staying square to up.
  out.rx = rightX * cr - liftX * sr;
  out.ry = -liftY * sr;
  out.rz = rightZ * cr - liftZ * sr;
  return out;
}

class Builder {
  readonly position: number[] = [];
  readonly offset: number[] = [];
  readonly up: number[] = [];
  readonly ribbon: number[] = [];
  readonly index: number[] = [];
  get count(): number {
    return this.position.length / 3;
  }
}

/** Track bend over one step, in radians, beyond which the band takes a shorter step. */
const BEND_PER_STEP = 0.09;

/**
 * Two columns are enough: the soft edges, arrows and sparkles are all worked out per pixel from
 * the across coordinate. Along the track the steps are long on the straights and short where it
 * bends, rolls or loops.
 */
function buildBand(b: Builder, world: World, shortest: number, longest: number): void {
  const { coaster } = world;
  const sample: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  const probe: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  const frame: Frame = { ux: 0, uy: 1, uz: 0, rx: 1, ry: 0, rz: 0 };
  const ahead: Frame = { ux: 0, uy: 1, uz: 0, rx: 1, ry: 0, rz: 0 };
  const base = b.count;
  let rings = 0;
  let s = 0;
  for (;;) {
    coaster.sample(s, sample);
    frameOf(sample, frame);
    for (const u of [-1, 1]) {
      const w = u * HALF_WIDTH;
      b.position.push(sample.pos.x, sample.pos.y, sample.pos.z);
      b.offset.push(frame.rx * w, frame.ry * w, frame.rz * w);
      b.up.push(frame.ux, frame.uy, frame.uz);
      b.ribbon.push(u, s, 0, 0);
    }
    rings += 1;
    if (s >= coaster.length) break;
    // The longest step whose turn of the track's up and right stays small.
    let step = longest;
    while (step > shortest) {
      coaster.sample(Math.min(coaster.length, s + step), probe);
      frameOf(probe, ahead);
      const bend = Math.acos(clamp(frame.ux * ahead.ux + frame.uy * ahead.uy + frame.uz * ahead.uz, -1, 1))
        + Math.acos(clamp(frame.rx * ahead.rx + frame.ry * ahead.ry + frame.rz * ahead.rz, -1, 1));
      if (bend <= BEND_PER_STEP) break;
      step *= 0.7;
    }
    s = Math.min(coaster.length, s + Math.max(shortest, step));
  }
  for (let i = 0; i < rings - 1; i += 1) {
    const a = base + i * 2;
    b.index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
}

function buildHoops(b: Builder, world: World, segments: number, sides: number): void {
  const { coaster } = world;
  const sample: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  const frame: Frame = { ux: 0, uy: 1, uz: 0, rx: 1, ry: 0, rz: 0 };
  HOOPS.forEach((along, hoop) => {
    // Before the gate the track is not defined: carry on straight back from it.
    coaster.sample(Math.max(0, along), sample);
    frameOf(sample, frame);
    const fx = frame.uy * frame.rz - frame.uz * frame.ry;
    const fy = frame.uz * frame.rx - frame.ux * frame.rz;
    const fz = frame.ux * frame.ry - frame.uy * frame.rx;
    const back = Math.min(0, along);
    // Centred a little above the band, so he flies through the middle.
    const cx = sample.pos.x + fx * back + frame.ux * 0.4;
    const cy = sample.pos.y + fy * back + frame.uy * 0.4;
    const cz = sample.pos.z + fz * back + frame.uz * 0.4;
    const base = b.count;
    for (let i = 0; i <= segments; i += 1) {
      const a = (i / segments) * Math.PI * 2;
      const ox = Math.cos(a);
      const oy = Math.sin(a);
      for (let j = 0; j <= sides; j += 1) {
        const t = (j / sides) * Math.PI * 2;
        const r = HOOP_RADIUS + Math.cos(t) * HOOP_TUBE;
        const lift = Math.sin(t) * HOOP_TUBE;
        b.position.push(cx, cy, cz);
        b.offset.push(
          (frame.rx * ox + frame.ux * oy) * r + fx * lift,
          (frame.ry * ox + frame.uy * oy) * r + fy * lift,
          (frame.rz * ox + frame.uz * oy) * r + fz * lift,
        );
        b.up.push(frame.ux, frame.uy, frame.uz);
        b.ribbon.push(Math.cos(t), i / segments, 1, hoop);
      }
    }
    for (let i = 0; i < segments; i += 1) {
      for (let j = 0; j < sides; j += 1) {
        const a = base + i * (sides + 1) + j;
        const n = a + sides + 1;
        b.index.push(a, n, a + 1, a + 1, n, n + 1);
      }
    }
  });
}

function ribbonGeometry(world: World, tier: Tier): BufferGeometry {
  const b = new Builder();
  const low = tier === 'low';
  buildBand(b, world, low ? 1.6 : 1.1, low ? 10 : 8);
  buildHoops(b, world, low ? 24 : 32, 4);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(b.position), 3));
  g.setAttribute('aOffset', new BufferAttribute(new Float32Array(b.offset), 3));
  g.setAttribute('aUp', new BufferAttribute(new Float32Array(b.up), 3));
  g.setAttribute('aRibbon', new BufferAttribute(new Float32Array(b.ribbon), 4));
  g.setIndex(b.index);
  g.computeBoundingSphere();
  // The band moves a little in the shader: allow for it.
  if (g.boundingSphere) g.boundingSphere.radius += HALF_WIDTH + 2;
  return g;
}

function ribbonMaterial(length: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    // Premultiplied, like the trail: what shows behind is dimmed by alpha and the colour is added.
    blending: CustomBlending,
    blendEquation: AddEquation,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */`
      uniform float uTime;
      attribute vec3 aOffset;
      attribute vec3 aUp;
      attribute vec4 aRibbon;
      varying vec3 vWPos;
      varying vec4 vRibbon;
      varying float vNear;
      void main() {
        float dist = length(cameraPosition - position);
        // Up close it narrows and sinks below him, so the view over the top stays open.
        float near = 1.0 - smoothstep(5.0, 28.0, dist);
        vec3 wp;
        if (aRibbon.z < 0.5) {
          float width = mix(1.0, 0.45, near) * (1.0 + min(dist / 400.0, 0.6));
          wp = position + aOffset * width - aUp * 0.55 * near;
        } else {
          // Hoops breathe slowly, each a little after the one before.
          float breath = 1.0 + 0.05 * sin(uTime * 1.6 - aRibbon.w * 0.9);
          wp = position + aOffset * breath;
        }
        vWPos = wp;
        vRibbon = aRibbon;
        vNear = near;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWPos;
      varying vec4 vRibbon;
      varying float vNear;
      ${GLSL_NOISE}
      ${GLSL_SKY}
      ${GLSL_FOG}
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      void main() {
        float u = vRibbon.x;
        float s = vRibbon.y;
        vec3 c;
        float a;
        if (vRibbon.z < 0.5) {
          float across = abs(u);
          // Soft edges, a little wavy, and faded in and out at its two ends.
          float wave = 0.08 * sin(s * 0.21 - uTime * 0.7);
          float edge = 1.0 - smoothstep(0.5 + wave, 1.0, across);
          float ends = smoothstep(0.0, 6.0, s) * (1.0 - smoothstep(${(length - 6).toFixed(1)}, ${length.toFixed(1)}, s));
          float flow = vnoise(vec2(s * 0.05 - uTime * 0.25, u * 1.5));
          c = mix(${GOLD}, ${CORAL}, smoothstep(0.15, 0.95, across) * 0.8 + 0.2 * flow);
          // Opaque enough that the gold holds its colour against blue sky.
          a = 0.5 + 0.12 * flow;
          // Arrows of light running forward along it.
          float phase = fract((s + across * 2.2) / 8.0 - uTime * 0.85);
          float arrow = smoothstep(0.0, 0.08, phase) * (1.0 - smoothstep(0.08, 0.3, phase)) * (1.0 - smoothstep(0.6, 0.95, across));
          // Sparkles drifting along more slowly than the arrows, each twinkling gently.
          vec2 grid = vec2((s - uTime * 1.8) / 1.1, (u + 1.0) * 2.5);
          vec2 cell = floor(grid);
          float seed = hash21(cell);
          vec2 spot = vec2(hash21(cell + 7.1), hash21(cell + 3.7)) * 0.6 + 0.2;
          float spark = 1.0 - smoothstep(0.03, 0.16, length(fract(grid) - spot));
          float twinkle = 0.5 + 0.5 * sin(uTime * 2.1 + seed * 6.28);
          float sparkle = spark * step(0.55, seed) * twinkle;
          c = mix(c, ${GOLD_PALE}, clamp(arrow * 0.6 + sparkle, 0.0, 1.0));
          a = (a + arrow * 0.3 + sparkle * 0.35) * edge * ends;
          // Thinner still right under the camera.
          a *= mix(1.0, 0.22, vNear);
        } else {
          // A soft glowing tube, brightest along the face turned towards the track.
          float rim = 0.55 + 0.45 * u;
          float breath = 0.85 + 0.15 * sin(uTime * 1.6 - vRibbon.w * 0.9);
          c = mix(${CORAL}, ${GOLD}, rim * 0.6);
          a = (0.4 + 0.25 * rim) * breath;
        }
        // Still easy to see from across the island.
        a *= 0.65 + 0.35 * fogKeep(vWPos);
        c = worldFog(c, vWPos, 0.3);
        a = min(a, ${MAX_ALPHA.toFixed(3)});
        // The colour is graded first and thinned after: the other way round it washes out to pale yellow.
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor = vec4(gl_FragColor.rgb * min(1.0, a * ${GLOW.toFixed(2)}), a);
      }
    `,
  });
}

/** The ribbon and its gate, one draw on either tier. */
export function createRibbon(world: World, tier: Tier): View {
  const geometries: Partial<Record<Tier, BufferGeometry>> = { [tier]: ribbonGeometry(world, tier) };
  const mesh = new Mesh(geometries[tier], ribbonMaterial(world.coaster.length));
  mesh.name = 'ribbon';
  // After the opaque world and the other soft layers, so the band lies over them.
  mesh.renderOrder = 2;
  let current = tier;
  return {
    object: mesh,
    update(frame): void {
      if (frame.tier === current) return;
      current = frame.tier;
      mesh.geometry = geometries[current] ??= ribbonGeometry(world, current);
    },
  };
}
