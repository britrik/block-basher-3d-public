// Throwaway harness for the impact effects:
//   node dev/fx-shot.mjs [--only a,b] [--size 960x540] [--tag -portrait] [--clip] [--flash]
//   node dev/fx-shot.mjs --scenery [--only a,b] [--calm] [--low] [--budget]
// --scenery shoots the scenery and friend effects into shots/scenery/: the frame before, then 50, 150, 400
// and 1000 ms after, with a sheet each. Clonks, friends and fire are faked as SimEvents (the simulation
// for them is written elsewhere); swings are real. Fire scenes also report, frame by frame for a second,
// the share of the screen that changed from the frame before and how much its mean brightness rose.
// --calm runs in the Calm preset, --low on the low tier (as a phone), --budget reports the triangles and
// draw calls each part of the scene costs at a few spots on the island.
// Serves the repo with Vite, drives the game through window.__game (?debug) and captures six
// consecutive moments of every effect (0, 33, 66, 120, 250 and 500 ms after it starts, or the effect's
// own moments), plus a contact sheet per effect, into shots/fx/. Fails on any console error.
// --tag is added to every file name, so a portrait run does not overwrite the landscape one.
// --clip also renders every frame up to the last moment and reports how much of the canvas is clipped
// to white (all channels 250 or more): the worst frame, and how many frames exceed 2%.
// --flash runs the photosensitivity scenes instead: mean relative luminance at 30 fps, for the whole
// screen and for nine overlapping windows each a quarter of it, counting rises and falls of 0.1 or
// more (of full brightness) in any one second.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';


const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sceneryMode = process.argv.includes('--scenery') || process.argv.includes('--budget');
const outDir = join(root, 'shots', sceneryMode ? 'scenery' : 'fx');
mkdirSync(outDir, { recursive: true });
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const only = opt('--only')?.split(',');
const [width, height] = (opt('--size') ?? '960x540').split('x').map(Number);
const clip = args.includes('--clip');
const flash = args.includes('--flash');
const tag = opt('--tag') ?? '';
/** --frames N cuts a flash run short, for a quick look at its opening. */
const flashFrames = opt('--frames') ? Number(opt('--frames')) : undefined;

/** Default moments in ms after the start, captured at 60 Hz. */
const MOMENTS = [0, 33, 66, 120, 250, 500];
/** The stroke lives during the swing, so swooshes are caught through it instead. */
const SWING = [66, 100, 133, 166, 200, 266];
/** Every frame from 130 to 330 ms of a swing, where the stroke ends and drains away. */
const END = Array.from({ length: 13 }, (_, i) => Math.round(133 + i * 1000 / 60));
/** A second swing straight after the first (pressed at 450 ms): the end of one and the start of the next. */
const DOUBLE = [383, 400, 417, 433, 450, 467, 483, 517, 550, 583, 617, 650, 683, 717, 750];
/** Fireworks over the first 8 s of the festival, when two or three are up at once, then later. */
const SHOW = [1200, 2200, 3300, 4600, 6400, 11000];

