import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  MeshStandardMaterial,
  Uint16BufferAttribute,
  Vector3,
  type DataTexture,
} from 'three';
import { FACE_GLSL, liftShadow, WARM_GLSL } from './model';

const RIM = new Color('#FFE3B0');

export const MAX_SHELLS = 12;
export const LOW_SHELLS = 3;

/** Stacks `count` copies of the fur-bearing surface, each tagged with its shell number 1..count. */
export function buildShellGeometry(src: BufferGeometry, count = MAX_SHELLS): { geometry: BufferGeometry; indicesPerShell: number } {
  const names = ['position', 'normal', 'color', 'aFur', 'aFace', 'skinIndex', 'skinWeight'];
  const vCount = src.getAttribute('position').count;
  const index = src.getIndex()!;
  const g = new BufferGeometry();
  for (const name of names) {
    const a = src.getAttribute(name);
    const out = new (a.array.constructor as Float32ArrayConstructor)(a.array.length * count);
    for (let k = 0; k < count; k++) out.set(a.array as Float32Array, k * a.array.length);
    if (name === 'skinIndex') g.setAttribute(name, new Uint16BufferAttribute(out, a.itemSize));
    else g.setAttribute(name, new Float32BufferAttribute(out, a.itemSize));
  }
  const shell = new Float32Array(vCount * count);
  for (let k = 0; k < count; k++) shell.fill(k + 1, k * vCount, (k + 1) * vCount);
  g.setAttribute('aShell', new Float32BufferAttribute(shell, 1));
  const idx = new Uint32Array(index.count * count);
  for (let k = 0; k < count; k++) {
    for (let i = 0; i < index.count; i++) idx[k * index.count + i] = index.getX(i) + k * vCount;
  }
  g.setIndex(Array.from(idx));
  return { geometry: g, indicesPerShell: index.count };
}

export interface FurUniforms {
  uShellCount: { value: number };
  /** Gravity in mesh space, unit. */
  uGravity: { value: Vector3 };
  /** Wind and inertial sway in mesh space, metres of tip offset per metre of fur. */
  uWind: { value: Vector3 };
  /** 0 normal, 1 slicked flat by a dive. */
  uFlat: { value: number };
  /** Low tier uses fewer shells, so each shell reaches slightly further. */
  uThickness: { value: number };
}

