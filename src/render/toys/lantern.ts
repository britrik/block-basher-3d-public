import { Color, Quaternion, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { DETAILS, finish, lathe, paint, Profile, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The lanterns: round paper lanterns with bamboo ribs, dark wooden caps and a tassel, and a little
 * face painted on with its eyes closed. A whack bops one away spinning; fire lights it from inside,
 * warm and soft (no lights, just its own glow and a halo), and it opens its eyes. When all are lit
 * they launch the fireworks.
 */

const RX = 0.8;
const RY = 0.68;
const CAP = srgb('#5A3424');
const CORD = srgb('#D8342C');
const TASSEL = srgb('#FF5A3A');
const WHITE = srgb('#FFFFFF');
const PAPERS = ['#FF5A4A', '#FF9A3C', '#FF7FA8', '#FFC94D', '#FF6F5E', '#FFB04A', '#FF8FB8', '#FFD86A'].map(linearTriple);
const GLOW = new Color('#FFC27A');
const SPARK = new Color('#FFD9A0');
const ROCKETS = ['#FF6B5A', '#FFC145', '#FF5FA8', '#57E6FF', '#A77BFF'].map(hex => new Color(hex));
const BODY = new Profile([[0.3, -0.64], [0.55, -0.55], [0.74, -0.32], [RX, 0], [0.74, 0.32], [0.55, 0.55], [0.3, 0.64]]);

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  const dir = new Vector3();
  lathe(b, seg(26, d.around, 6), seg(18, d.along, 5), BODY, (_u, _v, p, _n, i) => {
    paint(i, WHITE, SURF.paper, 1, 0.9, 0);
    dir.set(p.x / RX, p.y / RY, p.z / RX).normalize();
    i.face[0] = dir.x;
    i.face[1] = dir.y;
    i.face[2] = dir.z;
  }, (_a, v, r) => r * (1 + 0.014 * Math.cos(v * Math.PI * 2 * 3.5)));
  // Caps: short wooden rings closing top and bottom, and a knob on top.
  const cap = (y0: number, y1: number): void => {
    const s = Math.sign(y1);
    lathe(b, seg(14, d.small, 5), 4, new Profile([[0.001, y0], [0.31, y0], [0.33, (y0 + y1) / 2], [0.31, y1], [0.001, y1 + 0.02 * s]]),
      (_u, _v, _p, _n, i) => paint(i, CAP, SURF.wood, 0, 0.6, 0));
  };
  cap(0.6, 0.73);
  cap(-0.6, -0.73);
  b.ellipsoid(seg(8, d.small, 3), 4, new Vector3(0, 0.8, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(0.07, 0.07, 0.07),
    (_u, _v, _p, _n, i) => paint(i, CAP, SURF.wood, 0, 0.5, 0));
  // Cord and tassel, weighted so they swing behind the lantern's motion.
  const tassel = new Profile([[0.001, -0.72], [0.035, -0.74], [0.03, -0.92], [0.06, -0.96], [0.08, -1.04], [0.11, -1.3], [0.08, -1.36], [0.001, -1.37]]);
  lathe(b, seg(8, d.small, 3), seg(9, d.small, 3), tassel, (_u, _v, p, _n, i) => {
    paint(i, p.y > -0.95 ? CORD : TASSEL, SURF.matte, 0, 0.9, clamp((-p.y - 0.74) / 0.62, 0, 1));
  });
  return finish(b);
}

const TILT = new Quaternion();
const AXIS = new Vector3();
const LOCAL = new Vector3();
const UP = new Vector3(0, 1, 0);

// Slots: 0 spin angle, 1 shown light, 2 last finale seen.
function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const t = a.tWhack;
  const s = a.strength;
  const side = (a.toy.hitDir.x * Math.cos(a.yaw) - a.toy.hitDir.z * Math.sin(a.yaw)) >= 0 ? 1 : -1;
  // Spins away from the bop and slows to its drift.
  const spinRate = t < 6 ? 7 * s * Math.exp(-t * 1.1) * side : 0;
  a.slots[0] = (a.slots[0]! + spinRate * dt) % (Math.PI * 2);
  a.setYaw(a.slots[0]! + 0.15 * Math.sin(f.time * 0.4 + a.phase * 6));
  // Rocks about the line across the blow, and sways with its drift.
  const rock = t < 5 ? 0.6 * s * Math.exp(-t * 1.8) * Math.sin(t * 5.5) : 0;
  AXIS.set(a.toy.hitDir.z, 0, -a.toy.hitDir.x);
  if (AXIS.lengthSq() > 1e-6 && rock !== 0) {
    TILT.setFromAxisAngle(AXIS.normalize(), rock);
    a.q.premultiply(TILT);
  }
  AXIS.set(a.vel.z, 0, -a.vel.x);
  const lean = clamp(AXIS.length() * 0.05, 0, 0.25);
  if (lean > 1e-4) {
    TILT.setFromAxisAngle(AXIS.normalize(), lean);
    a.q.premultiply(TILT);
  }
  const bob = 0.07 * Math.sin(f.time * 1.2 + a.phase * 6.28);
  const squash = t < 1.5 ? 1 - 0.16 * s * Math.exp(-t * 7) * Math.cos(t * 16) : 1 + 0.01 * Math.sin(f.time * 2 + a.phase);
  a.compose(bob, 1, UP, squash, null);
  // The tassel trails its motion and swings after a bop.
  a.toLocal(a.vel, LOCAL);
  const kick = t < 4 ? Math.sin(t * 6) * Math.exp(-t * 1.5) * 0.25 * s : 0;
  a.b[0] = a.springs[0]!.step(clamp(-LOCAL.x * 0.05, -0.3, 0.3) + kick, dt);
  a.b[1] = a.springs[1]!.step(clamp(-LOCAL.z * 0.05, -0.3, 0.3) - kick * 0.5, dt);
  // The light comes on quickly and fades out gently.
  const light = a.charge > a.slots[1]! ? Math.min(a.charge, a.slots[1]! + dt * 2.2) : a.charge;
  a.slots[1] = light;
  const flicker = 1 + 0.05 * Math.sin(f.time * 13 + a.phase * 9) * Math.sin(f.time * 7.3);
  a.b[2] = light * flicker;
  const awake = smoothstep(0.08, 0.5, light);
  a.b[3] = awake;
  a.gaze(f.look, 0, dt);
  const lid = Math.max(a.blink(dt), t < 0.35 ? 1 : 0);
  a.face(lid, fireHeat(a.tFire) * 0.6, 0.45 + 0.45 * awake, t < 0.8 ? 0.5 * (1 - t / 0.8) : 0, 0.25 + 0.35 * awake);
  a.tint(PAPERS[Math.abs(a.toy.variant | 0) % PAPERS.length]!);
  if (light > 0.02 && a.visible && f.frame.realDt > 0) {
    const sc = a.toy.scale * a.fade;
    f.fx.halo(a.pos.x, a.pos.y + bob * a.toy.scale, a.pos.z, 3.4 * sc * (0.75 + 0.25 * light), 0.6 * light * flicker, GLOW);
  }
}

export const lantern: ToyArt = {
  kind: 'lantern',
  flying: true,
  centreY: -0.2,
  radius: 1.2,
  look: {
    kind: 'lantern',
    mouth: [-0.22, 0.11, 0.035, 0.12],
    cheek: [0.46, -0.1, 0.12, 0.3],
    cheekColour: '#FF6F7F',
    paintEye: [0.27, 0.06, 0.1, 1],
    ink: '#3A1A1A',
    rim: '#FFE6C8',
    rimStrength: 0.2,
    shapeA: [RX, RY, 0, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    const s = a.toy.scale;
    if (action === 'whack') {
      f.fx.puffs(a.pos.x, a.pos.y, a.pos.z, 4, SPARK, 0.3 * s, 2.5);
      f.fx.flash(a.pos.x - a.toy.hitDir.x * 0.7 * s, a.pos.y, a.pos.z - a.toy.hitDir.z * 0.7 * s, GLOW, 1.1);
    } else if (action === 'fire') {
      f.fx.sparkles(a.pos.x, a.pos.y, a.pos.z, Math.round(5 + 4 * strength), SPARK, 1.0 * s);
    } else if (action === 'finale') {
      // Every lantern sends a spark up as the show begins.
      const order = Math.abs(a.toy.variant | 0) + a.toy.id;
      f.fx.rocket(a.pos.x, a.pos.y + 0.6 * s, a.pos.z, ROCKETS[order % ROCKETS.length]!, (order % 8) * 0.12);
      f.fx.sparkles(a.pos.x, a.pos.y, a.pos.z, 6, SPARK, 1.1 * s);
      f.fx.startShow(8);
    }
  },
};