// Each setup runs in the page with helpers h and the game g, and returns once the effect has just
// started (that frame rendered). Moments are then stepped from there.
const effects = {
  puffball: `
    h.place('puffball', 0, 0, 2.3);
    g.step(20);
    g.input({ whack: true });
    h.until('hit');
    g.input({});`,
  'tree-hit': `
    h.place('tree', 75, 15, 2.6);
    g.step(20);
    g.input({ whack: true });
    h.until('hit');
    g.input({});`,
  'tree-break': `
    h.place('tree', 75, 15, 2.6);
    g.step(20);
    g.input({ whack: true }); h.until('hit'); g.input({}); g.step(40);
    g.input({ whack: true }); h.until('hit'); g.input({});`,
  'boulder-break': `
    h.place('boulder', -85, 25, 2.7);
    g.step(20);
    for (let i = 0; i < 2; i++) { g.input({ whack: true }); h.until('hit'); g.input({}); g.step(40); }
    g.input({ whack: true }); h.until('hit'); g.input({});`,
  crystal: `
    h.place('crystal', -85, 25, 2.3);
    g.step(20);
    g.input({ whack: true });
    h.until('hit');
    g.input({});`,
  gong: `
    const gong = h.place('gong', 0, 44, 2.8);
    for (const t of g.sim.targets) if (t.def.kind === 'gong' && t !== gong) t.lit = true;
    g.step(20);
    g.input({ whack: true });
    h.until('gong');
    g.input({});`,
  festival: `
    const gong = h.place('gong', 0, 44, 2.8);
    for (const t of g.sim.targets) if (t.def.kind === 'gong' && t !== gong) t.lit = true;
    g.step(20);
    g.input({ whack: true });
    h.until('allGongs');
    g.input({});
    g.step(96);`,
  // The show from the meadow, looking up at the ridge, and from the ridge top, looking out over the land.
  'fireworks-meadow': `
    const gong = h.place('gong', 0, 44, 2.8);
    for (const t of g.sim.targets) if (t.def.kind === 'gong' && t !== gong) t.lit = true;
    g.step(20);
    g.input({ whack: true });
    h.until('allGongs');
    g.input({});
    g.teleport(0, null, 22, 0);
    g.step(2);`,
  'fireworks-ridge': `
    const gong = h.place('gong', 0, 44, 2.8);
    for (const t of g.sim.targets) if (t.def.kind === 'gong' && t !== gong) t.lit = true;
    g.step(20);
    g.input({ whack: true });
    h.until('allGongs');
    g.input({});
    g.teleport(3, null, 110, Math.PI);
    g.step(2);`,
  slam: `
    g.teleport(0, 34, 22, 0);
    g.sim.player.vel.y = -36;
    h.until('slam');`,
  land: `
    g.teleport(0, 6, 22, 0);
    h.until('land');`,
  jump: `
    g.teleport(0, null, 22, 0);
    g.step(20);
    g.input({ jump: true });
    h.until('jump');
    g.input({});`,
  run: `
    g.teleport(0, null, 22, 0);
    g.step(10);
    g.input({ moveY: 1 });
    g.step(40);`,
  'swoosh-cold': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-hot': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.sim.player.chain = 10; g.sim.player.chainHeat = 1;
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-half': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.sim.player.chain = 5; g.sim.player.chainHeat = 0.5;
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-behind': `
    h.place('puffball', 0, 0, 2.3);
    const p = g.sim.player;
    g.teleport(p.pos.x, null, p.pos.z, p.yaw + Math.PI);
    g.step(20);
    p.chain = 10; p.chainHeat = 1;
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-air': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.sim.player.chain = 10; g.sim.player.chainHeat = 1;
    g.input({ jump: true }); g.step(2); g.input({}); g.step(10);
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-spin': `
    g.teleport(3, 140, 110, Math.PI);
    g.input({ jump: true }); g.step(2);
    g.input({}); g.step(6);
    g.input({ jump: true }); g.step(2);
    g.input({ moveY: 1 }); g.step(40);
    g.sim.player.chain = 10; g.sim.player.chainHeat = 1;
    g.input({ moveY: 1, whack: true });
    h.until('whoosh');
    g.input({ moveY: 1 });`,
  // Stroke endings: a miss cold and hot, a hit with hit-stop cold and hot, and a second swing at once.
  'swoosh-end-cold': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-end-hot': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.sim.player.chain = 10; g.sim.player.chainHeat = 1;
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-end-hit': `
    h.place('tree', 75, 15, 2.6);
    g.step(20);
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-end-hit-hot': `
    h.place('tree', 75, 15, 2.6);
    g.step(20);
    g.sim.player.chain = 10; g.sim.player.chainHeat = 1;
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});`,
  'swoosh-double': `
    g.teleport(20, null, 30, 0);
    g.step(20);
    g.input({ whack: true });
    h.until('whoosh');
    g.input({});
    window.__tick = (f) => { if (f === 26) g.input({ whack: true }); if (f === 28) g.input({}); };`,
  rescue: `
    g.teleport(150, -8, 0, Math.PI / 2);
    h.until('rescue');`,
  spiral: `
    g.teleport(150, -8, 0, Math.PI / 2);
    h.until('rescue');
    g.step(50);`,
  bounce: `
    const pad = g.sim.world.bouncePads[g.sim.world.bouncePads.length - 1];
    g.teleport(pad.pos.x, pad.pos.y + 4, pad.pos.z - 0.5, 0);
    h.until('bounce');`,
  regrow: `
    h.place('puffball', 0, 0, 2.3);
    g.step(20);
    g.input({ whack: true }); h.until('hit'); g.input({});
    g.step(30);
    const t = g.sim.targets.find((x) => !x.alive);
    g.teleport(t.def.pos.x, null, t.def.pos.z - 8, 0);
    g.step(640);
    h.until('regrow', 600);`,
  speed: `
    g.teleport(3, null, 110, Math.PI);
    g.step(30);
    g.input({ jump: true }); g.step(2);
    g.input({ moveY: 1 }); g.step(20);
    g.input({ moveY: 1, jump: true }); g.step(2);
    g.input({ moveY: 1 }); g.step(60);
    g.input({ moveY: 0.2 });`,
  skim: `
    g.teleport(3, null, 110, Math.PI);
    g.step(30);
    g.input({ jump: true }); g.step(2);
    g.input({ moveY: 1 }); g.step(20);
    g.input({ moveY: 1, jump: true }); g.step(2);
    g.input({ moveY: 1 }); g.step(60);
    const p = g.sim.player;
    p.pos.y = g.sim.world.terrainHeight(p.pos.x, p.pos.z) + 2.6;
    p.vel.y = 0;
    g.input({ moveY: 0.2 });
    // Glide lift would carry him back above the wake height, so hold him at a skimming height.
    window.__tick = () => { p.pos.y = g.sim.world.terrainHeight(p.pos.x, p.pos.z) + 2.6; p.vel.y = 0; };
    g.step(2);`,
  vapour: `
    g.teleport(3, 140, 110, Math.PI);
    g.input({ jump: true }); g.step(2);
    g.input({}); g.step(6);
    g.input({ jump: true }); g.step(2);
    g.input({ moveY: 1 });
    h.untilSpeed(41, 400);`,
};

const moments = (name) => {
  if (name === 'swoosh-double') return DOUBLE;
  if (name.startsWith('swoosh-end')) return END;
  if (name.startsWith('swoosh')) return SWING;
  if (name.startsWith('fireworks')) return SHOW;
  return MOMENTS;
};

// Photosensitivity runs: a setup, then drive(f) before every pair of frames, for the given frames.
const FLASH = {
  // The whole festival, from the blow that lights the fifth gong to a second after it ends.
  festival: {
    setup: `
      const gong = h.place('gong', 0, 44, 2.8);
      for (const t of g.sim.targets) if (t.def.kind === 'gong' && t !== gong) t.lit = true;
      g.step(20);`,
    drive: `(f) => { if (f === 0) g.input({ whack: true }); if (f === 4) g.input({}); }`,
    frames: 60 * 27,
  },
  // Ten swings at full heat on a boulder kept from breaking until the last, then a slam.
  chain: {
    setup: `
      window.__rock = h.place('boulder', -85, 25, 2.7);
      g.step(20);`,
    drive: `(f) => {
      const p = g.sim.player, rock = window.__rock;
      p.chain = Math.max(p.chain, 10); p.chainHeat = 1;
      const k = Math.floor(f / 28);
      if (k < 10 && f % 28 === 0) { if (k < 9 && rock.alive) rock.hitsLeft = Math.max(rock.hitsLeft, 2); g.input({ whack: true }); }
      if (k < 10 && f % 28 === 4) g.input({});
      if (f === 290) g.input({ jump: true });
      if (f === 294) g.input({});
      if (f === 304 && p.mode !== 'ground') p.vel.y = -36;
    }`,
    frames: 60 * 8,
  },
};

/**
 * Mean relative luminance (linear, 0 to 1) of the whole canvas and of nine windows, each half its width
 * and height, so a quarter of the screen, at offsets of 0, a quarter and a half each way.
 */
const LUM = `
  window.__lum = () => {
    let src = null;
    for (const c of document.querySelectorAll('canvas')) if (!src || c.width * c.height > src.width * src.height) src = c;
    const W = 96, H = 96;
    const t = window.__lumCanvas ?? (window.__lumCanvas = document.createElement('canvas'));
    t.width = W; t.height = H;
    const x = t.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0, W, H);
    const d = x.getImageData(0, 0, W, H).data;
    const lin = window.__lin ?? (window.__lin = Array.from({ length: 256 }, (_, v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }));
    const sums = new Array(10).fill(0);
    for (let j = 0; j < H; j += 1) for (let i = 0; i < W; i += 1) {
      const o = (j * W + i) * 4;
      const y = 0.2126 * lin[d[o]] + 0.7152 * lin[d[o + 1]] + 0.0722 * lin[d[o + 2]];
      sums[0] += y;
      for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) {
        if (i >= a * W / 4 && i < a * W / 4 + W / 2 && j >= b * H / 4 && j < b * H / 4 + H / 2) sums[1 + a * 3 + b] += y;
      }
    }
    return sums.map((v, k) => v / (k === 0 ? W * H : W * H / 4));
  };
