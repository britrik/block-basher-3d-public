import { Quaternion, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, DETAILS, finish, paint, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The melon: a big stripy ball with a leaf on its stalk, two eyes and a wide smile. It rolls truly
 * with its motion (eyes and all, so it tumbles face over heels), squashes on every landing, shuts
 * its eyes at the blow and, once it has stopped, rocks itself upright to look at you.
 */

const R = 0.95;
const TALL = 0.93;
const GREEN = srgb('#5FA83C');
const STALK = srgb('#7A6A2E');
const LEAF = srgb('#5DBB4A');
const LEAF_RIB = srgb('#A8E27A');
const RIND = linearTriple('#FFFFFF');

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  const centre = new Vector3();
  const dir = new Vector3();
  b.ellipsoid(seg(26, d.around, 6), seg(16, d.along, 5), centre, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1),
    new Vector3(R, R * TALL, R), (_u, _v, p, _n, i) => {
      paint(i, GREEN, SURF.rind, 0, 0.45);
      dir.copy(p).normalize();
      i.face[0] = dir.x;
      i.face[1] = dir.y;
      i.face[2] = dir.z;
    });
  // Stalk and leaf on top, leaning back so the face stays clear.
  b.tube(seg(6, d.small, 3), 3, [new Vector3(0, R * TALL - 0.06, 0), new Vector3(0.02, R * TALL + 0.08, -0.03), new Vector3(0.07, R * TALL + 0.15, -0.08)],
    (s, len) => 0.05 * (1 - 0.3 * s / len), (_s, _len, _u, _p, i) => paint(i, STALK, SURF.matte, 0, 0.8));
  const leafC = new Vector3(0.22, R * TALL + 0.08, -0.2);
  const lx = new Vector3(0.8, 0.35, -0.5).normalize();
  const ly = new Vector3(-0.3, 1, 0.1).normalize();
  const lz = new Vector3().crossVectors(lx, ly).normalize();
  ly.crossVectors(lz, lx).normalize();
  b.ellipsoid(seg(10, d.small, 3), seg(5, d.small, 3), leafC, lx, ly, lz, new Vector3(0.34, 0.035, 0.17), (u, _v, _p, _n, i) => {
    paint(i, LEAF, SURF.leaf, 0, 0.6);
    i.color.lerp(LEAF_RIB, Math.pow(Math.abs(Math.cos(u * Math.PI * 2)), 12) * 0.4);
  }, (x, _y, z) => 1 - 0.2 * z * z - 0.35 * Math.max(0, x) ** 2);
  for (const side of [-1, 1]) {
    const out = new Vector3(side * 0.36, 0.3, 0.88).normalize();
    const re = 0.2;
    addToyEye(b, {
      centre: out.clone().multiply(new Vector3(R, R * TALL, R)).multiplyScalar(1 - 0.36 * re / R),
      out, face: new Vector3(0, 0, 1), radius: re, lid: GREEN,
      depth: (p) => Math.hypot(p.x / R, p.y / (R * TALL), p.z / R) * R - R,
      tall: 1.08,
    }, seg(14, d.eye, 5));
  }
  return finish(b);
}

const DOWN = new Vector3();
const AXIS = new Vector3();
const UPRIGHT = new Quaternion();
const STEP = new Quaternion();
const HIT = new Vector3();
const CENTRE = new Vector3();
const UP = new Vector3(0, 1, 0);

