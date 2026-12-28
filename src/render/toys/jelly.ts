import { Color, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, DETAILS, finish, lathe, paint, Profile, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The jellies: fluted fruit jellies on a leaf plate, glossy and see-through-looking with fruit
 * suspended inside, and a small happy face. The wobble is a wave that climbs from the plate in the
 * vertex shader, shearing along the blow and squashing as it goes; charge is how big it is.
 */

const H = 1.35;
const FLUTES = 8;
const LEAF = srgb('#58B84A');
const LEAF_EDGE = srgb('#3E9440');
const WHITE = srgb('#FFFFFF');
const FLAVOURS = ['#FF3D6E', '#FF8A1E', '#7ED63A', '#9B5CFF'].map(linearTriple);
const FLAVOUR_COLOURS = ['#FF5C84', '#FFA040', '#9BE060', '#B48CFF'].map(hex => new Color(hex));
const FACE_Y = 0.72;
const FACE_SCALE = 0.42;
const DOME = new Profile([[0.001, 0.1], [1.0, 0.1], [1.12, 0.16], [1.1, 0.42], [1.0, 0.78], [0.86, 1.05], [0.62, 1.27], [0.3, 1.36], [0.001, H]]);

function radiusAt(y: number): number {
  if (y < 0.16) return 1.12;
  if (y < 0.42) return 1.12 - (y - 0.16) * 0.08;
  if (y < 0.78) return 1.1 - (y - 0.42) * 0.28;
  if (y < 1.05) return 1.0 - (y - 0.78) * 0.52;
  return Math.max(0, 0.86 - (y - 1.05) * 1.6);
}

const flute = (angle: number, v: number, r: number): number => r * (1 + 0.07 * Math.cos(angle * FLUTES) * smoothstep(0.08, 0.3, v) * (1 - smoothstep(0.75, 0.95, v)));

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  lathe(b, seg(32, d.around, 8), seg(14, d.along, 4), DOME, (u, _v, p, _n, i) => {
    paint(i, WHITE, SURF.jelly, 1, 0.14, 1);
    const th = u * Math.PI * 2;
    const wrapped = th > Math.PI ? th - Math.PI * 2 : th;
    i.face[0] = (wrapped * radiusAt(p.y)) / FACE_SCALE;
    i.face[1] = (p.y - FACE_Y) / FACE_SCALE;
    i.face[2] = Math.cos(th);
  }, flute);
  // The leaf plate: a broad leaf with a notch and a raised rim, under the jelly.
  const plate = new Profile([[0.001, 0.09], [1.3, 0.085], [1.68, 0.12], [1.74, 0.07], [1.62, 0.0], [0.001, 0.0]]);
  lathe(b, seg(22, d.around, 6), seg(5, d.small, 3), plate, (u, v, _p, _n, i) => {
    paint(i, LEAF, SURF.leaf, 0, 0.55, 0);
    const th = u * Math.PI * 2;
    // Veins radiating from the stalk, lighter, and a darker edge.
    i.color.lerp(srgb('#9BDC6A'), Math.pow(Math.abs(Math.cos(th * 5)), 16) * 0.5 * (1 - v));
    i.color.lerp(LEAF_EDGE, smoothstep(0.35, 0.6, v));
  }, (angle, _v, r) => r * (1 + 0.05 * Math.cos(angle * 9)) * (1 - 0.35 * Math.exp(-((angle - Math.PI) ** 2) * 18)));
  for (const side of [-1, 1]) {
    const th = side * 0.33;
    const y = 0.8;
    const re = 0.16;
    const r = radiusAt(y) - re * 0.4;
    addToyEye(b, {
      centre: new Vector3(Math.sin(th) * r, y, Math.cos(th) * r), out: new Vector3(Math.sin(th), 0.25, Math.cos(th)).normalize(),
      face: new Vector3(0, 0, 1), radius: re, lid: WHITE, code: 1,
      depth: (p) => Math.hypot(p.x, p.z) - radiusAt(p.y),
    }, seg(14, d.eye, 5));
  }
  return finish(b);
}

const UP = new Vector3(0, 1, 0);
const LOCAL = new Vector3();

function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const v = Math.abs(a.toy.variant | 0) % FLAVOURS.length;
  a.setYaw();
  // Wobble: as big as charge says, at a fixed lively rate; a faint jiggle always.
  const t = a.tHit;
  const idle = 0.035 + 0.015 * Math.sin(f.time * 0.9 + a.phase * 6);
  // The wave sets off from rest: it builds over the first few frames rather than appearing.
  const amp = Math.max(a.charge, t < 2.5 ? (1 - t / 2.5) * a.strength : 0) * (t < 1 ? 1 - Math.exp(-t * 22) : 1);
  a.b[0] = Math.max(idle, amp * 1.1);
  a.b[1] = (amp > idle ? t : f.time) * 11 + (amp > idle ? 1.4 : 0);
  a.toLocal(a.toy.hitDir, LOCAL);
  const flat = Math.hypot(LOCAL.x, LOCAL.z);
  if (amp > idle && flat > 1e-3) {
    a.b[2] = LOCAL.x / flat;
    a.b[3] = LOCAL.z / flat;
  } else if (amp <= idle) {
    a.b[2] = Math.sin(a.phase * 6.28);
    a.b[3] = Math.cos(a.phase * 6.28);
  }
  // Bounced on: pressed flat from above, then a tall boing.
  const tb = a.tBounce;
  const press = tb < 1.5 ? 0.32 * a.bounceStrength * Math.exp(-tb * 5) * Math.cos(tb * 13) : 0;
  a.compose(0, 1, UP, 1 - press, null);
  a.gaze(f.look, 0.8, dt);
  const jolly = Math.max(amp, Math.abs(press) * 2);
  const lid = Math.max(a.blink(dt), t < 0.3 || tb < 0.3 ? 1 : 0, 0.1);
  a.face(lid, fireHeat(a.tFire), 0.7 + 0.3 * smoothstep(0, 0.5, jolly), clamp(jolly * 0.9, 0, 0.85), 0.25 + 0.3 * jolly);
  a.tint(FLAVOURS[v]!);
}

export const jelly: ToyArt = {
  kind: 'jelly',
  flying: false,
  footprint: 1.6,
  centreY: 0.7,
  radius: 1.75,
  look: {
    kind: 'jelly',
    iris: '#2A1A2A',
    eye: [0.78, 0.92, 1.2, 0.78],
    lidCurve: 0.3,
    mouth: [-0.42, 0.2, 0.045, 0.34],
    cheek: [0.76, -0.25, 0.15, 0.4],
    cheekColour: '#FF9FC0',
    ink: '#3A1428',
    rim: '#FFFFFF',
    rimStrength: 0.25,
    shapeA: [H, 0, 0, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    const v = Math.abs(a.toy.variant | 0) % FLAVOURS.length;
    const s = a.toy.scale;
    if (action === 'bounce') f.fx.sparkles(a.pos.x, a.pos.y + H * s, a.pos.z, 6, FLAVOUR_COLOURS[v]!, 0.8 * s);
    if (action === 'whack' || action === 'fire') {
      f.fx.flash(a.pos.x - a.toy.hitDir.x * 1.1 * s, a.pos.y + 0.8 * s, a.pos.z - a.toy.hitDir.z * 1.1 * s, FLAVOUR_COLOURS[v]!, 1.3);
      f.fx.sparkles(a.pos.x, a.pos.y + 1.0 * s, a.pos.z, Math.round(3 + 4 * strength), FLAVOUR_COLOURS[v]!, 1.0 * s);
    }
  },
};
