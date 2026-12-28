import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  Vector3,
} from 'three';
import { makeRng } from '../../core/math';
import type { World } from '../../sim/types';
import type { Tier } from '../view';
import { GLSL_FOG, GLSL_NOISE, GLSL_SKY, glsl, PALETTE, worldUniforms } from './palette';
import { CLIFF } from './terrain';

const COMMON_VERTEX_PARS = /* glsl */`
uniform float uTime;
varying vec3 vWPos;
${GLSL_NOISE}
`;

const COMMON_FRAGMENT_PARS = /* glsl */`
uniform float uTime;
varying vec3 vWPos;
${GLSL_NOISE}
${GLSL_SKY}
${GLSL_FOG}
`;

/** Rolling swells of the sea of cloud, in world metres. Also used for the vertex normal. */
const SWELL = /* glsl */`
float swell(vec2 p, float t) {
  float h = sin(dot(p, vec2(0.031, 0.012)) + t * 0.21) * 2.0;
  h += sin(dot(p, vec2(-0.017, 0.041)) - t * 0.17) * 1.6;
  h += (vnoise(p * 0.014 + vec2(t * 0.012, 0.0)) - 0.5) * 7.0;
  h += (vnoise(p * 0.037 - vec2(0.0, t * 0.02)) - 0.5) * 3.0;
  float r = length(p);
  // Banked up softly against the coast so the shoreline sinks into it.
  h += 4.5 * (1.0 - smoothstep(150.0, 200.0, r));
  return h;
}
`;

