// Throwaway harness for the toys: node dev/toy-shot.mjs [--sheet] [--only a,b] [--cell 320] [--ratio 2] [--budget] [--list]
// Serves the repo with Vite and a virtual studio page (nothing is written to the tree) that builds the real
// stage, world, friends, sloth and the toys view, and drives the toys from scripted ToyState arrays with a
// small stand-in simulation, so every state can be posed at will. Shots go to shots/toys/; --sheet writes
// the contact sheet to dev-shots/toys.png at --ratio (default 2) times the cell size. --budget reports the
// toys' triangles and draw calls at a few spots, on both tiers, and the shader programs before and after.
// --play a,b (or --play all) instead plays the built game (run `npm run build` first) through its debug hooks
// with the real simulation, and saves strips of frames from the player's own camera to shots/toys/play/.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';


const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const cell = Number(opt('--cell') ?? 320);
const ratio = Number(opt('--ratio') ?? 2);
const outDir = join(root, 'shots', 'toys');
mkdirSync(outDir, { recursive: true });

const STUDIO = String.raw`
import { Color, Group, Vector3 } from 'three';
import { createStage } from '/src/render/stage.ts';
import { createWorld } from '/src/sim/world.ts';
import { createSim } from '/src/sim/sim.ts';
import { createWorldViews } from '/src/render/world/index.ts';
import { createFriends } from '/src/render/friends/index.ts';
import { createSloth } from '/src/render/sloth/index.ts';
import { createToysView, ARTS } from '/src/render/toys/index.ts';

const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const stage = createStage(canvas, { tier: 'high', isTouch: false, devicePixelRatio: 1 });
const world = createWorld();
const sim = createSim(world);
const worldViews = createWorldViews(world, 'high');
for (const v of worldViews) stage.scene.add(v.object);

// One capybara and the sloth beside the toys, for scale and family likeness.
const capy = { id: 0, kind: 'capybara', variant: 0, scale: 1, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0,
  mode: 'idle', modeTime: 5, speed: 0, sinceBop: 1e6, bopDir: { x: 0, y: 0, z: 1 }, sinceFire: 1e6 };
const friendStates = [capy];
const friends = createFriends(friendStates, 'high');
stage.scene.add(friends.object);
const sloth = createSloth(friends);
stage.scene.add(sloth.object);

const COUNTS = { drum: 5, bellflower: 6, jelly: 4, melon: 4, lantern: 8, popcorn: 3, cloud: 4, puffer: 4 };
const FLYING = { lantern: 1, popcorn: 1, cloud: 1, puffer: 1 };
const SCALE = { drum: [1.15, 1.05, 1, 0.92, 0.85] };
const ground = (x, z) => world.groundHeight(x, 40, z);

// Toys laid out in the meadow, kind by kind, facing the spawn (-Z).
function makeToys() {
  const toys = [];
  let id = 0;
  let row = 0;
  for (const [kind, n] of Object.entries(COUNTS)) {
    for (let i = 0; i < n; i += 1) {
      const x = (i - (n - 1) / 2) * (kind === 'lantern' ? 3.4 : 4.2);
      const z = 14 + row * 7;
      const y = FLYING[kind] ? ground(x, z) + 10 : ground(x, z);
      const scale = SCALE[kind]?.[i] ?? 1;
      toys.push({ id: id++, kind, variant: i, scale, home: { x, y, z }, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: Math.PI,
        sinceWhack: 1e6, sinceFire: 1e6, hitDir: { x: 0, y: 0, z: 1 }, charge: kind === 'popcorn' ? 1 : 0, script: {} });
    }
    row += 1;
  }
  return toys;
}

let toys = makeToys();
let view = null;
let tier = 'high';
let time = 0;
let pending = [];
const pose = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0 };
const player = sim.player;

function rebuild() {
  if (view) {
    stage.scene.remove(view.object);
    view.object.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  }
  view = createToysView(toys, tier);
  stage.scene.add(view.object);
}

function toyEvent(t, action, strength) {
  pending.push({ type: 'toy', action, kind: t.kind, variant: t.variant, pos: { ...t.pos }, dir: { ...t.hitDir }, id: t.id, strength });
}

/** Stand-in for the simulation, enough to see every reaction. */
function stepToys(dt) {
  for (const t of toys) {
    const s = t.script;
    t.sinceWhack += dt;
    t.sinceFire += dt;
    const h = t.home;
    if (s.answer !== undefined) {
      s.answer -= dt;
      if (s.answer <= 0) { s.answer = undefined; t.sinceWhack = 0; toyEvent(t, 'whack', 0.5); }
    }
    if (t.kind === 'jelly') {
      const since = Math.min(t.sinceWhack, t.sinceFire);
      t.charge = Math.max(0, 1 - since / 2.5);
    } else if (t.kind === 'melon') {
      const g = ground(t.pos.x, t.pos.z);
      t.vel.y -= 25 * dt;
      t.pos.x += t.vel.x * dt; t.pos.y += t.vel.y * dt; t.pos.z += t.vel.z * dt;
      if (t.pos.y <= g) {
        t.pos.y = g;
        if (t.vel.y < -2.5) { toyEvent(t, 'bounce', Math.min(1, -t.vel.y / 14)); t.vel.y = -t.vel.y * 0.42; }
        else t.vel.y = 0;
        const k = Math.exp(-1.4 * dt);
        t.vel.x *= k; t.vel.z *= k;
      }
    } else if (t.kind === 'lantern' || t.kind === 'popcorn' || t.kind === 'cloud' || t.kind === 'puffer') {
      if (t.kind === 'lantern') t.charge = Math.max(0, t.charge - dt / 40);
      if (t.kind === 'cloud') t.charge = Math.max(0, t.charge - dt / 12);
      if (t.kind === 'popcorn') {
        if (t.sinceFire > 0.45 && t.sinceFire < 1.9 && t.charge > 0) {
          t.charge = Math.max(0, t.charge - dt / 1.4);
          s.pop = (s.pop ?? 0) + dt;
          if (s.pop > 0.15) { s.pop = 0; toyEvent(t, 'pop', 0.8); }
        }
        if (t.charge === 0 && t.sinceFire > 9.9) t.charge = 1;
      }
      let rise = 0;
      if (t.kind === 'puffer') {
        if (t.sinceWhack < 2.2) {
          // As the real one: it empties over the whizz, then blows itself up again in 0.9 s.
          t.charge = Math.min(1, t.sinceWhack / 2.2);
          const a = t.sinceWhack * 5.5;
          t.vel.x = Math.cos(a) * 10; t.vel.y = Math.sin(a * 1.7) * 4; t.vel.z = Math.sin(a) * 10;
        } else {
          t.charge = Math.max(0, t.charge - dt / 0.9);
          t.vel.x *= Math.exp(-3 * dt); t.vel.y *= Math.exp(-3 * dt); t.vel.z *= Math.exp(-3 * dt);
          t.vel.x += (h.x - t.pos.x) * 2 * dt; t.vel.y += (h.y - t.pos.y) * 2 * dt; t.vel.z += (h.z - t.pos.z) * 2 * dt;
        }
        rise = t.sinceFire < 6 ? 5 * Math.min(1, t.sinceFire / 1.5) * (1 - Math.max(0, (t.sinceFire - 4) / 2)) : 0;
        t.pos.x += t.vel.x * dt; t.pos.y += t.vel.y * dt; t.pos.z += t.vel.z * dt;
        if (t.sinceWhack >= 2.2) t.pos.y += ((h.y + rise) - t.pos.y) * Math.min(1, dt * 2);
      } else {
        // Drift round home; a bop pushes it away and it comes back.
        if (t.sinceWhack < 0.02) { t.vel.x = t.hitDir.x * 4; t.vel.y = 1; t.vel.z = t.hitDir.z * 4; }
        t.vel.x *= Math.exp(-1.5 * dt); t.vel.y *= Math.exp(-1.5 * dt); t.vel.z *= Math.exp(-1.5 * dt);
        const tx = h.x + Math.sin(time * 0.3 + t.id) * 0.6, ty = h.y + Math.sin(time * 0.5 + t.id) * 0.3, tz = h.z + Math.cos(time * 0.3 + t.id) * 0.6;
        t.vel.x += (tx - t.pos.x) * 0.8 * dt; t.vel.y += (ty - t.pos.y) * 0.8 * dt; t.vel.z += (tz - t.pos.z) * 0.8 * dt;
        t.pos.x += t.vel.x * dt; t.pos.y += t.vel.y * dt; t.pos.z += t.vel.z * dt;
      }
    }
  }
}

function whack(t, dir = { x: 0.35, y: 0, z: 0.94 }, strength = 1) {
  const l = Math.hypot(dir.x, dir.y, dir.z);
  t.hitDir = { x: dir.x / l, y: dir.y / l, z: dir.z / l };
  t.sinceWhack = 0;
  if (t.kind === 'melon') { t.vel.x = t.hitDir.x * 17; t.vel.y = 10; t.vel.z = t.hitDir.z * 17; }
  if (t.kind === 'bellflower') {
    for (const o of toys) if (o !== t && o.kind === 'bellflower' && Math.hypot(o.pos.x - t.pos.x, o.pos.z - t.pos.z) < 5) o.script.answer = 0.12;
  }
  toyEvent(t, 'whack', strength);
}

function fire(t) {
  t.hitDir = { x: 0, y: 0, z: 1 };
  t.sinceFire = 0;
  if (t.kind === 'lantern' || t.kind === 'cloud') t.charge = 1;
  if (t.kind === 'jelly' || t.kind === 'drum' || t.kind === 'bellflower') t.sinceWhack = 0;
  if (t.kind === 'melon') { t.vel.x = 0; t.vel.y = 10; t.vel.z = 17; }
  toyEvent(t, 'fire', 1);
}

const camera = stage.camera;
const settings = { thrill: 0.6, shake: 0.7, sound: 0.7, music: 0.5, hitStop: true, buzz: false, tilt: false, preset: 'fun' };

function frame(dt, steps = 1) {
  // Events raised since the last frame (by a scripted whack, or by the stand-in simulation) are this frame's.
  for (let i = 0; i < steps; i += 1) { stepToys(1 / 60); time += 1 / 60; }
  const f = { sim, player, pose, friends: friendStates, dt, realDt: dt, time, steps: 1, alpha: 1, camera, settings, events: pending, tier };
  for (const v of worldViews) v.update(f);
  friends.update(f);
  view.update(f);
  sloth.update(f);
  pending = [];
}

function run(seconds) {
  const n = Math.round(seconds * 60);
  for (let i = 0; i < n; i += 1) frame(1 / 60);
}

function find(kind, i = 0) { return toys.filter((t) => t.kind === kind)[i]; }

function centreOf(t) {
  const art = ARTS[t.kind];
  return new Vector3(t.pos.x, t.pos.y + art.centreY * t.scale, t.pos.z);
}

/** az 0 looks at the toy's face (it faces -Z). */
function aim(t, az, dist, height, fov, lookUp = 0) {
  const c = centreOf(t);
  const a = Math.PI + (az * Math.PI) / 180;
  camera.position.set(c.x + Math.sin(a) * dist, c.y + height, c.z + Math.cos(a) * dist);
  camera.up.set(0, 1, 0);
  camera.lookAt(c.x, c.y + lookUp, c.z);
  camera.fov = fov;
  camera.updateProjectionMatrix();
  stage.followShadow(c);
}

/** Where the sloth would be: in front of the camera, a few metres short of the toy. */
function standPlayer(t, az, along) {
  const c = centreOf(t);
  const a = Math.PI + (az * Math.PI) / 180;
  const x = t.pos.x + Math.sin(a) * along, z = t.pos.z + Math.cos(a) * along;
  const flying = FLYING[t.kind];
  pose.pos = { x, y: flying ? c.y - 1.2 : ground(x, z), z };
  pose.yaw = a + Math.PI;
  player.pos.x = pose.pos.x; player.pos.y = pose.pos.y; player.pos.z = pose.pos.z; player.yaw = pose.yaw;
  player.mode = flying ? 'glide' : 'ground';
  capy.pos = { x: x + 2.2, y: ground(x + 2.2, z + 1), z: z + 1 };
  capy.yaw = a + Math.PI + 0.5;
}

const CAMS = {
  close: (t) => { const r = ARTS[t.kind].radius * t.scale; standPlayer(t, 30, 30); aim(t, 12, 3.4 * r + 0.6, 0.25 * r, 34); },
  three: (t) => { const r = ARTS[t.kind].radius * t.scale; standPlayer(t, 30, 30); aim(t, 40, 4.4 * r + 1, 1.2 * r, 34); },
  play: (t) => {
    standPlayer(t, 18, 3.8);
    const p = pose.pos;
    const c = centreOf(t);
    const a = Math.PI + (18 * Math.PI) / 180;
    camera.position.set(p.x + Math.sin(a) * 6.4, p.y + 2.7, p.z + Math.cos(a) * 6.4);
    camera.lookAt((p.x * 0.6 + c.x * 0.4), p.y + 1.3, (p.z * 0.6 + c.z * 0.4));
    camera.fov = 60;
    camera.updateProjectionMatrix();
    stage.followShadow(p);
  },
  far: (t) => {
    standPlayer(t, 10, 20);
    const p = pose.pos;
    const a = Math.PI + (10 * Math.PI) / 180;
    camera.position.set(p.x + Math.sin(a) * 6.4, p.y + 2.7, p.z + Math.cos(a) * 6.4);
    camera.lookAt(t.pos.x, t.pos.y + 1, t.pos.z);
    camera.fov = 60;
    camera.updateProjectionMatrix();
    stage.followShadow(p);
  },
};

function finale(t) {
  for (const o of toys) if (o.kind === t.kind) { if (t.kind === 'lantern') o.charge = 1; }
  pending.push({ type: 'toy', action: 'finale', kind: t.kind, variant: 0, pos: { ...t.pos }, dir: { x: 0, y: 0, z: 1 }, id: t.id, strength: 1 });
  frame(1 / 60);
}

const STATES = {
  finale: (t) => { run(1.4); finale(t); run(t.kind === 'lantern' ? 2.2 : 0.5); },
  finale2: (t) => { run(1.4); finale(t); run(t.kind === 'lantern' ? 3.6 : 1.1); },
  idle: (t) => { run(1.6); },
  struck: (t) => { run(1.4); whack(t); frame(1 / 60); },
  mid: (t) => { run(1.4); whack(t); run(t.kind === 'melon' ? 0.7 : t.kind === 'puffer' ? 0.9 : 0.3); },
  late: (t) => { run(1.4); whack(t); run(t.kind === 'cloud' ? 1.5 : 1.3); },
  fire: (t) => { run(1.4); fire(t); run(t.kind === 'popcorn' ? 0.9 : t.kind === 'puffer' ? 1.6 : 1.2); },
  afterFire: (t) => { run(1.4); fire(t); run(t.kind === 'popcorn' ? 3.0 : 4.0); },
};

function setup(name) {
  // name: kind-state-cam[-low][-i]
  const parts = name.split('-');
  const [kind, state, cam] = parts;
  tier = parts.includes('low') ? 'low' : 'high';
  stage.setTier(tier);
  const index = Number(parts.find((p) => /^[0-9]$/.test(p)) ?? 0);
  toys = makeToys();
  time = 0;
  rebuild();
  const t = find(kind, index);
  CAMS[cam](t);
  const timed = /^([wf])([0-9]+)$/.exec(state);
  if (timed) {
    run(1.4);
    if (timed[1] === 'w') whack(t); else fire(t);
    const n = Number(timed[2]);
    for (let i = 0; i < n; i += 1) frame(1 / 60);
  } else STATES[state](t);
  CAMS[cam](t);
  // One more frame with the final camera, so culling and level of detail match it (none after a
  // timed whack, which counts its own frames).
  if (!timed) frame(1 / 60);
  return t;
}

function shot(name, w, h) {
  setup(name);
  stage.resize(w, h, 1, 1);
  stage.render();
  return canvas.toDataURL('image/png');
}

async function sheet(names, cellW, cols, r) {
  const rows = Math.ceil(names.length / cols);
  const c = document.createElement('canvas');
  c.width = cols * cellW * r;
  c.height = rows * cellW * r;
  const g = c.getContext('2d');
  for (let i = 0; i < names.length; i += 1) {
    const url = shot(names[i], cellW * r, cellW * r);
    const img = new Image();
    img.src = url;
    await img.decode();
    const x = (i % cols) * cellW * r, y = Math.floor(i / cols) * cellW * r;
    g.drawImage(img, x, y);
    g.font = (13 * r) + 'px sans-serif';
    const w = g.measureText(names[i]).width + 10 * r;
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(x, y, w, 19 * r);
    g.fillStyle = '#fff';
    g.fillText(names[i], x + 5 * r, y + 14 * r);
  }
  return c.toDataURL('image/png');
}

/** Toys' triangles and draws, colour pass only, from a few spots on both tiers. */
function budget() {
  const out = {};
  const info = stage.renderer.info;
  const programs0 = info.programs.length;
  for (const tr of ['high', 'low']) {
    tier = tr;
    stage.setTier(tr);
    toys = makeToys();
    rebuild();
    for (const spot of ['spawn', 'middle', 'above']) {
      const p = spot === 'spawn' ? [0, 2.5, 2] : spot === 'middle' ? [0, 3, 22] : [0, 30, 0];
      pose.pos = { x: 0, y: ground(0, 6), z: 6 };
      camera.position.set(p[0], ground(p[0], p[2]) + p[1], p[2]);
      camera.lookAt(0, ground(0, 30) + 4, 34);
      camera.fov = 60;
      camera.updateProjectionMatrix();
      run(0.5);
      for (const tt of toys) if (tt.kind === 'popcorn') fire(tt);
      for (const tt of toys) if (tt.kind === 'cloud' || tt.kind === 'bellflower') whack(tt);
      run(0.7);
      stage.resize(960, 540, 1, 1);
      const hidden = [];
      for (const o of stage.scene.children) if (o !== view.object && o.visible && !o.isLight) { hidden.push(o); o.visible = false; }
      const bg = stage.scene.background;
      stage.renderer.shadowMap.autoUpdate = false;
      info.autoReset = false;
      info.reset();
      stage.render();
      out[tr + '-' + spot] = { triangles: info.render.triangles, calls: info.render.calls, viewTriangles: view.stats.triangles, near: view.stats.near, drawn: view.stats.drawn, fxMax: view.stats.effects };
      info.autoReset = true;
      stage.renderer.shadowMap.autoUpdate = true;
      for (const o of hidden) o.visible = true;
      stage.scene.background = bg;
    }
  }
  // Everything that can happen, then count programs again.
  stage.render();
  const before = info.programs.length;
  for (const tt of toys) { whack(tt); }
  run(0.5);
  for (const tt of toys) { fire(tt); }
  run(2.5);
  pending.push({ type: 'toy', action: 'finale', kind: 'lantern', variant: 0, pos: { ...toys[0].pos }, dir: { x: 0, y: 0, z: 1 }, id: toys.find((t) => t.kind === 'lantern').id, strength: 1 });
  for (let i = 0; i < 90; i += 1) { frame(1 / 60); if (i % 10 === 0) stage.render(); }
  stage.render();
  out.programs = { start: programs0, beforePlay: before, afterPlay: info.programs.length };
  return out;
}

const NAMES = [];
for (const kind of Object.keys(COUNTS)) {
  for (const state of Object.keys(STATES)) for (const cam of Object.keys(CAMS)) NAMES.push(kind + '-' + state + '-' + cam);
  NAMES.push(kind + '-idle-close-low', kind + '-struck-play-low', kind + '-idle-far-low');
}
NAMES.push('drum-idle-close-4', 'bellflower-idle-close-1', 'bellflower-idle-close-2', 'jelly-idle-close-1', 'jelly-idle-close-2', 'puffer-idle-close-2', 'lantern-afterFire-close-1');

rebuild();
Object.assign(window, { __shot: shot, __sheet: sheet, __budget: budget, __names: () => NAMES, __ready: true });
`;

