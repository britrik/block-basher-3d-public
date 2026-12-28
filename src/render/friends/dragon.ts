import {
  Bone,
  DoubleSide,
  Group,
  Matrix4,
  MeshStandardMaterial,
  Skeleton,
  SkinnedMesh,
  Vector3,
  type BufferGeometry,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { FriendState, Vec3 } from '../../sim/types';
import type { FrameContext, Tier } from '../view';
import { injectRim, WARM_GLSL } from '../sloth/model';
import {
  buildDragonGeometry, DB, DRAGON_BONES, DRAGON_PARENT, dragonBindPosition, MARKS, PALETTES, saddleTop, SMILE,
} from './dragon-geometry';
import { DragonRig } from './dragon-rig';
import type { FriendModel, FriendModelFactory } from './model';

/** Height of the rider's seat above his feet when riding; the sloth rig lifts him by the same. */
export const RIDER_SEAT = 0.48;

/**
 * Where the rider's feet go, in dragon space (unscaled): under the top of the woven saddle by the
 * rider's seat height, so his seated pose puts him on the pad over the shoulders.
 */
export const SADDLE: Readonly<Vec3> = (() => {
  const top = saddleTop(new Vector3());
  return Object.freeze({ x: 0, y: top.y - RIDER_SEAT, z: top.z });
})();

export interface DragonModel extends FriendModel {
  /** World position between the jaws, for the fire effect. Updated every frame. */
  readonly mouth: Vector3;
  /** World position of the saddle point (SADDLE carried by the body as it heaves and squashes). */
  readonly saddle: Vector3;
}

// ---------------------------------------------------------------- shared resources

const SUN_DIR = new Vector3(-0.5, 0.75, -0.4).normalize();
const UP = new Vector3(0, 1, 0);

const VERTEX_PARS = /* glsl */`
  attribute vec4 aTint;
  attribute float aMix;
  attribute float aPart;
  attribute vec3 aLocal;
  varying vec3 vPal;
  varying vec3 vLidCol;
  varying float vMix;
  varying float vPart;
  varying vec3 vLocal;
  varying vec4 vFace;
`;

/** Per-dragon palette and face, read from the two data bones in the skeleton's bone texture. */
const VERTEX_MAIN = /* glsl */`
  #include <skinbase_vertex>
  {
    mat4 dPal = getBoneMatrix( ${DB.data0}.0 );
    vPal = aTint.x * dPal[ 0 ].rgb + aTint.y * dPal[ 1 ].rgb + aTint.z * dPal[ 2 ].rgb + aTint.w * dPal[ 3 ].rgb;
    vLidCol = dPal[ 0 ].rgb;
    vFace = vec4( dPal[ 0 ].w, dPal[ 1 ].w, dPal[ 2 ].w, dPal[ 3 ].w );
    vMix = aMix;
    vPart = aPart;
    vLocal = aLocal;
  }
`;

const FRAGMENT_PARS = /* glsl */`
  varying vec3 vPal;
  varying vec3 vLidCol;
  varying float vMix;
  varying float vPart;
  varying vec3 vLocal;
  varying vec4 vFace;
  vec3 dSrgb( vec3 c ) { return pow( max( c, vec3( 0.0 ) ), vec3( 2.2 ) ); }
  vec3 dUnit( vec3 v ) { float l = dot( v, v ); return l > 1e-8 ? v * inversesqrt( l ) : vec3( 0.0, 0.0, 1.0 ); }
`;

/** Big amber eyes with two catchlights, lids that close into sleepy or happy arcs. */
const EYE_GLSL = /* glsl */`
  float eyeGlow = 0.0;
  float rough = roughness;
  if ( vPart > 0.5 && vPart < 1.5 ) {
    vec3 l = dUnit( vLocal );
    vec3 lp = dUnit( l - vec3( vFace.z, vFace.w, 0.0 ) * 0.42 );
    float r = length( lp.xy );
    float aa = fwidth( r ) * 1.2 + 0.004;
    vec3 col = mix( dSrgb( vec3( 1.0, 0.8, 0.3 ) ), dSrgb( vec3( 0.86, 0.45, 0.08 ) ), smoothstep( 0.25, 0.72, r ) );
    col = mix( col, dSrgb( vec3( 0.45, 0.2, 0.06 ) ), smoothstep( 0.7 - aa, 0.76 + aa, r ) );
    col = mix( col, dSrgb( vec3( 0.99, 0.95, 0.88 ) ), smoothstep( 0.8 - aa, 0.84 + aa, r ) );
    col = mix( col, dSrgb( vec3( 0.07, 0.04, 0.05 ) ), 1.0 - smoothstep( 0.4 - aa, 0.4 + aa, r ) );
    // Round the rim the skin folds over the eye, so it sits in the head rather than on it.
    col = mix( col, vLidCol * 0.92, smoothstep( 0.86, 0.92, length( l.xy ) ) );
    diffuseColor.rgb = col;
    float hiA = smoothstep( 0.955, 0.968, dot( l, dUnit( vec3( -0.34, 0.44, 0.83 ) ) ) );
    float hiB = smoothstep( 0.988, 0.992, dot( l, dUnit( vec3( 0.3, -0.3, 0.9 ) ) ) );
    eyeGlow = max( hiA, hiB * 0.8 );
    float lid = vFace.x, happy = vFace.y;
    float x2 = l.x * l.x;
    float closedLine = mix( -0.12 + 0.42 * x2, 0.16 - 0.62 * x2, happy );
    float upper = mix( 1.3, closedLine, lid ) - 0.25 * x2 * ( 1.0 - lid );
    float lower = mix( -1.3, closedLine - 0.02, max( happy * 0.72, smoothstep( 0.82, 1.0, lid ) ) );
    lower = min( lower, upper );
    float ea = fwidth( l.y ) * 1.5 + 0.01;
    float covered = max( smoothstep( upper - ea, upper + ea, l.y ), 1.0 - smoothstep( lower - ea, lower + ea, l.y ) );
    float lash = 1.0 - smoothstep( 0.035, 0.035 + ea * 2.0, abs( l.y - upper ) );
    lash *= step( 0.08, lid ) * smoothstep( 0.95, 0.6, abs( l.x ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, vLidCol * 0.96, covered );
    diffuseColor.rgb = mix( diffuseColor.rgb, dSrgb( vec3( 0.3, 0.1, 0.1 ) ), lash * 0.9 );
    eyeGlow *= 1.0 - max( covered, lash );
    rough = mix( 0.1, 0.75, covered );
  }
  if ( vPart > 3.5 ) {
    // The smile: a soft line along the upper lip, its corners turning up into the cheeks.
    vec2 q = vec2( vLocal.x, vLocal.z - ${SMILE.axisZ.toFixed(4)} );
    float a = abs( atan( q.x, q.y ) );
    float yc = ${SMILE.y.toFixed(4)} + 0.012 * a * a + 0.1 * smoothstep( 0.85, 1.5, a );
    float w = mix( 0.011, 0.006, smoothstep( 1.0, 1.55, a ) );
    float fw = fwidth( vLocal.y ) * 1.2 + 0.002;
    float line = ( 1.0 - smoothstep( w, w + fw, abs( vLocal.y - yc ) ) ) * ( 1.0 - smoothstep( 1.48, 1.62, a ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, dSrgb( vec3( 0.45, 0.14, 0.13 ) ), line * 0.92 );
  }
`;

function bodyCompile(shader: WebGLProgramParametersWithUniforms, membrane: boolean): void {
  shader.uniforms.uSunDir = { value: SUN_DIR };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + VERTEX_PARS)
    .replace('#include <skinbase_vertex>', VERTEX_MAIN);
  let frag = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec3 uSunDir;\n' + FRAGMENT_PARS)
    .replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb = vColor.rgb * ( 1.0 - vMix ) + vPal;
      ${membrane ? 'float eyeGlow = 0.0; float rough = roughness;' : EYE_GLSL}`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = rough;')
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      ${WARM_GLSL}
      totalEmissiveRadiance += vec3( eyeGlow * 1.5 );
      if ( vPart > 2.5 ) totalEmissiveRadiance += diffuseColor.rgb * 0.35;`);
  if (!membrane) {
    // Plush warmth: the sky and grass fill is made warm and neutral so cream stays cream, and the
    // side away from the sun picks up a soft coral glow, like light through a felt toy.
    frag = frag.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      {
        vec3 sunVF = normalize( ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz );
        float lum = dot( reflectedLight.indirectDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) );
        reflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, lum * vec3( 1.08, 0.98, 0.88 ), 0.55 );
        float away = 1.0 - saturate( dot( normal, sunVF ) * 0.5 + 0.5 );
        reflectedLight.indirectDiffuse += material.diffuseColor * vec3( 0.42, 0.2, 0.1 ) * away;
      }`);
  }
  if (membrane) {
    // Warm light through the membrane when the sun is behind it; the bones and edges hold it back.
    frag = frag.replace('#include <opaque_fragment>', `
      {
        vec3 sunV = normalize( ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz );
        vec3 viewDir = normalize( vViewPosition );
        float through = saturate( -dot( normal, sunV ) );
        float toward = pow( saturate( dot( -viewDir, sunV ) ), 2.0 );
        float thin = ( 1.0 - 0.55 * vLocal.y ) * ( 1.0 - 0.5 * smoothstep( 0.85, 1.0, vLocal.x ) );
        vec3 glow = diffuseColor.rgb * vec3( 1.0, 0.72, 0.5 ) * thin;
        outgoingLight += glow * ( through * ( 0.55 + 0.9 * toward ) + 0.12 );
      }
      #include <opaque_fragment>`);
  }
  shader.fragmentShader = frag;
  injectRim(shader, membrane ? 0.12 : 0.2);
}

