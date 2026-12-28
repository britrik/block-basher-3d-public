import { Color, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, DETAILS, finish, lathe, paint, Profile, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The log drums: carved from a log, a taut pale skin laced on with vine, a coloured rim, and a
 * sleepy face in the wood that snores until it is struck, when its eyes fly open. The skin dips
 * and rings. Five of them, low notes squat and high notes tall, each with its own rim colour.
 */

const SKIN_R = 0.78;
const TOP = 1.42;
/** Where the coloured rim band starts. */
const BAND = 1.12;
const WOOD = srgb('#B9824F');
const FOOT = srgb('#8E5E3C');
const SKIN = srgb('#F4E6C8');
const WHITE = srgb('#FFFFFF');
const RIMS = ['#FF6B5A', '#FFB23E', '#FF7FB0', '#55C4E6', '#A77BFF'].map(linearTriple);
const RIM_COLOURS = ['#FF6B5A', '#FFB23E', '#FF7FB0', '#55C4E6', '#A77BFF'].map(hex => new Color(hex));
/** Height over width by note: the low ones squat, the high ones tall. */
const SHAPE = [0.9, 0.95, 1, 1.06, 1.12];
const FACE_Y = 0.62;
const FACE_SCALE = 0.42;
// A log: a rounded foot, a gentle waist, a fat rolled rim and the skin across the top.
const PROFILE = new Profile([
  [0.001, 0], [0.6, 0], [0.82, 0.03], [0.88, 0.12], [0.84, 0.36], [0.8, 0.66], [0.82, 0.95], [0.84, 1.08],
  [0.89, 1.13], [0.915, 1.27], [0.895, 1.385], [0.83, 1.425], [0.79, 1.4], [0.6, 1.405], [0.3, 1.415], [0.001, 1.42],
]);

function bodyRadius(y: number): number {
  // Close enough to the profile for the eyes' socket line.
  if (y < 0.36) return 0.88 - Math.max(0, y - 0.12) * 0.17;
  if (y < 0.66) return 0.84 - (y - 0.36) * 0.13;
  return 0.8 + (y - 0.66) * 0.07;
}

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  lathe(b, seg(28, d.around, 6), seg(26, d.along, 6), PROFILE, (_u, _v, p, _n, i) => {
    const r = Math.hypot(p.x, p.z);
    if (p.y > TOP - 0.05 && r < SKIN_R + 0.015) {
      paint(i, SKIN, SURF.skin, 0, 0.7, Math.max(0, 1 - (r / SKIN_R) ** 2));
    } else if (p.y > BAND) {
      paint(i, WHITE, SURF.matte, 1, 0.55);
      // A lighter roll along the middle of the band.
      i.color.multiplyScalar(0.86 + 0.2 * Math.sin(((p.y - BAND) / (TOP - BAND)) * Math.PI));
    } else {
      paint(i, WOOD, SURF.wood, 0, 0.82);
      i.color.lerp(FOOT, smoothstep(0.16, 0.02, p.y));
      const th = Math.atan2(p.x, p.z);
      i.face[0] = (th * 0.86) / FACE_SCALE;
      i.face[1] = (p.y - FACE_Y) / FACE_SCALE;
      i.face[2] = Math.cos(th);
    }
  });
  for (const side of [-1, 1]) {
    const th = side * 0.38;
    const y = 0.76;
    const re = 0.16;
    const out = new Vector3(Math.sin(th), 0.12, Math.cos(th)).normalize();
    const r = bodyRadius(y) - re * 0.42;
    addToyEye(b, {
      centre: new Vector3(Math.sin(th) * r, y, Math.cos(th) * r), out, face: new Vector3(0, 0, 1), radius: re, lid: WOOD,
      depth: (p) => Math.hypot(p.x, p.z) - bodyRadius(p.y), wide: 1.12,
    }, seg(14, d.eye, 5));
  }
  return finish(b);
}

const UP = new Vector3(0, 1, 0);
const CENTRE = new Vector3();
/** When each drum plays in the fill, by note: up the scale, down it, then all together. */
const FILL: readonly (readonly number[])[] = [0, 1, 2, 3, 4].map(v => [v * 0.14, 0.95 + (4 - v) * 0.14, 1.85]);