const HTML = '<!doctype html><html><head><style>body{margin:0;background:#000}</style></head><body><script type="module" src="/@toy-studio.js"></script></body></html>';

const plugin = {
  name: 'toy-studio',
  resolveId(id) { return id === '/@toy-studio.js' ? '\0toy-studio.js' : undefined; },
  load(id) { return id === '\0toy-studio.js' ? STUDIO : undefined; },
  configureServer(server) {
    server.middlewares.use('/toy-studio.html', (_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end(HTML);
    });
  },
};

if (args.includes('--play')) {
  await play(opt('--play'));
  process.exit(process.exitCode ?? 0);
}

const server = await createServer({ root, logLevel: 'error', plugins: [plugin], server: { port: 5231, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GPU stall')) errors.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(base + 'toy-studio.html');
  await page.waitForFunction(() => window.__ready === true || window.__failed, null, { timeout: 180000 });
  const save = (path, url) => writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'));
  if (args.includes('--list')) console.log((await page.evaluate(() => window.__names())).join(' '));
  if (args.includes('--budget')) console.log(JSON.stringify(await page.evaluate(() => window.__budget()), null, 1));
  for (const n of opt('--only')?.split(',') ?? []) {
    const t0 = Date.now();
    save(join(outDir, n + '.png'), await page.evaluate(([n, s]) => window.__shot(n, s, s), [n, cell * ratio]));
    console.log(n + ' ' + (Date.now() - t0) + ' ms');
  }
  const pick = opt('--pick');
  if (pick) {
    const list = pick.split(',');
    const cols = Number(opt('--cols') ?? Math.min(6, list.length));
    save(join(outDir, (opt('--out') ?? 'pick') + '.png'), await page.evaluate(([l, c, k, r]) => window.__sheet(l, c, k, r), [list, cell, cols, ratio]));
    console.log('pick ' + list.length);
  }
  if (args.includes('--sheet')) {
    const list = [];
    for (const kind of ['drum', 'bellflower', 'jelly', 'melon', 'lantern', 'popcorn', 'cloud', 'puffer']) {
      list.push(kind + '-idle-close', kind + '-struck-close', kind + '-mid-three', kind + (kind === 'melon' ? '-afterFire-three' : '-fire-close'), kind + '-idle-play', kind + '-mid-play', kind + '-idle-close-low', kind + '-struck-play-low');
    }
    const dir = join(root, 'dev-shots');
    mkdirSync(dir, { recursive: true });
    // Keeps the folder out of git without touching the shared ignore file.
    writeFileSync(join(dir, '.gitignore'), '*\n');
    const t0 = Date.now();
    save(join(dir, 'toys.png'), await page.evaluate(([l, c, k, r]) => window.__sheet(l, c, k, r), [list, cell, 8, ratio]));
    console.log('sheet ' + list.length + ' cells, ' + (Date.now() - t0) + ' ms');
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) {
  console.error([...new Set(errors)].slice(0, 30).join('\n'));
  process.exitCode = 1;
}

/**
 * Scenes from real play. Each runs in the page with h (helpers below) and returns nothing; h.strip()
 * calls inside it photograph frames. Toys are found by kind and index in sim.toys.
 */
function scenes() {
  return {
  // Walks up to each ground kind from 20 m: faces should turn to him lazily once he is within 14 m.
  approach: () => { h.stand('jelly', 0, 20, 0.4); h.walkTo('jelly', 0, 3.2, 'approach', 16, 9); },
  drum: () => { h.stand('drum', 2, 2.6); h.whackStrip('drum-whack', 16, 2); },
  drums: () => {
    for (const i of [0, 1, 2, 3]) { h.stand('drum', i, 2.6); h.whack(); h.g.step(20); }
    h.stand('drum', 4, 2.6, 0.6); h.whackStrip('drums-finale', 24, 6);
  },
  bell: () => { h.stand('bellflower', 0, 2.6); h.whackStrip('bell-whack', 16, 3); },
  jelly: () => { h.stand('jelly', 0, 3.1); h.whackStrip('jelly-whack', 16, 3); },
  melon: () => {
    h.stand('melon', 0, 2.8);
    h.whackStrip('melon-whack', 16, 4);
    h.chase('melon', 0, 'melon-chase', 3);
  },
  bounceJelly: () => { h.drop('jelly', 0, 'bounce-jelly'); },
  bounceDrum: () => { h.drop('drum', 1, 'bounce-drum'); },
  glideWhack: () => {
    for (const kind of ['lantern', 'popcorn', 'cloud', 'puffer']) h.airWhack(kind, 0, 'air-' + kind);
  },
  fire: () => {
    h.mount();
    for (const kind of ['popcorn', 'cloud', 'puffer']) h.breathe(kind, 0, 'fire-' + kind, 20, 4);
  },
  lanterns: () => {
    h.mount();
    const tries = [];
    for (let i = 0; i < 7; i += 1) {
      let n = 0;
      do { h.breathe('lantern', i, null); n += 1; } while (h.toy('lantern', i).charge <= 0 && n < 4);
      tries.push(n);
    }
    h.note = `tries ${tries.join('')}, lit before the last ${h.g.sim.toys.filter((t) => t.kind === 'lantern' && t.charge > 0).length}, riding ${h.g.sim.player.riding >= 0}`;
    h.breathe('lantern', 7, 'lanterns-finale', 24, 8);
  },
  puffer: () => { h.airWhack('puffer', 1, 'puffer-whizz', 24, 6); },
  slope: () => {
    // The ground toy of each kind with the steepest ground under it, seen from 4.5 m.
    const world = h.g.sim.world;
    const notes = [];
    for (const kind of ['jelly', 'drum', 'bellflower', 'melon']) {
      const all = h.g.sim.toys.filter((t) => t.kind === kind);
      let best = 0, drop = -1;
      all.forEach((t, i) => {
        let lo = Infinity, hi = -Infinity;
        for (let k = 0; k < 8; k += 1) {
          const a = k * Math.PI / 4;
          const y = world.groundHeight(t.pos.x + Math.sin(a) * 1.2, t.pos.y + 3, t.pos.z + Math.cos(a) * 1.2);
          if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
        }
        if (hi - lo > drop) { drop = hi - lo; best = i; }
      });
      notes.push(`${kind} ${best} drop ${drop.toFixed(2)} m`);
      h.stand(kind, best, 4.5, 1.2);
      h.note = notes.join(', ');
      h.strip('slope-' + kind, 1, 1);
    }
  },
  };
}

async function play(which) {
  const { createServer: createHttp } = await import('node:http');
  const { createReadStream, existsSync, statSync } = await import('node:fs');
  const { extname, normalize, sep } = await import('node:path');
  const dist = join(root, 'dist');
  if (!existsSync(join(dist, 'index.html'))) throw new Error('dist/index.html is missing: run npm run build first');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  const http = createHttp((request, response) => {
    let file = normalize(join(dist, decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)));
    if (file !== dist && !file.startsWith(dist + sep)) return void response.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) return void response.writeHead(404).end();
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  });
  await new Promise((done) => http.listen(0, '127.0.0.1', done));
  const out = join(outDir, 'play');
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on('pageerror', (e) => console.log('pageerror', e.message));
    await page.goto(`http://127.0.0.1:${http.address().port}/?debug`);
    await page.waitForFunction(() => window.__game?.stats().warmed === true, null, { timeout: 120000 });
    await page.evaluate(helpers);
    if (args.includes('--full')) await page.evaluate(() => { window.h.full = true; });
    const PLAY = scenes();
    const names = which === 'all' ? Object.keys(PLAY) : which.split(',');
    for (const name of names) {
      const t0 = Date.now();
      const strips = await page.evaluate(`(() => { h.strips = []; (${PLAY[name].toString()})(); return h.strips; })()`);
      for (const [file, url, note] of strips) {
        writeFileSync(join(out, file + '.png'), Buffer.from(url.split(',')[1], 'base64'));
        console.log(file, note);
      }
      console.log(name, (Date.now() - t0) + ' ms');
    }
  } finally {
    await browser.close();
    http.close();
  }
}