function seaGeometry(rings: number, segments: number): BufferGeometry {
  const radii: number[] = [];
  let r = 120;
  for (let i = 0; i < rings; i += 1) {
    radii.push(r);
    r += 3 + r * 0.075;
  }
  const columns = segments + 1;
  const position = new Float32Array(radii.length * columns * 3);
  for (let j = 0; j < radii.length; j += 1) {
    for (let i = 0; i < columns; i += 1) {
      const a = i / segments * Math.PI * 2 + (j % 2) * Math.PI / segments;
      const k = (j * columns + i) * 3;
      position[k] = Math.cos(a) * radii[j]!;
      position[k + 1] = 0;
      position[k + 2] = Math.sin(a) * radii[j]!;
    }
  }
  const index: number[] = [];
  for (let j = 0; j < radii.length - 1; j += 1) {
    for (let i = 0; i < segments; i += 1) {
      const a = j * columns + i;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      // Facing up: seen from above it must be the billows, not the plain inside of the cloud.
      index.push(a, b, c, b, d, c);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

function seaMaterial(cloudY: number, tier: Tier): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    side: DoubleSide,
    vertexShader: /* glsl */`
      ${COMMON_VERTEX_PARS}
      ${SWELL}
      varying vec3 vNormalW;
      varying float vSwell;
      void main() {
        vec2 p = position.xz;
        float h = swell(p, uTime);
        float hx = swell(p + vec2(2.0, 0.0), uTime) - h;
        float hz = swell(p + vec2(0.0, 2.0), uTime) - h;
        vNormalW = safeNormalise(vec3(-hx, 2.0, -hz), vec3(0.0, 1.0, 0.0));
        vSwell = h;
        vec3 wp = vec3(p.x, ${cloudY.toFixed(1)} + h, p.y);
        vWPos = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      ${COMMON_FRAGMENT_PARS}
      varying vec3 vNormalW;
      varying float vSwell;
      float billow(vec2 p) {
        return fbm3(p * 0.06 + vec2(uTime * 0.015, -uTime * 0.01)) + vnoise(p * 0.21 - uTime * 0.02) * 0.25;
      }
      void main() {
        if (!gl_FrontFacing) {
          vec3 inside = worldFog(${glsl(PALETTE.cloudInside)}, vWPos);
          gl_FragColor = vec4(inside, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          return;
        }
        vec2 p = vWPos.xz;
        float dist = length(vWPos - cameraPosition);
        float detail = 1.0 - smoothstep(120.0, 520.0, dist);
        float b = billow(p);
        ${tier === 'low' ? /* glsl */`
        vec2 pDx = dFdx(p);
        vec2 pDy = dFdy(p);
        float bDx = dFdx(b);
        float bDy = dFdy(b);
        float determinant = pDx.x * pDy.y - pDx.y * pDy.x;
        vec2 billowGradient = abs(determinant) > 1e-6
          ? vec2(bDx * pDy.y - bDy * pDx.y, bDy * pDx.x - bDx * pDy.x) / determinant
          : vec2(0.0);
        float bx = billowGradient.x * 0.9;
        float bz = billowGradient.y * 0.9;
        ` : /* glsl */`
        float bx = billow(p + vec2(0.9, 0.0)) - b;
        float bz = billow(p + vec2(0.0, 0.9)) - b;
        `}
        vec3 n = safeNormalise(vNormalW + vec3(-bx, 0.0, -bz) * 9.0 * detail, vec3(0.0, 1.0, 0.0));
        float height = smoothstep(-6.0, 6.0, vSwell + (b - 0.5) * 10.0);
        float sun = dot(n, SUN_DIR);
        float lit = clamp(sun * 0.55 + 0.45, 0.0, 1.0);
        vec3 trough = ${glsl('#8E86D8')};
        vec3 mid = ${glsl('#E9D6E6')};
        vec3 top = ${glsl(PALETTE.cloudLit)};
        vec3 c = mix(trough, mid, smoothstep(0.1, 0.6, lit * (0.35 + 0.65 * height)));
        c = mix(c, top * 1.18, smoothstep(0.55, 0.95, lit * (0.5 + 0.5 * height)));
        // Light glowing through thin edges when looking towards the sun.
        vec3 v = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
        float forward = pow(max(dot(v, SUN_DIR), 0.0), 6.0);
        c += ${glsl(PALETTE.sun)} * forward * (1.0 - height) * 0.5;
        // Grazing angles pick up the sky.
        float rim = pow(max(1.0 - abs(dot(n, -v)), 0.0), 3.0);
        c = mix(c, skyColour(safeNormalise(vec3(v.x, 0.02, v.z), vec3(0.0, 0.0, 1.0))), rim * 0.35);
        c = worldFog(c, vWPos);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export interface WaterfallView { readonly object: Group }

/**
 * A ribbon of falling water along `points`, widening from w0 to w1, facing roughly `facing`,
 * with spray puffs at the foot.
 */
export function buildWaterfall(points: Vector3[], w0: number, w1: number, facing: Vector3, key: string): WaterfallView {
  const object = new Group();
  object.name = `waterfall-${key}`;
  const curve = new CatmullRomCurve3(points);
  const segments = 40;
  const position = new Float32Array((segments + 1) * 2 * 3);
  const uv = new Float32Array((segments + 1) * 2 * 2);
  const index: number[] = [];
  const point = new Vector3();
  const tangent = new Vector3();
  const side = new Vector3();
  const total = curve.getLength();
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    curve.getPointAt(t, point);
    curve.getTangentAt(t, tangent);
    side.crossVectors(tangent, facing).normalize();
    const w = w0 + (w1 - w0) * Math.sqrt(t);
    for (let s = 0; s < 2; s += 1) {
      const k = i * 2 + s;
      const sign = s === 0 ? -0.5 : 0.5;
      position[k * 3] = point.x + side.x * w * sign;
      position[k * 3 + 1] = point.y + side.y * w * sign;
      position[k * 3 + 2] = point.z + side.z * w * sign;
      uv[k * 2] = s;
      uv[k * 2 + 1] = t * total;
    }
    if (i < segments) {
      const a = i * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setIndex(index);
  const material = new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime, uLength: { value: total } },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    vertexShader: /* glsl */`
      ${COMMON_VERTEX_PARS}
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      ${COMMON_FRAGMENT_PARS}
      uniform float uLength;
      varying vec2 vUv;
      void main() {
        float along = vUv.y;
        float flow = along * 0.3 - uTime * 2.2;
        float streak = fbm3(vec2(vUv.x * 11.0, flow));
        float fine = vnoise(vec2(vUv.x * 31.0, flow * 3.0));
        float t = along / max(uLength, 1e-3);
        float edgeNoise = vnoise(vec2(along * 0.8 - uTime * 2.0, vUv.x * 3.0)) * 0.12;
        float edge = smoothstep(0.0, 0.16 + edgeNoise, vUv.x) * smoothstep(1.0, 0.84 - edgeNoise, vUv.x);
        float alpha = edge * mix(0.55, 0.95, streak) * smoothstep(0.0, 0.02, t) * (1.0 - smoothstep(0.86, 1.0, t));
        // Clear blue-teal water with white streaks racing down, foaming at the lip and the foot.
        vec3 c = mix(${glsl('#2F8FD0')}, ${glsl('#7FD6F0')}, streak);
        c = mix(c, ${glsl('#F4FBFF')}, smoothstep(0.55, 0.8, streak * 0.75 + fine * 0.4));
        float foam = smoothstep(0.08, 0.0, t) + smoothstep(0.7, 1.0, t);
        c = mix(c, ${glsl('#FFFFFF')}, clamp(foam, 0.0, 1.0) * 0.7);
        float sheenBase = max(1.0 - abs(vUv.x - 0.5) * 2.0, 0.0);
        float sheen = sheenBase * sheenBase * 0.12;
        c += sheen;
        c = worldFog(c, vWPos);
        gl_FragColor = vec4(c, alpha * 0.92);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const ribbon = new Mesh(geometry, material);
  ribbon.renderOrder = 3;
  ribbon.frustumCulled = true;
  ribbon.name = `waterfall-ribbon-${key}`;
  object.add(ribbon);

  // Spray at the foot: soft billboards rising and fading on a loop.
  const foot = points[points.length - 1]!;
  const puffs = 18;
  const quad = new InstancedBufferGeometry();
  quad.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const offsets = new Float32Array(puffs * 4);
  const rng = makeRng(points.length * 31 + Math.round(foot.x * 7));
  for (let i = 0; i < puffs; i += 1) {
    offsets[i * 4] = (rng() - 0.5) * w1 * 2.2;
    offsets[i * 4 + 1] = rng();
    offsets[i * 4 + 2] = (rng() - 0.5) * 4.5;
    offsets[i * 4 + 3] = 1.6 + rng() * 2.2;
  }
  quad.setAttribute('offset', new InstancedBufferAttribute(offsets, 4));
  quad.instanceCount = puffs;
  const sprayMaterial = new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime, uFoot: { value: foot.clone() } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */`
      ${COMMON_VERTEX_PARS}
      uniform vec3 uFoot;
      attribute vec4 offset;
      varying vec2 vQuad;
      varying float vLife;
      void main() {
        float life = fract(uTime * 0.22 + offset.y);
        vLife = life;
        vQuad = position.xy;
        vec3 centre = uFoot + vec3(offset.x * (0.6 + life * 0.6), life * 4.5, offset.z - life * 1.5);
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float size = offset.w * (0.6 + life * 1.2);
        vec3 wp = centre + (right * position.x + up * position.y) * size;
        vWPos = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      ${COMMON_FRAGMENT_PARS}
      varying vec2 vQuad;
      varying float vLife;
      void main() {
        float d = length(vQuad);
        float a = (1.0 - smoothstep(0.0, 1.0, d)) * sin(vLife * 3.14159) * 0.42;
        vec3 c = worldFog(${glsl('#F6FAFF')} * 1.1, vWPos);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const spray = new Mesh(quad, sprayMaterial);
  spray.frustumCulled = false;
  spray.renderOrder = 4;
  spray.name = `waterfall-spray-${key}`;
  object.add(spray);
  return { object };
}

/** Width of the cliff waterfall at its lip and at its foot, metres. */
export const CLIFF_FALL_WIDTH = [4.2, 6.5] as const;
/** The pool under the cliff waterfall: centre x, z and radius, metres (matches the terrain's wet patch). */
export const POOL = { x: CLIFF.waterfallX, z: CLIFF.poolZ, radius: 4.6 } as const;

/** The cliff waterfall behind the first gong, hugging the face from the ridge top to the pool. */
export function cliffWaterfallPoints(world: World): Vector3[] {
  const x = CLIFF.waterfallX;
  const points: Vector3[] = [];
  const normal = { x: 0, y: 1, z: 0 };
  const zStart = CLIFF.zTop + 1.5;
  for (let k = 0; k <= 14; k += 1) {
    const t = k / 14;
    const z = zStart + (CLIFF.poolZ + 1 - zStart) * t;
    world.terrainNormal(x, z, normal);
    const y = world.terrainHeight(x, z);
    points.push(new Vector3(x + normal.x * 1.1, y + normal.y * 1.1 + 0.1, z + normal.z * 1.1 - 0.3));
  }
  return points;
}

export interface WaterView {
  readonly object: Group;
  setTier(tier: Tier): void;
}

export function createWater(world: World, tier: Tier): WaterView {
  const object = new Group();
  object.name = 'water';
  const high = seaGeometry(40, 112);
  const low = seaGeometry(28, 64);
  const highMaterial = seaMaterial(world.cloudY, 'high');
  const lowMaterial = seaMaterial(world.cloudY, 'low');
  const sea = new Mesh(tier === 'high' ? high : low, tier === 'high' ? highMaterial : lowMaterial);
  sea.frustumCulled = false;
  sea.name = 'cloud-sea';
  object.add(sea);

  const fall = buildWaterfall(cliffWaterfallPoints(world), CLIFF_FALL_WIDTH[0], CLIFF_FALL_WIDTH[1], new Vector3(0, 0.45, -1).normalize(), 'cliff');
  object.add(fall.object);

  return {
    object,
    setTier(next: Tier): void {
      sea.geometry = next === 'high' ? high : low;
      sea.material = next === 'high' ? highMaterial : lowMaterial;
    },
  };
}