let shared: { body: MeshStandardMaterial; wing: MeshStandardMaterial; geo: Partial<Record<Tier, BufferGeometry>> } | null = null;

function resources() {
  if (shared) return shared;
  const body = new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
  body.onBeforeCompile = (s) => bodyCompile(s, false);
  body.customProgramCacheKey = () => 'dragonBody';
  const wing = new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0, side: DoubleSide });
  wing.onBeforeCompile = (s) => bodyCompile(s, true);
  wing.customProgramCacheKey = () => 'dragonWing';
  shared = { body, wing, geo: {} };
  return shared;
}

function geometry(tier: Tier): BufferGeometry {
  const r = resources();
  return r.geo[tier] ??= buildDragonGeometry(tier);
}

function triangles(g: BufferGeometry): number {
  return g.getIndex()!.count / 3;
}

// ---------------------------------------------------------------- the model

function createBones(): Bone[] {
  const bones: Bone[] = [];
  const names = Object.keys(DB);
  for (let i = 0; i < DRAGON_BONES; i++) {
    const bone = new Bone();
    bone.name = `dragon_${names[i] ?? i}`;
    const p = dragonBindPosition(i);
    const parent = DRAGON_PARENT[i] ?? -1;
    if (parent >= 0) {
      p.sub(dragonBindPosition(parent));
      bones[parent]!.add(bone);
    }
    bone.position.copy(p);
    bones.push(bone);
  }
  for (const i of [DB.wingUpL, DB.wingUpR, DB.wingForeL, DB.wingForeR, DB.fingerAL, DB.fingerBL, DB.fingerCL, DB.fingerAR, DB.fingerBR, DB.fingerCR]) {
    bones[i]!.rotation.order = 'YZX';
  }
  for (const i of [DB.neck1, DB.neck2, DB.head, DB.tail1, DB.tail2, DB.tail3, DB.tail4, DB.earL, DB.earR]) bones[i]!.rotation.order = 'YXZ';
  return bones;
}

