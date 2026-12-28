import { Color, IcosahedronGeometry, ShaderChunk, Vector2, Vector3, type BufferGeometry, type IUniform, type Material, type WebGLProgramParametersWithUniforms } from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Colours, the sun, and the shader plumbing every world material shares: one sky function,
 * one aerial-perspective fog that matches it, blue-violet shadows and baked sun visibility.
 * Colour rule: whackables are the only warm, saturated things; scenery stays green, teal and blue.
 */

/** Unit vector towards the sun. stage.ts aims the shadow-casting light along the same line. */
export const SUN_DIRECTION: readonly [number, number, number] = (() => {
  // Low in the sky, ahead-left from the ridge, behind-right of the spawn view: the cliff face is sunlit.
  const x = -0.5;
  const y = 0.37;
  const z = -0.79;
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length] as const;
})();

export const SUN = new Vector3(...SUN_DIRECTION);

export const PALETTE = {
  skyTop: '#2A6FDB',
  skyMid: '#86BDF2',
  skyHorizon: '#FFC98C',
  skyHorizonAway: '#BCD6F0',
  sun: '#FFE3B0',
  shadow: '#3B4A8C',
  haze: '#9DBDF2',
  grassLight: '#7ED348',
  grassDeep: '#2FA866',
  grassTeal: '#1E8C72',
  trunk: '#8A5A3B',
  path: '#E8D2A0',
  rockA: '#7D86C8',
  rockB: '#5E68AE',
  rockC: '#9AA0D8',
  cloudLit: '#FFE7BC',
  cloudShade: '#A49AE0',
  cloudInside: '#FFF1DC',
} as const;

/** Linear-space GLSL vec3 for a palette hex. */
export function glsl(hex: string): string {
  const c = new Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

export function linear(hex: string, scale = 1): Color {
  return new Color(hex).multiplyScalar(scale);
}

/** Uniforms shared by reference across every world material; updated once per frame. */
export const worldUniforms = {
  uTime: { value: 0 },
  uPlayer: { value: new Vector3() },
  /** Horizontal unit wind direction. */
  uWind: { value: new Vector2(0.82, 0.57) },
};

export const GLSL_NOISE = /* glsl */`
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
vec2 safeNormalise(vec2 v, vec2 fallback) {
  float lengthSq = dot(v, v);
  return lengthSq > 1e-8 ? v * inversesqrt(lengthSq) : fallback;
}
vec3 safeNormalise(vec3 v, vec3 fallback) {
  float lengthSq = dot(v, v);
  return lengthSq > 1e-8 ? v * inversesqrt(lengthSq) : fallback;
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm3(vec2 p) {
  float v = vnoise(p) * 0.55;
  v += vnoise(p * 2.03 + 17.1) * 0.3;
  v += vnoise(p * 4.11 + 41.7) * 0.15;
  return v;
}
float vnoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n = i.x + i.y * 57.0 + i.z * 113.0;
  float a = mix(hash11(n), hash11(n + 1.0), u.x);
  float b = mix(hash11(n + 57.0), hash11(n + 58.0), u.x);
  float c = mix(hash11(n + 113.0), hash11(n + 114.0), u.x);
  float d = mix(hash11(n + 170.0), hash11(n + 171.0), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);
}
`;

const sun = `vec3(${SUN_DIRECTION.map(v => v.toFixed(5)).join(', ')})`;

export const GLSL_SKY = /* glsl */`
#define SUN_DIR ${sun}
vec3 skyColour(vec3 dir) {
  float y = dir.y;
  float s = dot(dir, SUN_DIR);
  // Azimuthal closeness to the sun, ignoring height, so the warm band hugs the horizon.
  vec2 hz = safeNormalise(dir.xz, vec2(0.0, 1.0));
  float az = dot(hz, safeNormalise(SUN_DIR.xz, vec2(0.0, -1.0)));
  float towards = smoothstep(-0.2, 1.0, az);
  vec3 horizon = mix(${glsl(PALETTE.skyHorizonAway)}, mix(${glsl('#FFE0B0')}, ${glsl(PALETTE.skyHorizon)}, towards), smoothstep(0.0, 1.0, towards));
  float band = 0.1 + 0.16 * towards * towards;
  vec3 c = mix(horizon, ${glsl(PALETTE.skyMid)}, smoothstep(-0.01, band, y));
  c = mix(c, ${glsl(PALETTE.skyTop)} * 0.92, smoothstep(0.12, 0.8, y));
  c = mix(c, ${glsl(PALETTE.cloudInside)} * 0.92, smoothstep(0.0, -0.1, y));
  float g = max(s, 0.0);
  c += ${glsl('#FFB870')} * pow(g, 5.0) * 0.28 + ${glsl(PALETTE.sun)} * pow(g, 32.0) * 0.5;
  return c;
}
`;

/** Shared aerial perspective, applied before tone mapping so it matches the sky dome exactly. */
export const GLSL_FOG = /* glsl */`
#define CLOUD_Y -18.0
/** How much of an additive glow survives the haze at this point. */
float fogKeep(vec3 wp) {
  float dist = length(wp - cameraPosition);
  return exp(-pow(max(dist - 28.0, 0.0) / 330.0, 1.35));
}
vec3 worldFog(vec3 col, vec3 wp, float scale) {
  vec3 d = wp - cameraPosition;
  float dist = length(d) * scale;
  vec3 dir = d / max(dist, 1e-3);
  float f = 1.0 - exp(-pow(max(dist - 28.0, 0.0) / 330.0, 1.35));
  float low = smoothstep(CLOUD_Y + 26.0, CLOUD_Y - 2.0, wp.y);
  f = clamp(f * (1.0 + low * 0.7), 0.0, 1.0);
  vec3 h = skyColour(safeNormalise(vec3(dir.x, clamp(dir.y, 0.0, 0.05), dir.z), vec3(0.0, 0.0, 1.0)));
  vec3 haze = mix(${glsl(PALETTE.haze)}, h, smoothstep(0.4, 1.0, f));
  col = mix(col, haze, f);
  float under = smoothstep(CLOUD_Y + 1.5, CLOUD_Y - 3.0, cameraPosition.y);
  col = mix(col, ${glsl(PALETTE.cloudInside)}, under * (1.0 - exp(-dist / 7.0)));
  return col;
}
vec3 worldFog(vec3 col, vec3 wp) { return worldFog(col, wp, 1.0); }
`;

const SHADOW_LINE = /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \]([^;]*);/;