`;

/** Frame indices where a series has risen or fallen by at least step since its last turn. */
function turns(series, step = 0.1) {
  const out = [];
  let dir = 0, ext = series[0], lo = series[0], hi = series[0];
  for (let i = 1; i < series.length; i += 1) {
    const v = series[i];
    if (dir === 0) {
      lo = Math.min(lo, v); hi = Math.max(hi, v);
      if (v - lo >= step) { out.push(i); dir = 1; ext = v; } else if (hi - v >= step) { out.push(i); dir = -1; ext = v; }
    } else if (dir > 0) {
      if (v > ext) ext = v; else if (ext - v >= step) { out.push(i); dir = -1; ext = v; }
    } else if (v < ext) ext = v; else if (v - ext >= step) { out.push(i); dir = 1; ext = v; }
  }
  return out;
}

/** Fraction of canvas pixels clipped to white, read back straight after the render. */
const CLIP = `
  window.__clip = () => {
    let src = null;
    for (const c of document.querySelectorAll('canvas')) if (!src || c.width * c.height > src.width * src.height) src = c;
    const t = window.__clipCanvas ?? (window.__clipCanvas = document.createElement('canvas'));
    t.width = src.width; t.height = src.height;
    const x = t.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, t.width, t.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] >= 250 && d[i + 1] >= 250 && d[i + 2] >= 250) n += 1;
    return n / (d.length / 4);
  };