export const createDragon: FriendModelFactory = (friend: FriendState, tier: Tier): DragonModel => {
  const res = resources();
  const high = geometry('high');
  const low = geometry('low');
  const object = new Group();
  object.name = `dragon${friend.id}`;
  const bones = createBones();
  object.add(bones[DB.root]!);
  object.updateMatrixWorld(true);
  const mesh = new SkinnedMesh(tier === 'high' ? high : low, [res.body, res.wing]);
  mesh.name = 'dragonMesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  object.add(mesh);
  const inverses = bones.map((b) => new Matrix4().copy(b.matrixWorld).invert());
  inverses[DB.data0]!.identity();
  const skeleton = new Skeleton(bones, inverses);
  mesh.bind(skeleton, new Matrix4());

  // Per-dragon palette lives in a data bone the scene graph never touches.
  const pal = PALETTES[friend.variant % PALETTES.length]!;
  const data = bones[DB.data0]!;
  data.matrixAutoUpdate = false;
  data.matrixWorldAutoUpdate = false;
  const e = data.matrixWorld.elements;
  for (let s = 0; s < 4; s++) {
    e[s * 4] = pal[s]!.r;
    e[s * 4 + 1] = pal[s]!.g;
    e[s * 4 + 2] = pal[s]!.b;
    e[s * 4 + 3] = 0;
  }

  const rig = new DragonRig(bones, friend.id * 0.618 + friend.variant);
  const headBone = bones[DB.head]!, jawBone = bones[DB.jaw]!, chestBone = bones[DB.chest]!;
  const lipLocal = MARKS.lip.clone().sub(dragonBindPosition(DB.head));
  const chinLocal = MARKS.chin.clone().sub(dragonBindPosition(DB.jaw));
  const saddleLocal = new Vector3(SADDLE.x, SADDLE.y, SADDLE.z).sub(dragonBindPosition(DB.chest));
  const mouth = new Vector3();
  const saddle = new Vector3();
  const tmp = new Vector3();
  const toPlayer = { x: 0, y: 0, z: 0 };
  const pivot = new Vector3();
  const turned = new Vector3();
  let currentTier = tier;

  const update = (f: FriendState, frame: FrameContext) => {
    if (frame.tier !== currentTier) {
      currentTier = frame.tier;
      mesh.geometry = currentTier === 'high' ? high : low;
    }
    const s = f.scale > 0 ? f.scale : 1;
    // It turns about the saddle, so that a rider going round a loop stays on his own path.
    object.rotation.set(-f.pitch, f.yaw, f.bank, 'YXZ');
    object.scale.setScalar(s);
    pivot.set(SADDLE.x * s, (SADDLE.y + RIDER_SEAT) * s, SADDLE.z * s);
    turned.copy(pivot).applyQuaternion(object.quaternion);
    pivot.applyAxisAngle(UP, f.yaw);
    object.position.set(f.pos.x + pivot.x - turned.x, f.pos.y + pivot.y - turned.y, f.pos.z + pivot.z - turned.z);
    // The player in the dragon's yaw frame, for the gaze.
    const pl = frame.player.pos;
    const dx = pl.x - f.pos.x, dz = pl.z - f.pos.z;
    const c = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    toPlayer.x = dx * c - dz * sn;
    toPlayer.z = dx * sn + dz * c;
    toPlayer.y = (pl.y - f.pos.y) / s;
    toPlayer.x /= s;
    toPlayer.z /= s;
    const ridden = f.mode === 'ridden' || frame.player.riding === f.id;
    rig.update(f, frame.dt, toPlayer, ridden);
    const fc = rig.face;
    e[3] = fc.lid;
    e[7] = fc.happy;
    e[11] = fc.lookX;
    e[15] = fc.lookY;
    object.updateMatrixWorld(true);
    tmp.copy(lipLocal);
    headBone.localToWorld(tmp);
    mouth.copy(chinLocal);
    jawBone.localToWorld(mouth);
    mouth.lerp(tmp, 0.5);
    saddle.copy(saddleLocal);
    chestBone.localToWorld(saddle);
  };

  return {
    object,
    triangles: { high: triangles(high), low: triangles(low) },
    update,
    mouth,
    saddle,
  };
};