const makeLightsBegin = (sampleShadowMap: boolean): string => {
  const chunk = ShaderChunk.lights_fragment_begin;
  if (!SHADOW_LINE.test(chunk)) throw new Error('three shadow chunk changed: update palette.ts');
  return chunk.replace(SHADOW_LINE, (_match, rest: string) => sampleShadowMap
    ? `float wShadowHere = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]${rest};\n` +
      'directLight.color *= wShadowHere;\nwShadow = min(wShadow, wShadowHere);'
    : 'float wShadowHere = 1.0;\ndirectLight.color *= wShadowHere;\nwShadow = min(wShadow, wShadowHere);');
};

const LIGHTS_BEGIN = makeLightsBegin(true);
const LIGHTS_BEGIN_NO_SHADOW = makeLightsBegin(false);

/**
 * Shadowed light leans blue-violet instead of grey: the sky fill is cooled and a little of the
 * shadow colour is added, scaled by how bright the surface is so dark things never go muddy.
 */
const LIGHT_POST = /* glsl */`
{
  #if NUM_DIR_LIGHTS > 0
    float wNdl = dot(normal, directionalLights[0].direction);
  #else
    float wNdl = 1.0;
  #endif
  float wLit = wShadow * wSunVis * smoothstep(-0.05, 0.4, wNdl);
  reflectedLight.directDiffuse *= wSunVis;
  reflectedLight.directSpecular *= wSunVis;
  float wDark = 1.0 - wLit;
  reflectedLight.indirectDiffuse *= wAO * mix(vec3(1.0), vec3(0.9, 0.95, 1.1), wDark);
  float wLuma = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
  reflectedLight.indirectDiffuse += ${glsl(PALETTE.shadow)} * wDark * wAO * (0.08 + 0.35 * wLuma);
}
`;