`;

const HELPERS = `
  const g = window.__game;
  if (!window.__fxEvents) {
    window.__fxEvents = [];
    const drain = g.sim.drainEvents.bind(g.sim);
    window.__inject = [];
    g.sim.drainEvents = () => {
      const e = drain();
      if (window.__inject.length) { e.push(...window.__inject); window.__inject.length = 0; }
      for (const x of e) window.__fxEvents.push(x.type);
      return e;
    };
  }
  const h = {
    /** Adds a made-up event to the next step's events. */
    inject(event) { if (!window.__noInject) window.__inject.push(event); },
    /** Stands him dist metres from a trunk's surface on the side towards the island's centre, facing it. */
    faceTree(id, dist, side = 0) {
      const t = g.sim.world.trees[id];
      let ax = -t.x, az = -t.z;
      const l = Math.hypot(ax, az) || 1;
      ax /= l; az /= l;
      if (side) { const c = Math.cos(side), s = Math.sin(side); [ax, az] = [ax * c - az * s, ax * s + az * c]; }
      const r = t.trunkRadius + dist;
      g.teleport(t.x + ax * r, null, t.z + az * r, Math.atan2(-ax, -az));
      const y = g.sim.world.terrainHeight(t.x + ax * t.trunkRadius, t.z + az * t.trunkRadius) + 1.2;
      return { pos: { x: t.x + ax * t.trunkRadius, y, z: t.z + az * t.trunkRadius }, dir: { x: -ax, y: 0, z: -az } };
    },
    nearestTree(shape, x, z) {
      let best = -1, bestD = Infinity;
      for (const t of g.sim.world.trees) {
        if (t.shape !== shape) continue;
        const d = Math.hypot(t.x - x, t.z - z);
        if (d < bestD) { bestD = d; best = t.id; }
      }
      return best;
    },
    /** A point ahead of him: forward metres, right metres and up metres. */
    ahead(forward, right = 0, up = 0) {
      const p = g.sim.player, s = Math.sin(p.yaw), c = Math.cos(p.yaw);
      return { x: p.pos.x + s * forward - c * right, y: p.pos.y + up, z: p.pos.z + c * forward + s * right };
    },
    friend(action, kind, at, id = 0) { h.inject({ type: 'friend', action, pos: at, id, kind }); },
    until(type, max = 240) {
      window.__fxEvents.length = 0;
      for (let i = 0; i < max; i++) {
        g.step(1);
        if (window.__fxEvents.includes(type)) return i;
      }
      throw new Error('no ' + type + ' event');
    },
    untilSpeed(speed, max) {
      for (let i = 0; i < max; i++) { g.step(1); if (g.sim.player.speed >= speed) return i; }
      throw new Error('never reached ' + speed + ' m/s (got ' + g.sim.player.speed.toFixed(1) + ')');
    },
    place(kind, x, z, distance) {
      let best = null, bestD = Infinity;
      for (const t of g.sim.targets) {
        if (t.def.kind !== kind || !t.alive) continue;
        const d = Math.hypot(t.def.pos.x - x, t.def.pos.z - z);
        if (d < bestD) { bestD = d; best = t; }
      }
      if (!best) throw new Error('no ' + kind);
      // Stand on the side facing the open meadow, facing the target.
      let ax = -best.def.pos.x, az = -best.def.pos.z;
      const len = Math.hypot(ax, az) || 1;
      ax /= len; az /= len;
      const px = best.def.pos.x + ax * distance, pz = best.def.pos.z + az * distance;
      g.teleport(px, null, pz, Math.atan2(-ax, -az));
      return best;
    },
  };