export function createFurMaterial(faceTex: DataTexture): { material: MeshStandardMaterial; uniforms: FurUniforms } {
  const uniforms: FurUniforms = {
    uShellCount: { value: MAX_SHELLS },
    uGravity: { value: new Vector3(0, -1, 0) },
    uWind: { value: new Vector3() },
    uFlat: { value: 0 },
    uThickness: { value: 1 },
  };
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  m.userData.warmTextures = [faceTex];
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.uniforms.uFace = { value: faceTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aShell; attribute float aFur; attribute vec3 aFace;
        uniform float uShellCount; uniform vec3 uGravity; uniform vec3 uWind; uniform float uFlat; uniform float uThickness;
        varying float vH; varying vec3 vRest; varying vec3 vFace; varying float vLen; varying float vHeadW;
        float vnoise( vec3 p ) {
          vec3 i = floor( p ); vec3 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
          float n = dot( i, vec3( 1.0, 57.0, 113.0 ) );
          vec4 a = fract( sin( vec4( n, n + 1.0, n + 57.0, n + 58.0 ) ) * 43758.5453 );
          vec4 b = fract( sin( vec4( n + 113.0, n + 114.0, n + 170.0, n + 171.0 ) ) * 43758.5453 );
          vec4 c = mix( a, b, f.z );
          vec2 d = mix( c.xy, c.zw, f.y );
          return mix( d.x, d.y, f.x );
        }`)
      .replace('#include <skinning_vertex>', `#include <skinning_vertex>
        {
          float h = aShell / uShellCount;
          vH = h; vRest = position; vFace = aFace;
          vHeadW = dot( skinWeight, vec4( equal( skinIndex, vec4( 4.0 ) ) ) );
          float clump = vnoise( position * 13.0 ) * 0.75 + vnoise( position * 31.0 ) * 0.5;
          // Ear tufts on the sides of the head keep their length and stream in the wind.
          vec2 ed = vec2( abs( aFace.x ) - 0.84, aFace.y - 0.34 );
          float ear = vHeadW * exp( -dot( ed, ed ) / 0.018 ) * step( aFace.z, 0.6 );
          float len = aFur * uThickness * ( 0.55 + 0.75 * clump ) * ( 1.0 - 0.55 * uFlat * ( 1.0 - ear ) );
          vLen = len;
          vec3 nrm = objectNormal * inversesqrt( max( dot( objectNormal, objectNormal ), 1e-8 ) );
          float up = max( 0.0, dot( nrm, -uGravity ) );
          float droop = ( 0.9 - 0.65 * up ) * ( 1.0 - 0.6 * uFlat );
          vec3 d = nrm * h + ( uGravity * droop + uWind * ( 1.0 + 0.8 * ear ) ) * h * h;
          transformed += d * len + nrm * 0.0045 * ( 0.4 + h );
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uFace; uniform vec3 uRimColor;
        varying float vH; varying vec3 vRest; varying vec3 vFace; varying float vLen; varying float vHeadW;
        ${FACE_GLSL}
        vec3 hash33( vec3 p ) {
          p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
          p += dot( p, p.yxz + 33.33 );
          return fract( ( p.xxy + p.yxx ) * p.zyx );
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec4 face = slothFace( uFace, vFace );
          float fine = mix( 1.0, 2.2, face.a );
          vec3 p = vRest * 150.0 * fine;
          vec3 cell = floor( p - 0.5 );
          float best = 9.0; float rnd = 0.0;
          for ( int k = 0; k < 8; k++ ) {
            vec3 o = vec3( float( k & 1 ), float( ( k >> 1 ) & 1 ), float( ( k >> 2 ) & 1 ) );
            vec3 c = cell + o;
            vec3 r = hash33( c );
            float dd = length( c + r - p );
            if ( dd < best ) { best = dd; rnd = r.x; }
          }
          float strandLen = mix( 0.55, 1.0, rnd );
          float t = vH / strandLen;
          float radius = 0.62 * ( 1.0 - t ) + 0.05;
          if ( vH > 0.1 && ( t > 1.0 || best > radius ) ) discard;
          vec3 base = mix( diffuseColor.rgb, face.rgb, face.a );
          vec3 tip = base * vec3( 1.22, 1.17, 1.08 ) + vec3( 0.03, 0.025, 0.015 );
          float ao = mix( mix( 0.55, 0.95, face.a ), 1.0, smoothstep( 0.0, 0.85, vH ) );
          diffuseColor.rgb = mix( base, tip, smoothstep( 0.45, 1.0, vH ) * ( 1.0 - face.a * 0.6 ) ) * ao * ( 0.94 + 0.12 * rnd );
        }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + WARM_GLSL)
      // A gentle warm rim, stronger round the head so its outline separates from the body behind it.
      .replace('#include <opaque_fragment>', `{
          vec3 furView = vViewPosition * inversesqrt( max( dot( vViewPosition, vViewPosition ), 1e-8 ) );
          float rimF = 1.0 - saturate( dot( normal, furView ) );
          // The extra rim sits on the back of the head, the view the player has; the face keeps its frame.
          float headBack = vHeadW * smoothstep( 0.12, 0.02, vRest.z );
          float rimK = mix( 0.3, 0.6, headBack ) * ( 0.55 + 0.45 * vH );
          outgoingLight += uRimColor * pow( rimF, mix( 3.0, 2.3, headBack ) ) * rimK;
        }
        #include <opaque_fragment>`);
    shader.uniforms.uRimColor = { value: RIM };
    liftShadow(shader, 0.02);
  };
  m.customProgramCacheKey = () => 'slothFur';
  return { material: m, uniforms };
}
