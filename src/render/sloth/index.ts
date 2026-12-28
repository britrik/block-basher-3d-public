import { Group, Matrix4, Quaternion, Skeleton, SkinnedMesh, Vector3 } from 'three';
import type { FrameContext, View } from '../view';
import { capeCover, createCape, type CapeState } from './cape';
import { buildShellGeometry, createFurMaterial, LOW_SHELLS, MAX_SHELLS } from './fur';
import { BONE, buildBodyGeometry, createBodyMaterial, createBones, createFaceTexture, createFeatures } from './model';
import { SlothRig } from './rig';
import { createStick } from './stick';

export interface SlothView extends View {
  /** World position of the knot at the business end of the stick, updated every frame. */
  readonly stickTip: Vector3;
  /** World position of the handle end of the stick. */
  readonly stickBase: Vector3;
  /** Triangle and draw counts, for budgets. */
  readonly stats: { triangles: { high: number; low: number }; drawCalls: number };
}

const PAW = new Vector3(0.0125, -0.065, 0.0);
/** Air drag on the folded leaf per m/s: about 35 degrees of lift at a 10 m/s run. */
const DRAG = 0.69;

/** Where the rider's feet go this frame while he rides, or null. */
export interface Mount { readonly saddle: Vector3 | null }

export function createSloth(mount?: Mount): SlothView {
  const object = new Group();
  object.name = 'sloth';
  const bones = createBones();
  object.add(bones[0]!);
  object.updateMatrixWorld(true);
  const skeleton = new Skeleton(bones);
  const faceTex = createFaceTexture();

  const bodyGeo = buildBodyGeometry('base', capeCover);
  const body = new SkinnedMesh(bodyGeo, createBodyMaterial(faceTex));
  body.name = 'slothBody';
  body.castShadow = true;
  body.receiveShadow = true;
  body.frustumCulled = false;
  object.add(body);
  body.bind(skeleton);

  const shells = buildShellGeometry(buildBodyGeometry('shell', capeCover), MAX_SHELLS);
  const fur = createFurMaterial(faceTex);
  const furMesh = new SkinnedMesh(shells.geometry, fur.material);
  furMesh.name = 'slothFur';
  furMesh.receiveShadow = true;
  furMesh.frustumCulled = false;
  object.add(furMesh);
  furMesh.bind(skeleton);

  const features = createFeatures();
  bones[BONE.head]!.add(features.mesh);
  features.mesh.frustumCulled = false;

  const stick = createStick();
  stick.socket.position.set(-PAW.x, PAW.y, PAW.z);
  bones[BONE.handR]!.add(stick.socket);
  stick.mesh.frustumCulled = false;

  const cape = createCape();
  object.add(cape.mesh);

  const rig = new SlothRig(bones, stick.socket, stick.mesh);
  const stickTip = new Vector3();
  const stickBase = new Vector3();
  const handL = new Vector3(), handR = new Vector3();
  const inv = new Matrix4();
  const q = new Quaternion();
  const tmp = new Vector3();
  const capeState: CapeState = {
    open: 0, handL, handR, time: 0, dt: 0, flutter: 0, dive: 0, speed: 0, force: new Vector3(0, -9.8, 0),
    hips: new Matrix4(), spine: new Matrix4(), chest: new Matrix4(), chestFrame: new Matrix4(),
  };
  const objInv = new Matrix4();
  const seat = new Vector3();
  const base = new Vector3();
  const accel = new Vector3();
  const lastVel = new Vector3();
  let haveVel = false;
  const u = features.uniforms;
  const face = (lid: number, squint: number, eyes: number, mouth: number, wide: number, yawn: number, lx: number, ly: number) => {
    u.uLid.value = lid;
    u.uSquint.value = squint;
    u.uEyeScale.value = eyes;
    u.uMouthOpen.value = mouth;
    u.uMouthWide.value = wide;
    u.uYawn.value = yawn;
    u.uLook.value.set(lx, ly, 0);
  };
  let tier: FrameContext['tier'] = 'high';
  let time = 0;

  const bodyTris = (bodyGeo.getIndex()!.count) / 3;
  const shellTris = shells.indicesPerShell / 3;
  const featureTris = features.mesh.geometry.getIndex()!.count / 3;
  const fixedTris = bodyTris + featureTris + stick.triangles + cape.triangles;
  const stats = {
    triangles: { high: fixedTris + shellTris * MAX_SHELLS, low: fixedTris + shellTris * LOW_SHELLS },
    drawCalls: 5,
  };

  const update = (f: FrameContext) => {
    if (f.tier !== tier) {
      tier = f.tier;
      const count = tier === 'high' ? MAX_SHELLS : LOW_SHELLS;
      fur.uniforms.uShellCount.value = count;
      fur.uniforms.uThickness.value = tier === 'low' ? 1.08 : 1;
      shells.geometry.setDrawRange(0, shells.indicesPerShell * count);
    }
    time += f.dt;
    object.position.set(f.pose.pos.x, f.pose.pos.y, f.pose.pos.z);
    // Eased on and off, so that mounting and hopping off never jump.
    const saddle = mount?.saddle;
    if (saddle) {
      tmp.copy(saddle).sub(object.position);
      seat.lerp(tmp, 1 - Math.exp(-14 * f.dt));
    } else seat.multiplyScalar(Math.exp(-10 * f.dt));
    object.position.add(seat);
    base.copy(object.position);
    rig.update(f, face);
    // The rig places the body: hanging from his paws, hugging bark, or turning about his middle.
    rig.place(object, f, base);
    object.updateMatrixWorld(true);
    rig.finish(object, f);
    object.updateMatrixWorld(true);

    // Cape between the paws, in chest space.
    const chest = bones[BONE.chest]!;
    inv.copy(chest.matrixWorld).invert();
    handL.copy(PAW).applyMatrix4(bones[BONE.handL]!.matrixWorld).applyMatrix4(inv);
    tmp.set(-PAW.x, PAW.y, PAW.z);
    handR.copy(tmp).applyMatrix4(bones[BONE.handR]!.matrixWorld).applyMatrix4(inv);
    const o = rig.out;
    capeState.open = o.capeOpen;
    capeState.time = time;
    capeState.dt = f.dt;
    capeState.flutter = o.flutter;
    capeState.dive = Math.max(o.dive, rig.trickNarrow);
    const v = f.player.vel;
    capeState.speed = f.player.speed;
    // Smoothed body acceleration, so the folded leaf swings out on turns, starts and stops.
    if (f.dt > 0) {
      if (haveVel) {
        tmp.set(v.x - lastVel.x, v.y - lastVel.y, v.z - lastVel.z).divideScalar(f.dt).clampLength(0, 40);
        accel.lerp(tmp, 1 - Math.exp(-12 * f.dt));
      }
      lastVel.set(v.x, v.y, v.z);
      haveVel = true;
    }
    // Gravity, minus inertia, plus air drag, felt by the leaf in hips space.
    capeState.force.set(-v.x * DRAG - accel.x, -9.8 - v.y * DRAG - accel.y, -v.z * DRAG - accel.z);
    bones[BONE.hips]!.getWorldQuaternion(q).invert();
    capeState.force.applyQuaternion(q);
    objInv.copy(object.matrixWorld).invert();
    const inverses = skeleton.boneInverses;
    capeState.hips.multiplyMatrices(bones[BONE.hips]!.matrixWorld, inverses[BONE.hips]!).premultiply(objInv);
    capeState.spine.multiplyMatrices(bones[BONE.spine]!.matrixWorld, inverses[BONE.spine]!).premultiply(objInv);
    capeState.chest.multiplyMatrices(chest.matrixWorld, inverses[BONE.chest]!).premultiply(objInv);
    capeState.chestFrame.multiplyMatrices(objInv, chest.matrixWorld);
    cape.update(capeState);

    // Fur forces in mesh space (the sloth group only yaws).
    object.getWorldQuaternion(q).invert();
    fur.uniforms.uGravity.value.set(0, -1, 0).applyQuaternion(q);
    fur.uniforms.uWind.value.copy(o.wind).add(o.sway).applyQuaternion(q);
    fur.uniforms.uFlat.value = o.furFlat;
    // Cheeks squash back in a dive.
    bones[BONE.head]!.scale.set(1 + 0.05 * o.dive, 1 - 0.05 * o.dive, 1 - 0.04 * o.dive);

    stick.material.emissiveIntensity = 0.6 * f.player.chainHeat;
    stickTip.copy(stick.tip);
    stick.mesh.localToWorld(stickTip);
    stickBase.copy(stick.base);
    stick.mesh.localToWorld(stickBase);
  };

  return { object, update, stickTip, stickBase, stats };
}