`;

// Scenery and friend effects. setup leaves him standing with the camera settled; trigger makes the effect
// start on the next step and runs it, so that frame is moment 0.
const TRUNK = (shape, x, z, dist, side = 0) => ({
  setup: `window.__c = h.faceTree(h.nearestTree(${shape}, ${x}, ${z}), ${dist}, ${side}); g.step(40);`,
  trigger: `const t = g.sim.world.trees[h.nearestTree(${shape}, ${x}, ${z})];
    h.inject({ type: 'clonk', pos: window.__c.pos, dir: window.__c.dir, surface: 'trunk', id: t.id }); g.step(1);`,
});
const FRIEND = (action, kind, forward = 3.5, right = 0) => ({
  setup: `g.teleport(-4, null, 16, 0.4); g.step(40);`,
  trigger: `const a = h.ahead(${forward}, ${right}); a.y = g.sim.world.terrainHeight(a.x, a.z);
    h.friend('${action}', '${kind}', a); g.step(1);`,
});
const FIRE = (dir, origin) => ({
  setup: `g.teleport(-4, null, 16, 0.4); g.step(40);`,
  trigger: `const p = g.sim.player, s = Math.sin(p.yaw), c = Math.cos(p.yaw);
    const o = ${origin};
    const d = ${dir};
    h.inject({ type: 'fire', pos: o, dir: d, range: 26, id: 8 }); g.step(1);`,
  measure: true,
});
const SCENERY = {
  'clonk-big': TRUNK(0, -50, -6, 1.6),
  'clonk-mid': TRUNK(1, 69, 1, 1.6),
  'clonk-small': TRUNK(2, -52, 28, 1.6),
  // A big tree seen from 8 m and from 60 m, where it is drawn with the light far set.
  'clonk-8m': TRUNK(0, -50, -6, 8),
  'clonk-far': TRUNK(0, -50, -6, 60),
  'clonk-mushroom': {
    setup: `const pads = g.sim.world.bouncePads; let pad = pads[0];
      for (const q of pads) if (Math.hypot(q.pos.x, q.pos.z - 20) < Math.hypot(pad.pos.x, pad.pos.z - 20)) pad = q;
      window.__pad = pads.indexOf(pad);
      let ax = -pad.pos.x, az = 20 - pad.pos.z; const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
      const r = pad.radius * 0.42 + 1.4;
      g.teleport(pad.pos.x + ax * r, null, pad.pos.z + az * r, Math.atan2(-ax, -az));
      const y = g.sim.world.terrainHeight(pad.pos.x, pad.pos.z) + 1.2;
      window.__c = { pos: { x: pad.pos.x + ax * pad.radius * 0.42, y, z: pad.pos.z + az * pad.radius * 0.42 }, dir: { x: -ax, y: 0, z: -az } };
      g.step(40);`,
    trigger: `h.inject({ type: 'clonk', pos: window.__c.pos, dir: window.__c.dir, surface: 'mushroom', id: window.__pad }); g.step(1);`,
  },
  'clonk-rock': {
    setup: `g.teleport(4, null, 84, 0); g.step(10);
      const w = g.sim.world, p = g.sim.player;
      let z = p.pos.z; while (w.terrainHeight(4, z) < p.pos.y + 1.2 && z < p.pos.z + 12) z += 0.1;
      g.teleport(4, null, z - 2.2, 0); g.step(40);
      window.__c = { pos: { x: 4, y: g.sim.player.pos.y + 1.2, z }, dir: { x: 0, y: 0, z: 1 } };`,
    trigger: `h.inject({ type: 'clonk', pos: window.__c.pos, dir: window.__c.dir, surface: 'rock', id: -1 }); g.step(1);`,
  },
  // Real swings: in the flowers, among ferns, and at the waterfall pool.
  'whoosh-flowers': {
    setup: `const f = await import('/src/render/world/foliage.ts');
      let best = null, bestC = 0;
      for (let x = -30; x <= 30; x += 1.5) for (let z = 4; z <= 40; z += 1.5) {
        let c = 0; for (let a = -1; a <= 1; a += 0.5) c += f.flowerProbe.cover(x + Math.sin(a) * 2, z + 2 + Math.cos(a) * 2);
        if (c > bestC) { bestC = c; best = [x, z]; }
      }
      window.__cover = bestC / 5;
      g.teleport(best[0], null, best[1], 0); g.step(40);`,
    trigger: `g.input({ whack: true }); h.until('whoosh'); g.input({});`,
  },
  'whoosh-ferns': {
    // The fringe of ferns and big leaves along the foot of the cliff.
    setup: `g.teleport(-12, null, 82.5, 0); g.step(40);`,
    trigger: `g.input({ whack: true }); h.until('whoosh'); g.input({});`,
  },
  'whoosh-pool': {
    setup: `g.teleport(17, null, 81.5, 0); g.step(40);`,
    trigger: `g.input({ whack: true }); h.until('whoosh'); g.input({});`,
  },
  'canopy-fly': {
    setup: `const t = g.sim.world.trees[h.nearestTree(2, -52, 28)];
      const pads = new Float32Array(10);
      const f = await import('/src/render/world/foliage.ts');
      f.canopyPads(t, pads);
      const cy = pads[1] + 0.2;
      window.__fly = { x: pads[0] - 14, y: cy, z: pads[2] };
      g.teleport(window.__fly.x, cy, window.__fly.z, Math.PI / 2);
      const p = g.sim.player;
      window.__tick = () => { p.mode = 'air'; p.vel.x = 16; p.vel.y = 0; p.vel.z = 0; p.speed = 16; p.pos.y = window.__fly.y; };
      for (let i = 0; i < 25; i++) { window.__tick(); g.step(1); }`,
    trigger: `window.__fxEvents.length = 0; for (let i = 0; i < 60; i++) { window.__tick(); g.step(1);
      const p = g.sim.player.pos; if (p.x > window.__fly.x + 14 - 3) break; }`,
  },
  'bop-capybara': FRIEND('bop', 'capybara'),
  'bop-leopard': FRIEND('bop', 'leopard'),
  'bop-dragon': FRIEND('bop', 'dragon', 5),
  'bounce-leopard': FRIEND('bounce', 'leopard'),
  'join-capybara': FRIEND('join', 'capybara'),
  'pounce-leopard': FRIEND('pounce', 'leopard', 4, 2),
  'arrive-leopard': FRIEND('arrive', 'leopard', 4, -1),
  'mount-dragon': FRIEND('mount', 'dragon', 4),
  'hop-capybara': {
    setup: `g.teleport(-4, null, 16, 0.4); g.step(40);
      const a = h.ahead(4, 1.5); const y = g.sim.world.terrainHeight(a.x, a.z);
      window.__pal = { id: 0, kind: 'capybara', variant: 0, scale: 1, pos: { x: a.x, y: y + 2.4, z: a.z }, vel: { x: 0, y: 1, z: 0 }, yaw: 0, pitch: 0, bank: 0,
        mode: 'follow', modeTime: 0, speed: 0, sinceBop: 99, bopDir: { x: 0, y: 0, z: 1 }, sinceFire: 99 };
      g.sim.friends.push(window.__pal);`,
    trigger: `const q = window.__pal, w = g.sim.world;
      window.__tick = () => { q.vel.y -= 25 / 60; q.pos.y += q.vel.y / 60; const gy = w.terrainHeight(q.pos.x, q.pos.z);
        if (q.pos.y <= gy) { q.pos.y = gy; q.vel.y = 0; } };
      window.__fxEvents.length = 0;
      for (let i = 0; i < 90; i++) { const was = q.pos.y; window.__tick(); g.step(1); if (q.vel.y === 0 && was > q.pos.y - 0.001 && i > 2) break; }`,
  },
  // Fire straight away from the camera (as when riding), across the view, and coming back at it.
  'fire-behind': FIRE('{ x: s, y: 0.05, z: c }', '{ x: p.pos.x + s * 2, y: p.pos.y + 2.2, z: p.pos.z + c * 2 }'),
  'fire-side': FIRE('{ x: -c, y: 0, z: s }', '{ x: p.pos.x + s * 9 + c * 8, y: p.pos.y + 2, z: p.pos.z + c * 9 - s * 8 }'),
  'fire-towards': FIRE('{ x: -s * 0.95, y: -0.1, z: -c * 0.95 }', '{ x: p.pos.x + s * 24, y: p.pos.y + 3, z: p.pos.z + c * 24 }'),
  'fire-air': {
    setup: `g.teleport(-4, 40, 16, 0.4);
      g.input({ jump: true }); g.step(2); g.input({}); g.step(4); g.input({ jump: true }); g.step(2); g.input({}); g.step(30);`,
    trigger: `const p = g.sim.player, s = Math.sin(p.yaw), c = Math.cos(p.yaw);
      h.inject({ type: 'fire', pos: { x: p.pos.x + s * 2.5, y: p.pos.y + 0.6, z: p.pos.z + c * 2.5 }, dir: { x: s, y: -0.05, z: c }, range: 26, id: 8 }); g.step(1);`,
    measure: true,
  },
};
const SCENERY_MOMENTS = [50, 150, 400, 1000];

/** Share of the screen that differs from a stored frame, and how much its mean brightness rose. */
const DIFF = `
  window.__grab = () => {
    let src = null;
    for (const c of document.querySelectorAll('canvas')) if (!src || c.width * c.height > src.width * src.height) src = c;
    const W = 160, H = 90;
    const t = window.__diffCanvas ?? (window.__diffCanvas = document.createElement('canvas'));
    t.width = W; t.height = H;
    const x = t.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0, W, H);
    return x.getImageData(0, 0, W, H).data;
  };
  window.__snap = () => { window.__base = window.__grab().slice(); };
  window.__diff = (control) => {
    const d = window.__grab(), b = control ?? window.__base;
    let changed = 0, lum = 0, n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const e = Math.abs(d[i] - b[i]) + Math.abs(d[i + 1] - b[i + 1]) + Math.abs(d[i + 2] - b[i + 2]);
      if (e > 60) changed += 1;
      lum += (0.2126 * (d[i] - b[i]) + 0.7152 * (d[i + 1] - b[i + 1]) + 0.0722 * (d[i + 2] - b[i + 2])) / 255;
    }
    return [changed / n, lum / n];
  };