// Slots: 0..2 last centre, 3 rest time, 4 have last, 5 airborne.
function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const s = a.slots;
  const scale = a.toy.scale;
  const world = f.frame.sim?.world;
  const ground = world ? world.groundHeight(a.pos.x, a.pos.y + 0.3, a.pos.z) : a.pos.y;
  const air = Number.isFinite(ground) ? a.pos.y - ground : 0;
  const grounded = air < 0.12;
  if (s[4] === 0) {
    s[0] = a.pos.x; s[1] = a.pos.y; s[2] = a.pos.z; s[4] = 1;
    a.setYaw();
  }
  const dx = a.pos.x - s[0]!, dz = a.pos.z - s[2]!;
  s[0] = a.pos.x; s[1] = a.pos.y; s[2] = a.pos.z;
  const moved = Math.hypot(dx, dz);
  if (dt > 0) {
    if (grounded && moved > 1e-5 && moved < 3) {
      // Rolling without slipping: about the horizontal axis across the motion.
      AXIS.set(dz, 0, -dx).normalize();
      const angle = moved / (R * scale);
      STEP.setFromAxisAngle(AXIS, angle);
      a.q.premultiply(STEP);
      a.spin.copy(AXIS).multiplyScalar(angle / dt);
    } else if (!grounded) {
      // In the air it keeps the spin it left the ground with.
      const w = a.spin.length();
      if (w > 1e-4) {
        STEP.setFromAxisAngle(AXIS.copy(a.spin).divideScalar(w), w * dt);
        a.q.premultiply(STEP);
      }
    } else a.spin.multiplyScalar(Math.exp(-6 * dt));
    const speed = Math.hypot(a.vel.x, a.vel.y, a.vel.z);
    s[3] = grounded && speed < 0.25 ? s[3]! + dt : 0;
    if (s[3]! > 0.5) {
      // At rest it rocks itself upright to face the player, like a roly-poly.
      const yaw = Math.atan2(f.look.x - a.pos.x, f.look.z - a.pos.z);
      UPRIGHT.setFromAxisAngle(UP, yaw);
      a.q.slerp(UPRIGHT, 1 - Math.exp(-2.4 * smoothstep(0.5, 1.4, s[3]!) * dt));
    }
    a.q.normalize();
  }
  const speed = Math.hypot(a.vel.x, a.vel.z);
  const tHit = a.tHit;
  const tBounce = a.tBounce;
  // Landing: squash flat on the ground about the contact point.
  const land = 0.3 * a.bounceStrength * (tBounce < 2 ? Math.exp(-tBounce * 7) * Math.cos(tBounce * 17) : 0);
  // The blow: squashed along it, then a springy rebound.
  const knock = tHit < 2 ? 0.26 * a.strength * Math.exp(-tHit * 7.5) * Math.cos(tHit * 19) : 0;
  let dirL: Vector3 | null = null;
  let amount = 1;
  if (Math.abs(land) > Math.abs(knock)) {
    dirL = a.toLocal(UP, HIT);
    amount = 1 - land;
    CENTRE.copy(a.toLocal(DOWN.set(0, -R, 0), CENTRE));
  } else if (knock !== 0) {
    dirL = a.toLocal(a.toy.hitDir, HIT);
    if (dirL.lengthSq() < 1e-6) dirL.set(0, 0, 1);
    dirL.normalize();
    amount = 1 - knock;
    CENTRE.set(0, 0, 0);
  }
  if (dirL && dirL.lengthSq() > 0) dirL.normalize();
  a.compose(R * TALL, 1, dirL, amount, CENTRE);
  a.gaze(f.look, R * TALL, dt);
  const shut = tHit < 0.5 ? 1 : 1 - smoothstep(0.5, 0.75, tHit);
  const dizzy = smoothstep(3, 7, speed) + (grounded ? 0 : smoothstep(0.4, 1.2, air));
  const lid = Math.max(a.blink(dt), shut, clamp(dizzy, 0, 1) * 0.92);
  const open = Math.max(clamp(dizzy, 0, 1) * 0.8, tHit < 1 ? 0.9 * (1 - smoothstep(0.3, 1, tHit)) : 0);
  a.face(lid, fireHeat(a.tFire), 0.85 - open * 0.6, open, 0.15 + 0.4 * open);
  a.tint(RIND);
}

export const melon: ToyArt = {
  kind: 'melon',
  flying: false,
  centreY: R * TALL,
  radius: R * 1.15,
  look: {
    kind: 'melon',
    iris: '#3B2414',
    eye: [0.8, 0.925, 1, 0.78],
    mouth: [-0.17, 0.25, 0.028, 0.2],
    cheek: [0.5, 0.05, 0.14, 0.5],
    cheekColour: '#FF7F96',
    ink: '#1E2A12',
    rim: '#E8FFC8',
    rimStrength: 0.22,
    shapeA: [R, 0, 0, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    const world = f.frame.sim?.world;
    const ground = world ? world.groundHeight(a.pos.x, a.pos.y + 0.3, a.pos.z) : a.pos.y;
    if (action === 'bounce') {
      const g = Number.isFinite(ground) ? ground : a.pos.y;
      f.fx.dustRing(a.pos.x, g, a.pos.z, 0.7 * a.toy.scale * (0.5 + strength), DUST);
    } else if (action === 'whack' || action === 'fire') {
      f.fx.flash(a.pos.x - a.toy.hitDir.x * 0.6, a.pos.y + R, a.pos.z - a.toy.hitDir.z * 0.6, PINK, 1.3);
      f.fx.puffs(a.pos.x, a.pos.y + 0.6, a.pos.z, 4, LEAF_RIB, 0.35, 3);
    }
  },
};

const DUST = srgb('#EAD7AE');
const PINK = srgb('#FF8FA6');
