import {
  BackSide,
  BufferAttribute,
  DataTexture,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  Quaternion,
  RGBAFormat,
  ShaderMaterial,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
} from 'three';
import { clamp, makeRng, valueNoise2 } from '../../core/math';
import type { FrameContext, View } from '../view';
import { islandGeometry, islandMaterial } from './islands';
import { GLSL_NOISE, GLSL_SKY, glsl, PALETTE, SUN_DIRECTION, worldUniforms } from './palette';

const DOME_RADIUS = 840;

function domeMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: { uTime: worldUniforms.uTime },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec3 vDir;
      ${GLSL_NOISE}
      ${GLSL_SKY}
      void main() {
        vec3 dir = safeNormalise(vDir, vec3(0.0, 1.0, 0.0));
        vec3 c = skyColour(dir);
        float s = dot(dir, SUN_DIR);
        // A big soft sun: bright core, warm corona, wide glow.
        float disc = smoothstep(0.99895, 0.99935, s);
        c += ${glsl('#FFF4D6')} * 0.9 * pow(max(s, 0.0), 1400.0);
        c = mix(c, ${glsl('#FFF6E2')} * 3.2, disc);
        c += ${glsl(PALETTE.sun)} * pow(max(s, 0.0), 220.0) * 0.6;
        // Faint high streaks of cirrus, swept along the wind.
        if (dir.y > 0.05) {
          vec2 q = dir.xz / (dir.y + 0.25);
          float streak = fbm3(vec2(q.x * 2.2 + q.y * 0.6, q.y * 7.0) + uTime * 0.004);
          float band = smoothstep(0.58, 0.85, streak) * smoothstep(0.05, 0.3, dir.y) * (1.0 - smoothstep(0.55, 0.9, dir.y));
          c = mix(c, ${glsl('#FFF1E0')}, band * 0.22);
        }
        // Dither away banding in the long gradients.
        c += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Width-to-height ratio of each atlas cell's cloud: three broad cumulus and one tower. */
const CLOUD_ASPECT = [2, 2, 2, 1.4] as const;

/**
 * Four cumulus shapes in a 512 atlas, each a heap of spheres seen from the front: R and G hold the
 * surface normal (x right, y up), B how thin the cloud is there (silver lining), A coverage.
 */
function cloudAtlas(): DataTexture {
  const size = 512;
  const cell = 256;
  const data = new Uint8Array(size * size * 4);
  const rng = makeRng(99);
  for (let v = 0; v < 4; v += 1) {
    const aspect = CLOUD_ASPECT[v]!;
    const base = 0.1;
    const spheres: Array<{ x: number; y: number; z: number; r: number }> = [];
    const tower = v === 3;
    const big = tower ? 3 : 3 + Math.floor(rng() * 2);
    for (let i = 0; i < big; i += 1) {
      const t = big === 1 ? 0.5 : i / (big - 1);
      const hump = 1 - Math.abs(t - 0.5) * 1.4;
      const r = (tower ? 0.26 : 0.2) + 0.14 * hump * (0.7 + rng() * 0.5);
      const x = aspect * (0.2 + 0.6 * t + (rng() - 0.5) * 0.05);
      spheres.push({ x, y: base + r * 0.6, z: rng() * 0.05, r });
    }
    if (tower) spheres.push({ x: aspect * 0.5, y: 0.55, z: 0.05, r: 0.24 }, { x: aspect * 0.46, y: 0.74, z: 0.08, r: 0.16 });
    // Cauliflower: smaller puffs heaped on the upper surfaces.
    const parents = spheres.length;
    for (let i = 0; i < (tower ? 14 : 12); i += 1) {
      const p = spheres[Math.floor(rng() * parents)]!;
      const a = Math.PI * (0.12 + rng() * 0.76);
      const r = p.r * (0.3 + rng() * 0.25);
      spheres.push({ x: p.x + Math.cos(a) * p.r * 0.85, y: p.y + Math.sin(a) * p.r * 0.85, z: p.z + 0.04 + rng() * 0.05, r });
    }
    // Shrink any heap that would spill out of its cell, or the cell would cut it off in a straight line.
    const margin = 0.04;
    let left = Infinity;
    let right = -Infinity;
    let top = 0;
    for (const s of spheres) {
      left = Math.min(left, s.x - s.r * 1.1);
      right = Math.max(right, s.x + s.r * 1.1);
      top = Math.max(top, s.y + s.r * 1.1);
    }
    const fit = Math.min(1, (aspect - margin * 2) / (right - left), (1 - margin - base) / (top - base));
    const middle = (left + right) / 2;
    for (const s of spheres) {
      s.x = aspect / 2 + (s.x - middle) * fit;
      s.y = base + (s.y - base) * fit;
      s.z *= fit;
      s.r *= fit;
    }
    const ox = (v % 2) * cell;
    const oy = Math.floor(v / 2) * cell;
    for (let y = 0; y < cell; y += 1) {
      for (let x = 0; x < cell; x += 1) {
        const px = (x + 0.5) / cell * aspect;
        const py = (y + 0.5) / cell;
        let front = -1;
        let nx = 0;
        let ny = 0;
        let depth = -1;
        for (const s of spheres) {
          const dx = px - s.x;
          const dy = py - s.y;
          // Billowy rims: each sphere's edge is nibbled by noise.
          const wobble = 1 + 0.08 * valueNoise2(Math.atan2(dy, dx) * 2.5 + s.x * 9, s.y * 7, 11);
          const r = s.r * wobble;
          const d2 = dx * dx + dy * dy;
          const inside = r - Math.sqrt(d2);
          if (inside > depth) depth = inside;
          if (d2 >= r * r) continue;
          const z = s.z + Math.sqrt(r * r - d2);
          if (z > front) {
            front = z;
            nx = dx / r;
            ny = dy / r;
          }
        }
        const fbm = valueNoise2(px * 14, py * 14, 3) * 0.012 + valueNoise2(px * 37, py * 37, 4) * 0.005;
        let alpha = clamp((depth + fbm + 0.004) / 0.022, 0, 1);
        // A flat, softly frayed base.
        alpha *= clamp((py - base + 0.02 + valueNoise2(px * 8, 2, 8) * 0.015) / 0.05, 0, 1);
        if (py < base + 0.05) ny = ny * 0.4 - 0.3;
        const thin = 1 - clamp(depth / 0.09, 0, 1);
        const i = ((oy + y) * size + ox + x) * 4;
        const l = Math.hypot(nx, ny);
        if (l > 0.98) { nx *= 0.98 / l; ny *= 0.98 / l; }
        data[i] = Math.round((nx * 0.5 + 0.5) * 255);
        data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        data[i + 2] = Math.round(thin * 255);
        data[i + 3] = Math.round(alpha * 255);
      }
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function cumulus(): Mesh {
  const rng = makeRng(321);
  const items: Array<[number, number, number, number, number, number, number]> = [];
  const [sx, , sz] = SUN_DIRECTION;
  const sunAz = Math.atan2(sx, sz);
  const push = (az: number, dist: number, y: number, w: number, kind: number, seed: number): void => {
    items.push([Math.sin(az) * dist, y, Math.cos(az) * dist, w, w / CLOUD_ASPECT[kind]!, kind, seed]);
  };
  // A bank right round the horizon, standing on the cloud sea.
  for (let i = 0; i < 22; i += 1) {
    const az = (i + rng() * 0.7) / 22 * Math.PI * 2;
    push(az, 560 + rng() * 160, -34 + rng() * 14, 190 + rng() * 150, Math.floor(rng() * 3), rng());
  }
  // Big towers framing the ridge from the spawn meadow, and two catching the sun.
  push(-0.25, 640, -30, 300, 3, 0.2);
  push(0.42, 610, -32, 260, 3, 0.7);
  push(sunAz + 0.62, 600, -28, 280, 3, 0.4);
  push(sunAz - 0.7, 640, -30, 340, 1, 0.9);
  // Smaller, higher drifters.
  for (let i = 0; i < 10; i += 1) {
    push(rng() * Math.PI * 2, 380 + rng() * 160, 60 + rng() * 70, 70 + rng() * 60, Math.floor(rng() * 3), rng());
  }
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const centre = new Float32Array(items.length * 3);
  const shape = new Float32Array(items.length * 4);
  items.forEach((item, i) => {
    centre.set([item[0], item[1], item[2]], i * 3);
    shape.set([item[3], item[4], item[5], item[6]], i * 4);
  });
  geometry.setAttribute('centre', new InstancedBufferAttribute(centre, 3));
  geometry.setAttribute('shape', new InstancedBufferAttribute(shape, 4));
  geometry.instanceCount = items.length;
  const material = new ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    uniforms: { uAtlas: { value: cloudAtlas() }, uTime: worldUniforms.uTime },
    vertexShader: /* glsl */`
      attribute vec3 centre;
      attribute vec4 shape;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWPos;
      varying vec3 vRight;
      varying vec3 vFwd;
      varying vec3 vSky;
      ${GLSL_NOISE}
      ${GLSL_SKY}
      void main() {
        vec3 c = centre;
        c.x += sin(uTime * 0.01 + shape.w * 6.28) * 8.0;
        vec3 toCam = cameraPosition - c;
        toCam.y = 0.0;
        vec3 fwd = safeNormalise(toCam, vec3(0.0, 0.0, 1.0));
        float flip = shape.w > 0.5 ? -1.0 : 1.0;
        vec3 right = vec3(fwd.z, 0.0, -fwd.x) * flip;
        vec3 wp = c + right * position.x * shape.x + vec3(0.0, position.y * shape.y, 0.0);
        float cellX = mod(shape.z, 2.0);
        float cellY = floor(shape.z / 2.0);
        vUv = (vec2(position.x + 0.5, position.y) + vec2(cellX, cellY)) * 0.5;
        vWPos = wp;
        vRight = right;
        vFwd = fwd;
        vec3 viewToCloud = safeNormalise(wp - cameraPosition, vec3(0.0, 0.0, 1.0));
        vSky = skyColour(safeNormalise(vec3(viewToCloud.x, max(viewToCloud.y, 0.0) * 0.6, viewToCloud.z), vec3(0.0, 0.0, 1.0)));
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform sampler2D uAtlas;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWPos;
      varying vec3 vRight;
      varying vec3 vFwd;
      varying vec3 vSky;
      ${GLSL_NOISE}
      ${GLSL_SKY}
      void main() {
        vec4 t = texture2D(uAtlas, vUv);
        vec2 nxy = t.rg * 2.0 - 1.0;
        vec3 n = vec3(nxy, sqrt(max(0.0, 1.0 - dot(nxy, nxy))));
        // The sun in the billboard's frame: x right, y up, z towards the camera.
        vec3 L = vec3(dot(SUN_DIR, vRight), SUN_DIR.y, dot(SUN_DIR, vFwd));
        float diffuse = clamp(dot(n, L) * 0.75 + 0.35, 0.0, 1.0);
        vec3 v = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
        float towards = pow(max(dot(v, SUN_DIR), 0.0), 2.0);
        vec3 shade = mix(${glsl('#A6B8E4')}, ${glsl('#D2B6D6')}, 0.3 + 0.5 * towards);
        vec3 lit = mix(${glsl('#FFF8EE')}, ${glsl('#FFE0B0')}, 0.35 + 0.5 * towards) * 1.12;
        vec3 c = mix(shade, lit, smoothstep(0.1, 0.95, diffuse));
        // Skylight on the upper domes, so the heaps read white on top and soft blue beneath.
        c = mix(c, ${glsl('#FFFBF4')}, smoothstep(0.2, 0.9, n.y) * 0.35);
        // Gold rims where the edge turns to the sun; silver lining on thin edges when backlit.
        float rim = pow(max(1.0 - n.z, 0.0), 1.5) * max(dot(safeNormalise(nxy, vec2(1.0, 0.0)), safeNormalise(L.xy, vec2(1.0, 0.0))), 0.0);
        c += ${glsl('#FFC46E')} * rim * (0.75 + 0.9 * towards);
        c += ${glsl('#FFD9A0')} * t.b * max(-L.z, 0.0) * (0.4 + towards * 1.4);
        // Distance haze: far banks melt into the horizon.
        vec3 sky = vSky;
        float far = smoothstep(420.0, 780.0, length(vWPos.xz));
        c = mix(c, sky, 0.06 + far * 0.26);
        float alpha = t.a * 0.97;
        gl_FragColor = vec4(c, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor.rgb *= gl_FragColor.a;
      }
    `,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -5;
  mesh.name = 'cumulus';
  return mesh;
}

const ISLET_SHAPES = { high: islandGeometry(1, 1.1, 4.2, 20, 11, 0.12), low: islandGeometry(1, 1.1, 4.2, 14, 8, 0.12) };

function distantIslets(): InstancedMesh {
  const geometry = ISLET_SHAPES.high;
  const material = islandMaterial('world-islets', 0.55);
  const rng = makeRng(808);
  const spots: Array<[number, number, number, number]> = [
    [-0.6, 300, 30, 18], [0.35, 380, 66, 24], [1.4, 330, 16, 14], [2.1, 420, 48, 28],
    [2.9, 290, 36, 12], [3.6, 360, 10, 20], [4.4, 460, 84, 32], [5.3, 320, 54, 16],
  ];
  const mesh = new InstancedMesh(geometry, material, spots.length);
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  spots.forEach(([az, dist, y, r], i) => {
    q.setFromAxisAngle(up, rng() * 6.28);
    matrix.compose(new Vector3(Math.sin(az) * dist, y, Math.cos(az) * dist), q, new Vector3(r, r * (0.75 + rng() * 0.35), r));
    mesh.setMatrixAt(i, matrix);
  });
  mesh.computeBoundingSphere();
  mesh.name = 'distant-islets';
  return mesh;
}

export function createSky(): View {
  const object = new Group();
  object.name = 'sky';
  const dome = new Mesh(new SphereGeometry(DOME_RADIUS, 40, 20), domeMaterial());
  dome.frustumCulled = false;
  dome.renderOrder = 50;
  dome.name = 'sky-dome';
  const islets = distantIslets();
  object.add(dome, cumulus(), islets);
  return {
    object,
    update(frame: FrameContext): void {
      dome.position.copy(frame.camera.position);
      islets.geometry = ISLET_SHAPES[frame.tier];
    },
  };
}

