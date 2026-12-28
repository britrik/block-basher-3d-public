import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeRng } from '../../core/math';
import type { World } from '../../sim/types';
import type { View } from '../view';
import { GLSL_FOG, GLSL_NOISE, GLSL_SKY, glsl, worldUniforms } from './palette';

/**
 * Columns of rising air: thin spiralling streaks that face the camera, a faint volume haze, and
 * leaves and motes riding up. Alpha blended and capped, so they never glare or read as tubes.
 */

const PARS = /* glsl */`
uniform float uTime;
varying vec3 vWPos;
${GLSL_NOISE}
`;
const FRAGMENT_PARS = `${PARS}\n${GLSL_SKY}\n${GLSL_FOG}`;

function streakGeometry(world: World): BufferGeometry {
  const positions: number[] = [];
  const tangents: number[] = [];
  const params: number[] = [];
  const index: number[] = [];
  const rng = makeRng(31);
  for (const u of world.updrafts) {
    const height = u.topY - u.baseY;
    const ribbons = 5;
    for (let r = 0; r < ribbons; r += 1) {
      const phase = r / ribbons * Math.PI * 2 + rng() * 0.6;
      const turnsPerMetre = 1 / (16 + rng() * 8);
      const radius = u.radius * (0.55 + rng() * 0.35);
      const seed = rng();
      const steps = Math.max(24, Math.ceil(height / 1.1));
      const base = positions.length / 3;
      for (let k = 0; k <= steps; k += 1) {
        const v = k / steps;
        const y = v * height;
        const a = phase + y * turnsPerMetre * Math.PI * 2;
        const rr = radius * (0.85 + 0.15 * Math.sin(y * 0.2 + seed * 6));
        const x = u.x + Math.cos(a) * rr;
        const z = u.z + Math.sin(a) * rr;
        const da = turnsPerMetre * Math.PI * 2;
        const tx = -Math.sin(a) * rr * da;
        const tz = Math.cos(a) * rr * da;
        for (const side of [-1, 1]) {
          positions.push(x, u.baseY + y, z);
          tangents.push(tx, 1, tz);
          params.push(side, v, seed, height);
        }
      }
      for (let k = 0; k < steps; k += 1) {
        const p = base + k * 2;
        index.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('tangent3', new BufferAttribute(new Float32Array(tangents), 3));
  geometry.setAttribute('params', new BufferAttribute(new Float32Array(params), 4));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** Soft colour shared by every updraft layer: pale mint warmed by the low sun. */
const AIR = glsl('#D8F5DC');
const AIR_WARM = glsl('#FFE9B8');
/** Nothing in an updraft is ever more opaque than this. */
const MAX_ALPHA = 0.55;

/** Fades layers out as the camera enters a column, so it never fills the frame. */
const NEAR_FADE = /* glsl */`
float nearFade(vec3 wp) {
  return smoothstep(2.5, 9.0, length(wp - cameraPosition));
}
`;

function streakMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    vertexShader: /* glsl */`
      ${PARS}
      attribute vec3 tangent3;
      attribute vec4 params;
      varying vec2 vRibbon;
      varying float vSeed;
      varying float vHeight;
      void main() {
        vec3 tangent = safeNormalise(tangent3, vec3(0.0, 1.0, 0.0));
        vec3 toCam = safeNormalise(cameraPosition - position, vec3(0.0, 0.0, 1.0));
        vec3 fallbackAxis = abs(tangent.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 fallbackSide = safeNormalise(cross(tangent, fallbackAxis), vec3(1.0, 0.0, 0.0));
        vec3 side = safeNormalise(cross(tangent, toCam), fallbackSide);
        float dist = length(cameraPosition - position);
        // Thin up close, a little wider far away so the column still reads from a hundred metres.
        float width = min(0.16 + dist * 0.008, 1.3);
        vec3 wp = position + side * params.x * width;
        vWPos = wp;
        vRibbon = vec2(params.x, params.y);
        vSeed = params.z;
        vHeight = params.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      ${FRAGMENT_PARS}
      ${NEAR_FADE}
      varying vec2 vRibbon;
      varying float vSeed;
      varying float vHeight;
      void main() {
        float metres = vRibbon.y * vHeight;
        float dash = fract(metres / 9.0 - uTime * 0.55 + vSeed * 3.0);
        float streak = smoothstep(0.0, 0.3, dash) * (1.0 - smoothstep(0.45, 1.0, dash));
        float across = 1.0 - vRibbon.x * vRibbon.x;
        float ends = smoothstep(0.0, 0.16, vRibbon.y) * (1.0 - smoothstep(0.7, 1.0, vRibbon.y));
        float breakup = 0.45 + 0.55 * smoothstep(0.2, 0.65, vnoise(vec2(metres * 0.12 - uTime * 0.3, vSeed * 17.0)));
        float far = 0.8 + 0.2 * pow(max(fogKeep(vWPos), 0.0), 0.3);
        float a = streak * across * ends * breakup * far * nearFade(vWPos) * ${MAX_ALPHA.toFixed(3)};
        vec3 c = mix(${AIR}, ${AIR_WARM}, 0.35 + 0.35 * vRibbon.y) * 1.08;
        c = worldFog(c, vWPos, 0.6);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function glowColumns(world: World): Mesh {
  const parts: BufferGeometry[] = [];
  for (const u of world.updrafts) {
    const height = u.topY - u.baseY;
    const cylinder = new CylinderGeometry(u.radius * 0.9, u.radius * 1.15, height, 28, 1, true);
    cylinder.translate(u.x, u.baseY + height / 2, u.z);
    const along = new Float32Array(cylinder.getAttribute('position').count);
    const position = cylinder.getAttribute('position');
    for (let i = 0; i < along.length; i += 1) along[i] = (position.getY(i) - u.baseY) / height;
    cylinder.setAttribute('along', new BufferAttribute(along, 1));
    cylinder.deleteAttribute('uv');
    parts.push(cylinder);
  }
  const material = new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    vertexShader: /* glsl */`
      ${PARS}
      attribute float along;
      varying vec3 vN;
      varying float vAlong;
      void main() {
        vN = normal;
        vAlong = along;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      ${FRAGMENT_PARS}
      ${NEAR_FADE}
      varying vec3 vN;
      varying float vAlong;
      void main() {
        vec3 v = safeNormalise(cameraPosition - vWPos, vec3(0.0, 0.0, 1.0));
        // Densest where the eye looks through the most air: soft in the middle, gone at the edges.
        float through = pow(abs(dot(safeNormalise(vN, vec3(0.0, 1.0, 0.0)), v)), 2.0);
        float shimmer = 0.6 + 0.4 * vnoise(vec2(atan(vN.z, vN.x) * 3.0, vAlong * 10.0 - uTime * 0.5));
        float ends = smoothstep(0.0, 0.2, vAlong) * (1.0 - smoothstep(0.6, 1.0, vAlong));
        float a = through * shimmer * ends * 0.24 * nearFade(vWPos);
        vec3 c = worldFog(mix(${AIR}, ${AIR_WARM}, 0.4), vWPos, 0.6);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new Mesh(mergeGeometries(parts)!, material);
  mesh.name = 'updraft-glow';
  mesh.renderOrder = 5;
  return mesh;
}

function risingMotes(world: World): Mesh {
  const perColumn = 60;
  const total = perColumn * world.updrafts.length;
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const column = new Float32Array(total * 4);
  const seeds = new Float32Array(total * 4);
  const rng = makeRng(33);
  world.updrafts.forEach((u, c) => {
    for (let i = 0; i < perColumn; i += 1) {
      const k = c * perColumn + i;
      column.set([u.x, u.baseY, u.z, u.topY - u.baseY], k * 4);
      seeds.set([rng(), rng(), rng(), u.radius], k * 4);
    }
  });
  geometry.setAttribute('column', new InstancedBufferAttribute(column, 4));
  geometry.setAttribute('seeds', new InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = total;
  const material = new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */`
      ${PARS}
      attribute vec4 column;
      attribute vec4 seeds;
      varying vec2 vQuad;
      varying float vLife;
      void main() {
        float life = fract(uTime * (0.025 + seeds.y * 0.02) * (30.0 / max(column.w, 1e-3)) + seeds.x);
        float y = life * column.w;
        float a = seeds.x * 6.2831 + y * 0.22 + uTime * 0.35;
        float r = seeds.w * (0.15 + 0.85 * seeds.z);
        vec3 centre = vec3(column.x + cos(a) * r, column.y + y, column.z + sin(a) * r);
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float dist = length(cameraPosition - centre);
        float size = (0.06 + dist * 0.0022) * (0.7 + seeds.z * 0.6);
        vec3 wp = centre + (right * position.x + up * position.y) * size;
        vWPos = wp;
        vQuad = position.xy;
        vLife = life;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      ${FRAGMENT_PARS}
      ${NEAR_FADE}
      varying vec2 vQuad;
      varying float vLife;
      void main() {
        float d = length(vQuad);
        float ends = smoothstep(0.0, 0.12, vLife) * (1.0 - smoothstep(0.75, 1.0, vLife));
        float a = (1.0 - smoothstep(0.0, 1.0, d)) * ends * ${MAX_ALPHA.toFixed(3)} * nearFade(vWPos);
        vec3 c = worldFog(${AIR_WARM} * 1.05, vWPos, 0.6);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.name = 'updraft-motes';
  return mesh;
}

function risingLeaves(world: World): Mesh {
  const perColumn = 26;
  const total = perColumn * world.updrafts.length;
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const column = new Float32Array(total * 4);
  const seeds = new Float32Array(total * 4);
  const rng = makeRng(32);
  world.updrafts.forEach((u, c) => {
    for (let i = 0; i < perColumn; i += 1) {
      const k = c * perColumn + i;
      column.set([u.x, u.baseY, u.z, u.topY - u.baseY], k * 4);
      seeds.set([rng(), rng(), rng(), u.radius], k * 4);
    }
  });
  geometry.setAttribute('column', new InstancedBufferAttribute(column, 4));
  geometry.setAttribute('seeds', new InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = total;
  const material = new ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime },
    side: DoubleSide,
    vertexShader: /* glsl */`
      ${PARS}
      attribute vec4 column;
      attribute vec4 seeds;
      varying vec2 vLeaf;
      varying float vTint;
      varying float vLight;
      void main() {
        float life = fract(uTime * (0.03 + seeds.y * 0.02) * (30.0 / max(column.w, 1e-3)) + seeds.x);
        float y = life * column.w;
        float a = seeds.x * 6.2831 + y * 0.3 + uTime * 0.8;
        float r = seeds.w * (0.25 + 0.7 * seeds.z);
        vec3 centre = vec3(column.x + cos(a) * r, column.y + y, column.z + sin(a) * r);
        float size = min(0.45 + length(cameraPosition - centre) * 0.008, 1.1) * smoothstep(0.0, 0.06, life) * (1.0 - smoothstep(0.88, 1.0, life));
        float spin = uTime * (1.5 + seeds.z * 2.0) + seeds.y * 6.28;
        vec3 p = vec3(position.x, position.y - 0.5, 0.0) * size;
        float cs = cos(spin), sn = sin(spin);
        p = vec3(p.x * cs, p.y, p.x * sn);
        float tilt = sin(spin * 0.7) * 0.9;
        p = vec3(p.x, p.y * cos(tilt) - p.z * sin(tilt), p.y * sin(tilt) + p.z * cos(tilt));
        vec3 wp = centre + p;
        vWPos = wp;
        vLeaf = position.xy;
        vTint = seeds.z;
        vLight = 0.75 + 0.25 * sin(spin * 1.3);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      ${FRAGMENT_PARS}
      varying vec2 vLeaf;
      varying float vTint;
      varying float vLight;
      void main() {
        vec2 q = vec2(vLeaf.x * 2.0, vLeaf.y);
        float w = sin(q.y * 3.14159) * 0.85;
        if (abs(q.x) > w) discard;
        vec3 c = mix(${glsl('#3DBA6A')}, ${glsl('#7FD8A8')}, vTint);
        c = mix(c, ${glsl('#2FA8A0')}, step(0.7, vTint));
        c *= vLight * 1.2;
        c = worldFog(c, vWPos);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = 'updraft-leaves';
  return mesh;
}

export function createUpdrafts(world: World): View {
  const object = new Group();
  object.name = 'updrafts';
  const streaks = new Mesh(streakGeometry(world), streakMaterial());
  streaks.name = 'updraft-streaks';
  streaks.renderOrder = 6;
  object.add(streaks, glowColumns(world), risingLeaves(world), risingMotes(world));
  return { object, update: () => undefined };
}