// Slots: 0 last finale time seen.
function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const v = clamp(a.toy.variant | 0, 0, 4);
  // The fill the set plays by itself: each beat is a whack the view gives it.
  if (a.tFinale < 3) {
    const before = a.slots[0]!;
    for (const at of FILL[v]!) {
      if (before < at && a.tFinale >= at && a.tHit > 0.12) {
        a.tWhack = 0;
        a.strength = 0.8;
        hitFx(a, f, 0.8);
      }
    }
  }
  a.slots[0] = a.tFinale;
  const t = a.tHit;
  const s = a.strength;
  const breathe = 1 + 0.014 * Math.sin(f.time * 1.5 + a.phase * 6.28);
  const squash = t < 3 ? 1 - 0.15 * s * Math.exp(-t * 7) * Math.cos(t * 17) : 1;
  // A heavy little hop after the bong.
  const hop = t < 1.5 ? 0.09 * s * Math.max(0, Math.sin((t - 0.06) * 8)) * Math.exp(-t * 3) * (t > 0.06 ? 1 : 0) : 0;
  a.setYaw();
  a.compose(hop, 1, UP, SHAPE[v]! * squash * breathe, CENTRE.set(0, 0, 0));
  a.b[0] = t < 3 ? 0.11 * s * Math.exp(-t * 6) * Math.cos(t * 23) : 0;
  a.b[1] = t < 3 ? 0.022 * s * Math.exp(-t * 2.5) : 0;
  a.b[2] = t * 34;
  a.b[3] = 0;
  a.gaze(f.look, 0.75, dt);
  // Asleep until struck; wide awake for a while, then drowsing off again.
  const awake = t < 5 ? 1 - smoothstep(2.6, 4.8, t) : 0;
  const peekT = (f.time * 0.11 + a.phase) % 1;
  const peek = smoothstep(0.0, 0.03, peekT) * (1 - smoothstep(0.08, 0.11, peekT)) * 0.45;
  const blink = a.blink(dt);
  const lid = awake > 0.01 ? Math.max(1 - awake, blink) : 1 - peek;
  const shout = t < 1.2 ? 1 - smoothstep(0.25, 1.1, t) : 0;
  const snore = (1 - awake) * (0.18 + 0.12 * Math.sin(f.time * 1.5 + a.phase * 6.28));
  a.face(clamp(lid, 0, 1), fireHeat(a.tFire), 0.35 + 0.5 * awake - 0.4 * shout, Math.max(shout * 0.95, snore), 0.25 + 0.35 * awake);
  a.tint(RIMS[v]!);
}

function hitFx(a: ToyActor, f: ToyFrame, strength: number): void {
  const s = a.toy.scale;
  const v = clamp(a.toy.variant | 0, 0, 4);
  f.fx.dustRing(a.pos.x, a.pos.y, a.pos.z, 1.0 * s * (0.6 + 0.4 * strength), DUST);
  f.fx.note(a.pos.x, a.pos.y + TOP * s * SHAPE[v]! + 0.5, a.pos.z, RIM_COLOURS[v]!, 0.5 + 0.2 * strength);
}

const DUST = srgb('#EAD7AE');

export const drum: ToyArt = {
  kind: 'drum',
  flying: false,
  footprint: 0.85,
  centreY: 0.75,
  radius: 1.15,
  look: {
    kind: 'drum',
    iris: '#4A2A16',
    eye: [0.78, 0.92, 1, 0.8],
    lidCurve: -0.24,
    mouth: [-0.4, 0.2, 0.05, 0.5],
    cheek: [0.82, -0.18, 0.17, 0.3],
    cheekColour: '#FF8A6A',
    ink: '#3A2214',
    rim: '#FFE0B8',
    rimStrength: 0.18,
    shapeA: [SKIN_R, 0, 0, 0],
    shapeB: [0.86, BAND, 0, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    // So that the first beat of the fill, at once, is not missed.
    if (action === 'finale') a.slots[0] = -1;
    if (action === 'whack' || action === 'fire') {
      hitFx(a, f, strength);
      f.fx.flash(a.pos.x - a.toy.hitDir.x * 0.85 * a.toy.scale, a.pos.y + 0.9 * a.toy.scale, a.pos.z - a.toy.hitDir.z * 0.85 * a.toy.scale, RIM_COLOURS[clamp(a.toy.variant | 0, 0, 4)]!, 1.2);
    }
  },
};