`;

/** Captures three's scene and renderer as they are made, for the budget report. */
const DEVTOOLS = `
  window.__scenes = [];
  window.__THREE_DEVTOOLS__ = new EventTarget();
  window.__THREE_DEVTOOLS__.addEventListener('observe', (e) => { if (e.detail && e.detail.isScene) window.__scenes.push(e.detail); });
`;

const BUDGET_SPOTS = [
  ['spawn', 0, 22, 0], ['meadow-west', -40, 20, -1.2], ['forest-west', -100, 60, -Math.PI / 2], ['jungle', 70, 20, Math.PI / 2], ['ridge', 3, 110, Math.PI],
];

// Own dependency cache, so nothing is written into the shared node_modules.
const server = await createServer({ root, logLevel: 'error', cacheDir: join(root, 'shots', '.vite-fx'), server: { port: 5198, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors = [];
const t0 = Date.now();
try {
  if (flash) {
    for (const name of Object.keys(FLASH).filter((n) => !only || only.includes(n))) {
      const run = FLASH[name];
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
      page.on('pageerror', (e) => errors.push(`${name}: pageerror: ${e.message}`));
      await page.goto(`${base}?debug`);
      await page.waitForFunction(() => Boolean(window.__game), null, { timeout: 60000 });
      const started = Date.now();
      await page.evaluate(`(() => { ${HELPERS}; ${LUM}; g.start(); g.input({}); ${run.setup}; window.__drive = ${run.drive}; })()`);
      // Two game frames per sample: 30 samples a second.
      const series = await page.evaluate((frames) => {
        const out = [];
        for (let f = 0; f < frames; f += 2) { window.__drive(f); window.__game.step(2); out.push(window.__lum()); }
        return out;
      }, flashFrames ?? run.frames);
      // The raw series, for a closer look: one row per sample, screen mean then the nine windows.
      writeFileSync(join(outDir, `flash-${name}${tag}.json`), JSON.stringify(series.map((v) => v.map((x) => Number(x.toFixed(4))))));
      const seen = await page.evaluate(() => { const c = {}; for (const t of window.__fxEvents) c[t] = (c[t] ?? 0) + 1; return c; });
      const labels = ['screen', ...Array.from({ length: 9 }, (_, k) => `window ${Math.floor(k / 3)},${k % 3}`)];
      let worst = { flashes: 0, turns: 0, at: 0, label: labels[0] };
      for (let r = 0; r < labels.length; r += 1) {
        const ts = turns(series.map((v) => v[r]));
        for (let a = 0; a < ts.length; a += 1) {
          let n = 0;
          while (a + n < ts.length && ts[a + n] - ts[a] < 30) n += 1;
          if (n > worst.turns) worst = { flashes: Math.floor(n / 2), turns: n, at: ts[a] / 30, label: labels[r] };
        }
      }
      const screen = series.map((v) => v[0]);
      let swing = 0;
      for (let i = 0; i + 30 <= screen.length; i += 1) {
        const w = screen.slice(i, i + 30);
        swing = Math.max(swing, Math.max(...w) - Math.min(...w));
      }
      let step = 0;
      for (let i = 1; i < series.length; i += 1) for (let r = 0; r < labels.length; r += 1) step = Math.max(step, Math.abs(series[i][r] - series[i - 1][r]));
      console.log(`${('flash ' + name).padEnd(16)} ${String(Date.now() - started).padStart(6)} ms  ${series.length} samples  most in 1 s: ${worst.turns} rises/falls (${worst.flashes} flashes) in ${worst.label} at ${worst.at.toFixed(1)} s; biggest 1 s swing of screen mean ${screen.length ? swing.toFixed(3) : 0}, biggest frame step in any window ${step.toFixed(3)}, screen mean ${Math.min(...screen).toFixed(3)} to ${Math.max(...screen).toFixed(3)}; events ${['whoosh', 'hit', 'slam', 'allGongs', 'festivalEnd'].map((t) => `${t} ${seen[t] ?? 0}`).join(', ')}`);
      await context.close();
    }
  }
  const calm = args.includes('--calm');
  const low = args.includes('--low');
  const sceneryContext = async (name) => {
    const context = await browser.newContext({ viewport: { width, height }, ...(low ? { hasTouch: true, isMobile: true } : {}) });
    await context.addInitScript(`${DEVTOOLS}; ${calm ? `localStorage.setItem('sloth-basher-settings', JSON.stringify({ preset: 'calm', thrill: 0, shake: 0, hitStop: false, sound: 0, music: 0, buzz: false, tilt: false }));` : ''}`);
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${name}: pageerror: ${e.message}`));
    await page.goto(`${base}?debug`);
    await page.waitForFunction(() => Boolean(window.__game), null, { timeout: 60000 });
    await page.evaluate(`(() => { ${HELPERS}; ${DIFF}; window.__h = h; g.start(); g.input({}); })()`);
    return { context, page };
  };
  const ctag = `${tag}${calm ? '-calm' : ''}${low ? '-low' : ''}`;
  if (args.includes('--budget')) {
    const { context, page } = await sceneryContext('budget');
    for (const [label, x, z, yaw] of BUDGET_SPOTS) {
      const report = await page.evaluate(([x, z, yaw]) => {
        const g = window.__game;
        g.teleport(x, null, z, yaw); g.step(30);
        const total = g.stats();
        const scene = window.__scenes.reduce((a, b) => (b.children.length > a.children.length ? b : a));
        const parts = [];
        const measure = (object, label) => {
          if (!object.visible) return;
          object.visible = false; g.step(1); const s = g.stats(); object.visible = true;
          parts.push([label, total.triangles - s.triangles, total.drawCalls - s.drawCalls]);
        };
        for (const child of scene.children) {
          measure(child, child.name || child.type);
          if (child.name === 'foliage' || child.name === 'fx' || child.name === 'islands' || child.name === 'mushrooms') {
            for (const inner of child.children) measure(inner, `  ${child.name}/${inner.name || inner.type}`);
          }
        }
        g.step(1);
        return { total: [total.triangles, total.drawCalls, total.tier], parts };
      }, [x, z, yaw]);
      console.log(`${label}: ${report.total[0]} triangles, ${report.total[1]} calls, tier ${report.total[2]}`);
      for (const [name, tris, calls] of report.parts) if (tris > 2000 || calls > 0) console.log(`  ${name.padEnd(36)} ${String(tris).padStart(7)} tris ${String(calls).padStart(3)} calls`);
    }
    await context.close();
  }
  if (args.includes('--scenery')) {
    for (const name of Object.keys(SCENERY).filter((n) => !only || only.includes(n))) {
      const scene = SCENERY[name];
      // Fire is measured against the same run without the breath, frame for frame, so a moving camera
      // does not count as fire.
      const control = [];
      if (scene.measure) {
        const run = await sceneryContext(`${name} control`);
        await run.page.evaluate(`(async () => { const g = window.__game, h = window.__h; window.__noInject = true; ${scene.setup} })()`);
        await run.page.evaluate(() => window.__game.step(1));
        await run.page.evaluate(`(() => { const g = window.__game, h = window.__h; ${scene.trigger} })()`);
        for (let f = 0; f < 60; f += 1) control.push(await run.page.evaluate((f) => { window.__tick?.(f); window.__game.step(1); return Array.from(window.__grab()); }, f));
        await run.context.close();
      }
      const { context, page } = await sceneryContext(name);
      const started = Date.now();
      await page.evaluate(`(async () => { const g = window.__game, h = window.__h; ${scene.setup} })()`);
      const files = [];
      const shoot = async (label) => {
        const file = join(outDir, `${name}${ctag}-${label}.png`);
        await page.screenshot({ path: file, timeout: 120000 });
        files.push([file, label]);
      };
      // The canvas only holds its picture straight after a render, so step once and read it in one go.
      await page.evaluate(() => { window.__game.step(1); window.__snap(); });
      await shoot('before');
      await page.evaluate(`(() => { const g = window.__game, h = window.__h; ${scene.trigger} })()`);
      const frames = SCENERY_MOMENTS.map((ms) => Math.round(ms * 60 / 1000));
      let at = 0;
      let note = '';
      const series = [];
      for (let k = 0; k < frames.length; k += 1) {
        while (at < frames[k]) {
          const v = await page.evaluate(([f, c]) => { window.__tick?.(f); window.__game.step(1); return window.__diff(c ? Uint8ClampedArray.from(c) : undefined); }, [at, control[at] ?? null]);
          if (scene.measure) series.push(v);
          at += 1;
        }
        await shoot(`${String(SCENERY_MOMENTS[k]).padStart(4, '0')}ms`);
      }
      if (scene.measure) {
        const cover = series.map((v) => v[0]);
        const over = cover.filter((c) => c > 0.25).length;
        note = `  changed max ${(Math.max(...cover) * 100).toFixed(1)}% of screen, frames over 25%: ${over} (${(over / 60).toFixed(2)} s), mean brightness change ${Math.min(...series.map((v) => v[1])).toFixed(3)} to ${Math.max(...series.map((v) => v[1])).toFixed(3)}`;
      }
      const info = await page.evaluate(() => { const s = window.__game.stats(); return `calls ${s.drawCalls} tris ${s.triangles} ${s.tier} ${s.playerMode}${window.__cover !== undefined ? ' cover ' + window.__cover.toFixed(2) : ''} events ${[...new Set(window.__fxEvents)].join(',')}`; });
      console.log(`${name.padEnd(16)} ${String(Date.now() - started).padStart(6)} ms  ${info}${note}`);
      const cols = 5;
      const cw = Math.round(2400 / cols);
      const ch = Math.round(cw * height / width);
      const cells = files.map(([f, label]) => `<figure><img src="data:image/png;base64,${readFileSync(f).toString('base64')}"><figcaption>${name}${ctag} ${label}</figcaption></figure>`).join('');
      const sheet = await context.newPage();
      await sheet.setViewportSize({ width: cols * cw, height: ch + 20 });
      await sheet.setContent(`<style>body{margin:0;background:#111;display:grid;grid-template-columns:repeat(${cols},${cw}px)}figure{margin:0}img{width:${cw}px;height:${ch}px;display:block}figcaption{height:20px;color:#fff;font:14px sans-serif;padding-left:6px}</style>${cells}`);
      writeFileSync(join(outDir, `${name}${ctag}-sheet.png`), await sheet.screenshot({ fullPage: true }));
      await context.close();
    }
  }
  const names = flash || sceneryMode ? [] : Object.keys(effects).filter((n) => !only || only.includes(n));
  for (const name of names) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${name}: pageerror: ${e.message}`));
    await page.goto(`${base}?debug`);
    await page.waitForFunction(() => Boolean(window.__game), null, { timeout: 60000 });
    const started = Date.now();
    await page.evaluate(`(() => { ${HELPERS}; ${CLIP}; g.start(); g.input({}); ${effects[name]} })()`);
    const list = moments(name);
    const frames = list.map((ms) => Math.round(ms * 60 / 1000));
    const files = [];
    const clipped = [];
    let at = 0;
    for (let k = 0; k < frames.length; k += 1) {
      if (clip) {
        while (at < frames[k]) { clipped.push(await page.evaluate((f) => { window.__tick?.(f); window.__game.step(1); return window.__clip(); }, at)); at += 1; }
      } else {
        const n = frames[k] - at;
        if (n > 0) await page.evaluate(([from, count]) => { for (let i = 0; i < count; i += 1) { window.__tick?.(from + i); window.__game.step(1); } }, [at, n]);
        at = frames[k];
      }
      const file = join(outDir, `${name}${tag}-${String(list[k]).padStart(3, '0')}.png`);
      await page.screenshot({ path: file, timeout: 120000 });
      files.push(file);
    }
    const stats = await page.evaluate(() => window.__game.stats());
    const agl = await page.evaluate(() => { const g = window.__game, q = g.sim.player.pos; return q.y - g.sim.world.groundHeight(q.x, q.y + 0.5, q.z); });
    let note = '';
    if (clip) {
      const worst = Math.max(...clipped), least = Math.min(...clipped);
      note = `  white max ${(worst * 100).toFixed(2)}% (least ${(least * 100).toFixed(2)}%), frames over least+2%: ${clipped.filter((c) => c > least + 0.02).length}`;
      const over = clipped.flatMap((c, i) => (c > least + 0.02 ? [`${i + 1}:${(c * 100).toFixed(1)}`] : []));
      if (over.length) note += ` [${over.join(' ')}]`;
    }
    console.log(`${name.padEnd(14)} ${String(Date.now() - started).padStart(6)} ms  calls ${stats.drawCalls}  tris ${stats.triangles}  ${stats.playerMode} ${stats.speed} m/s y ${Number(stats.y).toFixed(1)} agl ${Number(agl).toFixed(1)}${note}`);
    // Contact sheet, each cell labelled with its moment: three across for six, more across for longer runs.
    const cols = files.length > 6 ? (width > height ? 4 : 8) : (width > height ? 3 : 6);
    const cw = Math.round(1920 / cols);
    const ch = Math.round(cw * height / width);
    const cells = files.map((f, k) => `<figure><img src="data:image/png;base64,${readFileSync(f).toString('base64')}"><figcaption>${name}${tag} ${list[k]} ms</figcaption></figure>`).join('');
    const sheet = await context.newPage();
    await sheet.setViewportSize({ width: cols * cw, height: Math.ceil(files.length / cols) * (ch + 20) });
    await sheet.setContent(`<style>body{margin:0;background:#111;display:grid;grid-template-columns:repeat(${cols},${cw}px)}figure{margin:0;position:relative}img{width:${cw}px;height:${ch}px;display:block}figcaption{height:20px;color:#fff;font:14px sans-serif;padding-left:6px}</style>${cells}`);
    writeFileSync(join(outDir, `${name}${tag}-sheet.png`), await sheet.screenshot({ fullPage: true }));
    await context.close();
  }
} catch (error) {
  errors.push(String(error?.stack ?? error));
} finally {
  await browser.close();
  await server.close();
}
console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