export interface PatchOptions {
  /** Unique per shader variant, for three's program cache. */
  key: string;
  uniforms?: Record<string, IUniform>;
  vertexPars?: string;
  /** Runs after beginnormal_vertex: may set objectNormal and declare locals for later. */
  vertexNormal?: string;
  /** Runs after begin_vertex: may change transformed (object space). */
  vertex?: string;
  /** Runs after the world position vWPos is known. */
  vertexEnd?: string;
  fragmentPars?: string;
  /** After color_fragment: may change diffuseColor. */
  colour?: string;
  /** After normal_fragment_maps: may change normal (view space), wSunVis and wAO. */
  normal?: string;
  /** After lights: may change reflectedLight. */
  light?: string;
  /** Before fog: may change outgoingLight. */
  end?: string;
  /** Skip real-time shadow-map reads. Used by low-tier vegetation. */
  shadowMap?: boolean;
  /** Skip the shared fog (for things that carry their own). */
  noFog?: boolean;
  /** Below 1, the haze thickens more slowly with distance (distant landmarks). */
  fogScale?: number;
}

/** Wraps a three material so it uses the world's sky fog, shadow tint and any extra snippets. */
export function patchMaterial<T extends Material>(material: T, options: PatchOptions): T {
  (material as Material & { fog?: boolean }).fog = false;
  material.userData.warmTextures = Object.values(options.uniforms ?? {}).map(uniform => uniform.value);
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, worldUniforms, options.uniforms ?? {});
    let vs = shader.vertexShader;
    let fs = shader.fragmentShader;
    vs = vs.replace('#include <common>', `#include <common>
uniform float uTime;
uniform vec3 uPlayer;
uniform vec2 uWind;
varying vec3 vWPos;
${GLSL_NOISE}
${options.vertexPars ?? ''}`);
    if (options.vertexNormal) vs = vs.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${options.vertexNormal}`);
    if (options.vertex) vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>\n${options.vertex}`);
    vs = vs.replace('#include <project_vertex>', `#include <project_vertex>
{
  vec4 wPos4 = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    wPos4 = instanceMatrix * wPos4;
  #endif
  vWPos = (modelMatrix * wPos4).xyz;
}
${options.vertexEnd ?? ''}`);
    fs = fs.replace('#include <common>', `#include <common>
uniform float uTime;
uniform vec3 uPlayer;
uniform vec2 uWind;
varying vec3 vWPos;
float wShadow = 1.0;
float wSunVis = 1.0;
float wAO = 1.0;
${GLSL_NOISE}
${GLSL_SKY}
${GLSL_FOG}
${options.fragmentPars ?? ''}`);
    if (options.colour) fs = fs.replace('#include <color_fragment>', `#include <color_fragment>\n${options.colour}`);
    if (options.normal) fs = fs.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${options.normal}`);
    fs = fs.replace('#include <lights_fragment_begin>', options.shadowMap === false ? LIGHTS_BEGIN_NO_SHADOW : LIGHTS_BEGIN);
    fs = fs.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${LIGHT_POST}\n${options.light ?? ''}`);
    fs = fs.replace('#include <opaque_fragment>', `${options.end ?? ''}
${options.noFog ? '' : `outgoingLight = worldFog(outgoingLight, vWPos, ${(options.fogScale ?? 1).toFixed(3)});`}
#include <opaque_fragment>`);
    shader.vertexShader = vs;
    shader.fragmentShader = fs;
  };
  material.customProgramCacheKey = () => options.key;
  return material;
}

/** Ease out with an overshoot: the bouncy pop used for regrowth and squash recovery. */
export function easeOutBack(t: number): number {
  const c = 1.9;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

/** An indexed icosphere, so deforming it and recomputing normals stays smooth. */
export function icosphere(radius: number, detail: number): BufferGeometry {
  const source = new IcosahedronGeometry(radius, detail);
  source.deleteAttribute('normal');
  source.deleteAttribute('uv');
  const geometry = mergeVertices(source);
  geometry.computeVertexNormals();
  return geometry;
}