function helpers() {
  const g = window.__game;
  const canvas = document.querySelector('canvas');
  // Out of the title screen, so input reaches him and the camera follows.
  g.start();
  g.step(1);
  const toyOf = (kind, i) => g.sim.toys.filter((t) => t.kind === kind)[i];
  const flying = (kind) => kind === 'lantern' || kind === 'popcorn' || kind === 'cloud' || kind === 'puffer';
  window.h = {
    g,
    toy: toyOf,
    /** Stands him `back` metres from a ground toy, facing it, turned by `side` radians round it. */
    stand(kind, i, back, side = 0.35) {
      const t = toyOf(kind, i);
      const a = Math.atan2(-t.pos.x, -t.pos.z) + side;
      const x = t.pos.x + Math.sin(a) * back, z = t.pos.z + Math.cos(a) * back;
      g.teleport(x, null, z, Math.atan2(t.pos.x - x, t.pos.z - z));
      g.input({});
      g.step(50);
    },
    whack() { g.input({ whack: true }); g.step(2); g.input({}); },
    /** n frames, `every` steps apart, after a whack. */
    whackStrip(name, n, every) { window.h.whack(); window.h.strip(name, n, every); },
    /** Photographs n frames from the game's camera, each after `every` steps. */
    strip(name, n, every, cols = window.h.full ? 2 : 4) {
      const w = window.h.full ? 960 : 480, hh = window.h.full ? 540 : 270;
      const sheet = document.createElement('canvas');
      sheet.width = cols * w; sheet.height = Math.ceil(n / cols) * hh;
      const c = sheet.getContext('2d');
      const notes = [];
      for (let k = 0; k < n; k += 1) {
        g.step(every);
        c.drawImage(canvas, (k % cols) * w, Math.floor(k / cols) * hh, w, hh);
        c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect((k % cols) * w, Math.floor(k / cols) * hh, 58, 16);
        c.fillStyle = '#fff'; c.font = '12px sans-serif'; c.fillText(String((k + 1) * every), (k % cols) * w + 4, Math.floor(k / cols) * hh + 12);
      }
      const st = g.stats();
      notes.push(`calls ${st.drawCalls} tris ${st.triangles} programs ${st.programs}`);
      if (window.h.note) { notes.push(window.h.note); window.h.note = ''; }
      if (name) window.h.strips.push([name, sheet.toDataURL('image/png'), notes.join(' ')]);
    },
    /** Walks him towards a toy until `stop` metres away, photographing on the way. */
    walkTo(kind, i, stop, name, n, every) {
      const t = toyOf(kind, i);
      let k = 0;
      const steer = () => {
        const p = g.sim.player;
        const want = Math.atan2(t.pos.x - p.pos.x, t.pos.z - p.pos.z);
        let e = want - p.yaw; while (e > Math.PI) e -= 2 * Math.PI; while (e < -Math.PI) e += 2 * Math.PI;
        const d = Math.hypot(t.pos.x - p.pos.x, t.pos.z - p.pos.z);
        g.input(d > stop ? { moveY: 1, moveX: Math.max(-1, Math.min(1, -e * 1.5)) } : {});
      };
      const w = 480, hh = 270, cols = 4;
      const sheet = document.createElement('canvas');
      sheet.width = cols * w; sheet.height = Math.ceil(n / cols) * hh;
      const c = sheet.getContext('2d');
      for (k = 0; k < n; k += 1) {
        for (let s = 0; s < every; s += 1) { steer(); g.step(1); }
        c.drawImage(canvas, (k % cols) * w, Math.floor(k / cols) * hh, w, hh);
      }
      g.input({});
      window.h.strips.push([name, sheet.toDataURL('image/png'), 'walk']);
    },
    /** Whacks a melon, then runs after it and whacks it again, `times` times; photographs the 64 steps after each hit. */
    chase(kind, i, name, times) {
      const t = toyOf(kind, i);
      const w = 480, hh = 270, cols = 4, per = 8, n = times * per;
      const sheet = document.createElement('canvas');
      sheet.width = cols * w; sheet.height = Math.ceil(n / cols) * hh;
      const c = sheet.getContext('2d');
      let hits = 0, k = 0, steps = 0, cool = 0, since = 1e9;
      const notes = [];
      while (k < n && steps < 3000) {
        const p = g.sim.player;
        const d = Math.hypot(t.pos.x - p.pos.x, t.pos.z - p.pos.z);
        const want = Math.atan2(t.pos.x - p.pos.x, t.pos.z - p.pos.z);
        let e = want - p.yaw; while (e > Math.PI) e -= 2 * Math.PI; while (e < -Math.PI) e += 2 * Math.PI;
        const speed = Math.hypot(t.vel.x, t.vel.z);
        if (hits < times && d < 3.4 && speed < 5 && Math.abs(e) < 0.6 && cool <= 0 && since > 64) {
          g.input({ whack: true }); hits += 1; cool = 40; since = 0; notes.push(`hit ${hits} at step ${steps}`);
        } else g.input(d > 2.6 ? { moveY: 1, moveX: Math.max(-1, Math.min(1, -e * 1.5)) } : { moveX: Math.max(-1, Math.min(1, -e * 1.5)) * 0.4 });
        g.step(1); steps += 1; cool -= 1; since += 1;
        if (since <= 64 && since % per === 0) { c.drawImage(canvas, (k % cols) * w, Math.floor(k / cols) * hh, w, hh); k += 1; }
      }
      g.input({});
      window.h.strips.push([name, sheet.toDataURL('image/png'), `hits ${hits} steps ${steps}; ${notes.join(', ')}`]);
    },
    /** Drops him onto a toy from 7 m. */
    drop(kind, i, name) {
      const t = toyOf(kind, i);
      window.h.stand(kind, i, 6);
      g.teleport(t.pos.x + 0.1, t.pos.y + 7, t.pos.z + 0.1, g.sim.player.yaw);
      g.input({});
      window.h.strip(name, 24, 3);
    },
    /** Puts him in the air beside a flying toy and whacks it from a glide. */
    airWhack(kind, i, name, n = 16, every = 3) {
      const t = toyOf(kind, i);
      const a = Math.atan2(-t.pos.x, -t.pos.z) + 0.3;
      const x = t.pos.x + Math.sin(a) * 2.6, z = t.pos.z + Math.cos(a) * 2.6;
      g.teleport(x, t.pos.y - 0.9, z, Math.atan2(t.pos.x - x, t.pos.z - z));
      g.input({}); g.step(2);
      window.h.whack();
      window.h.strip(name, n, every);
    },
    mount() {
      if (g.sim.player.riding >= 0) return;
      const d = g.sim.friends.find((f) => f.kind === 'dragon');
      const yaw = d.yaw + Math.PI;
      g.teleport(d.pos.x - Math.sin(yaw) * 2.6, d.pos.y + 0.05, d.pos.z - Math.cos(yaw) * 2.6, yaw);
      g.input({}); g.step(12);
      g.input({ jump: true }); g.step(4); g.input({}); g.step(60);
    },
    /** On the dragon: flies at a flying toy from 13 m and breathes on it. */
    breathe(kind, i, name, n = 16, every = 3) {
      const t = toyOf(kind, i);
      const p = g.sim.player;
      if (p.riding < 0) window.h.mount();
      const a = Math.atan2(-t.pos.x, -t.pos.z) + 0.5;
      p.pos.x = t.pos.x + Math.sin(a) * 15; p.pos.z = t.pos.z + Math.cos(a) * 15; p.pos.y = t.pos.y + 0.5;
      p.yaw = Math.atan2(t.pos.x - p.pos.x, t.pos.z - p.pos.z);
      p.vel.x = Math.sin(p.yaw) * 10; p.vel.y = 0; p.vel.z = Math.cos(p.yaw) * 10;
      g.input({}); g.step(30);
      const before = t.sinceFire;
      g.input({ whack: true }); g.step(3); g.input({});
      if (name) window.h.strip(name, n, every); else g.step(30);
      window.h.lastFire = t.sinceFire < before;
    },
  };
}
