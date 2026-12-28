// Throwaway harness: renders the animal friends alone in the game's light from faked FriendState,
// and returns PNG data URLs. Shows the dragon too once src/render/friends/dragon.ts exists.
import {
  ACESFilmicToneMapping,
  CanvasTexture,
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import type { FriendModel, FriendModelFactory } from '../src/render/friends/model';
import { createSloth, type SlothView } from '../src/render/sloth';
import type { FrameContext, Pose, Tier } from '../src/render/view';
import { SUN_DIRECTION } from '../src/render/world/palette';
import type { FriendKind, FriendMode, FriendState, PlayerState, Sim, World } from '../src/sim/types';

const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.toneMapping = ACESFilmicToneMapping;
renderer.outputColorSpace = SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new Scene();
{
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#2A6FDB');
  grad.addColorStop(0.7, '#86BDF2');
  grad.addColorStop(1, '#FFC98C');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  scene.background = tex;
}
const hemi = new HemisphereLight(new Color('#9CC8FF'), new Color('#8FB36A'), 1.1);
scene.add(hemi);
const sun = new DirectionalLight(new Color('#FFE3B0'), 3);
const sunDir = new Vector3(...SUN_DIRECTION);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 0.5, far: 60 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 2.5;
scene.add(sun, sun.target);
const ground = new Mesh(new PlaneGeometry(400, 400), new MeshStandardMaterial({ color: new Color('#6FB04A'), roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const camera = new PerspectiveCamera(60, 1, 0.05, 500);

// ---------------------------------------------------------------- the faked simulation

const world = {
  seed: 1, radius: 200, cloudY: -20, spawn: { pos: { x: 0, y: 0, z: 0 }, yaw: 0 },
  islands: [], updrafts: [], bouncePads: [], targets: [], trees: [],
  terrainHeight: () => 0,
  terrainNormal: (_x: number, _z: number, out: { x: number; y: number; z: number }) => Object.assign(out, { x: 0, y: 1, z: 0 }),
  groundHeight: () => 0,
  region: () => 'meadow',
} as unknown as World;

const player: PlayerState = {
  pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, mode: 'ground', speed: 0,
  modeTime: 0, swingTime: -1, swingSide: 1, chain: 0, chainHeat: 0, festival: 0, riding: -1,
};
const friends: FriendState[] = [];
const sim = { world, player, targets: [], friends, step() {}, drainEvents: () => [] } as unknown as Sim;
const pose: Pose = { pos: player.pos, yaw: 0, pitch: 0, bank: 0 };
let time = 0;
let tier: Tier = 'high';

const factories: Partial<Record<FriendKind, FriendModelFactory>> = {};
const modules = import.meta.glob('../src/render/friends/{capybara,leopard,dragon}.ts');
const loading = Promise.all(Object.entries(modules).map(async ([path, load]) => {
  const m = (await load()) as Record<string, unknown>;
  const pick = (name: string, kind: FriendKind) => {
    if (typeof m[name] === 'function') factories[kind] = m[name] as FriendModelFactory;
  };
  if (path.includes('capybara')) pick('createCapybara', 'capybara');
  if (path.includes('leopard')) pick('createLeopard', 'leopard');
  if (path.includes('dragon')) pick('createDragon', 'dragon');
}));

interface Actor { state: FriendState; model: FriendModel }
let actors: Actor[] = [];
let sloth: SlothView | null = null;

function disposeTree(o: Object3D): void {
  o.traverse((c) => {
    const m = c as Mesh;
    if (m.isMesh) m.geometry.dispose();
  });
}

function makeFriend(kind: FriendKind, variant: number, scale: number, id: number): FriendState {
  return {
    id, kind, variant, scale,
    pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0,
    mode: 'idle', modeTime: 0, speed: 0, sinceBop: 99, bopDir: { x: 0, y: 0, z: 1 }, sinceFire: 99,
  };
}

function clear(): void {
  for (const a of actors) scene.remove(a.model.object);
  actors = [];
  friends.length = 0;
  if (sloth) {
    scene.remove(sloth.object);
    disposeTree(sloth.object);
    sloth = null;
  }
}

function spawn(kind: FriendKind, variant = 0, scale = 1, x = 0, z = 0, yaw = 0): Actor {
  const make = factories[kind];
  if (!make) throw new Error(`no factory for ${kind}`);
  const state = makeFriend(kind, variant, scale, friends.length + (kind === 'leopard' ? 5 : kind === 'dragon' ? 8 : 0));
  state.pos.x = x;
  state.pos.z = z;
  state.yaw = yaw;
  const model = make(state, tier);
  scene.add(model.object);
  friends.push(state);
  const a = { state, model };
  actors.push(a);
  return a;
}

function frame(dt: number): void {
  time += dt;
  pose.pos = player.pos;
  pose.yaw = player.yaw;
  const f: FrameContext = {
    sim, player, pose, dt, realDt: dt, time, steps: 1, alpha: 1, camera,
    settings: { thrill: 0.6, shake: 0.7, sound: 0.7, music: 0.5, hitStop: true, buzz: false, tilt: false, preset: 'fun' },
    events: [], tier,
  };
  for (const a of actors) a.model.update(a.state, f);
  sloth?.update(f);
}

/** Steps everything for `seconds`, integrating friend positions from their velocities. */
function run(seconds: number, each?: (t: number) => void): void {
  const dt = 1 / 60;
  let t = 0;
  while (t < seconds - 1e-9) {
    const h = Math.min(dt, seconds - t);
    each?.(t);
    for (const a of actors) {
      const s = a.state;
      s.pos.x += s.vel.x * h;
      s.pos.y += s.vel.y * h;
      s.pos.z += s.vel.z * h;
      if (s.pos.y < 0) { s.pos.y = 0; if (s.vel.y < 0) s.vel.y = 0; }
      s.speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
      s.modeTime += h;
      s.sinceBop += h;
    }
    frame(h);
    t += h;
  }
}

function setMode(s: FriendState, mode: FriendMode): void {
  s.mode = mode;
  s.modeTime = 0;
}

/** Moves forward along its yaw at speed. */
function go(s: FriendState, speed: number): void {
  s.vel.x = Math.sin(s.yaw) * speed;
  s.vel.z = Math.cos(s.yaw) * speed;
}

// ---------------------------------------------------------------- cameras

/** az: 0 looks at its face, 90 its left side, 180 from behind. dist metres; far shots use the game lens. */
interface Cam { az: number; dist: number; h?: number; fov?: number; lookY?: number; follow?: boolean }
const CAM = {
  front: { az: 20, dist: 4.2, h: 1.1, fov: 30 },
  three: { az: 50, dist: 4.4, h: 1.5, fov: 30 },
  side: { az: 90, dist: 4.6, h: 0.9, fov: 30 },
  back: { az: 160, dist: 4.4, h: 1.6, fov: 30 },
  top: { az: 30, dist: 3.0, h: 3.0, fov: 34 },
  face: { az: 28, dist: 2.2, h: 1.15, fov: 30, lookY: 0.88 },
  // From roughly where the player is in the wait setup: up and to one side.
  pov: { az: 30, dist: 2.4, h: 2.6, fov: 30, lookY: 0.85 },
  // Low and close, for faces in lowered poses (loaf, lie).
  lowFace: { az: 20, dist: 2.2, h: 0.75, fov: 30, lookY: 0.62 },
  eye: { az: 60, dist: 1.1, h: 1.0, fov: 30, lookY: 0.92 },
  near: { az: 35, dist: 6, h: 2.1, fov: 60, lookY: 0.95 },
  far: { az: 35, dist: 25, h: 4.5, fov: 60, lookY: 0.8 },
  nearBack: { az: 150, dist: 6, h: 2.3, fov: 60, lookY: 0.9 },
  farSide: { az: 80, dist: 25, h: 4, fov: 60, lookY: 0.8 },
  strip: { az: 90, dist: 4.4, h: 0.85, fov: 34, lookY: 0.65 },
} satisfies Record<string, Cam>;

/** Height of the virtual game screen in pixels: a typical laptop browser window. */
let virtualH = 720;

function place(cam: Cam, focus: FriendState, w: number, h: number): void {
  const p = new Vector3(focus.pos.x, cam.follow === false ? 0 : focus.pos.y * 0.8, focus.pos.z);
  const a = focus.yaw + (cam.az * Math.PI) / 180;
  const s = focus.scale;
  const dist = cam.fov === 60 ? cam.dist : cam.dist * (0.55 + 0.45 * s);
  const eye = p.clone().add(new Vector3(Math.sin(a) * dist, cam.h ?? 1, Math.cos(a) * dist));
  const look = p.clone().add(new Vector3(0, (cam.lookY ?? 0.62) * s, 0));
  camera.fov = cam.fov ?? 30;
  camera.position.copy(eye);
  camera.lookAt(look);
  camera.aspect = w / h;
  camera.clearViewOffset();
  if (cam.fov === 60) {
    // Game lens: show the middle of a virtual 16:9 screen at its real pixel size.
    const H = virtualH, W = Math.round(H * 16 / 9);
    camera.aspect = W / H;
    camera.setViewOffset(W, H, (W - w) / 2, (H - h) / 2, w, h);
  }
  camera.updateProjectionMatrix();
  sun.position.copy(p).addScaledVector(sunDir, 20);
  sun.target.position.copy(p);
}

// ---------------------------------------------------------------- scenarios

interface Shot { cam: Cam; setup: () => FriendState; strip?: number }
const shots: Record<string, Shot> = {};
const add = (name: string, cam: Cam, setup: () => FriendState, strip?: number) => { shots[name] = { cam, setup, strip }; };

/** Player standing between the camera and the animal, so it looks our way. */
function playerNear(s: FriendState, az = 35, dist = 3.2, y = 0): void {
  const a = s.yaw + (az * Math.PI) / 180;
  player.pos = { x: s.pos.x + Math.sin(a) * dist, y, z: s.pos.z + Math.cos(a) * dist };
}

type Setup = (kind: FriendKind, variant: number, scale: number) => FriendState;
const states: Record<string, Setup> = {
  loaf: (k, v, sc) => { const s = spawn(k, v, sc).state; playerNear(s); run(9); return s; },
  rest: (k, v, sc) => { const s = spawn(k, v, sc).state; playerNear(s); run(2.5); return s; },
  stand: (k, v, sc) => { const s = spawn(k, v, sc).state; playerNear(s); run(0.5); return s; },
  potter: (k, v, sc) => { const s = spawn(k, v, sc).state; playerNear(s); go(s, k === 'capybara' ? 1.2 : 1.4); run(2.07); return s; },
  trot: (k, v, sc) => { const s = spawn(k, v, sc).state; setMode(s, 'follow'); playerNear(s, 60, 5); go(s, 3.6); run(2.03); return s; },
  run: (k, v, sc) => { const s = spawn(k, v, sc).state; setMode(s, 'follow'); playerNear(s, 60, 5); go(s, k === 'capybara' ? 10 : 15); run(2.11); return s; },
  wait: (k, v, sc) => { const s = spawn(k, v, sc).state; setMode(s, 'wait'); playerNear(s, 30, 4, 7); run(2.5); return s; },
  bop: (k, v, sc) => {
    const s = spawn(k, v, sc).state; playerNear(s); run(1);
    s.sinceBop = 0; s.bopDir = { x: -0.6, y: 0.2, z: -0.77 }; run(k === 'leopard' ? 0.42 : 0.05); return s;
  },
  bopHop: (k, v, sc) => {
    const s = spawn(k, v, sc).state; playerNear(s); run(1);
    s.sinceBop = 0; s.bopDir = { x: -0.6, y: 0.2, z: -0.77 }; run(0.3); return s;
  },
  bounce: (k, v, sc) => {
    const s = spawn(k, v, sc).state; playerNear(s, 30, 2.5, 2); run(1);
    s.sinceBop = 0; s.bopDir = { x: 0, y: -1, z: 0 }; run(0.06); return s;
  },
  hop: (k, v, sc) => {
    const s = spawn(k, v, sc).state; setMode(s, 'follow'); playerNear(s, 60, 6); go(s, 6); run(1);
    s.vel.y = 7; run(0.3, () => { s.vel.y -= 16 / 60; }); return s;
  },
  hopDown: (k, v, sc) => {
    const s = spawn(k, v, sc).state; setMode(s, 'follow'); playerNear(s, 60, 6); go(s, 6); run(1);
    s.vel.y = 7; run(0.7, () => { s.vel.y -= 16 / 60; }); return s;
  },
  pounce: (k, v, sc) => {
    const s = spawn(k, v, sc).state; setMode(s, 'follow'); playerNear(s, 60, 6); go(s, 8); run(1.5);
    setMode(s, 'pounce'); go(s, 14); s.vel.y = 5; run(0.18, () => { s.vel.y -= 22 / 60; }); return s;
  },
  land: (k, v, sc) => {
    const s = spawn(k, v, sc).state; setMode(s, 'follow'); playerNear(s, 60, 6); go(s, 8); run(1.5);
    setMode(s, 'pounce'); go(s, 14); s.vel.y = 5; run(0.45, () => { s.vel.y -= 22 / 60; });
    s.pos.y = 0; s.vel.y = 0; setMode(s, 'follow'); go(s, 2); run(0.08); return s;
  },
};

const KINDS: FriendKind[] = ['capybara', 'leopard', 'dragon'];
function defineAll(): void {
  for (const kind of KINDS) {
    if (!factories[kind]) continue;
    const k = kind.slice(0, 4);
    for (const [cname, cam] of Object.entries(CAM)) {
      if (cname === 'strip') continue;
      add(`${k}-${cname}`, cam, () => states.rest!(kind, 0, kind === 'leopard' ? 1.05 : 1));
    }
    for (const [sname, setup] of Object.entries(states)) {
      add(`${k}-${sname}`, CAM.three, () => setup(kind, 0, 1));
      add(`${k}-${sname}-near`, CAM.near, () => setup(kind, 0, 1));
      add(`${k}-${sname}-far`, CAM.far, () => setup(kind, 0, 1));
      add(`${k}-${sname}-side`, CAM.side, () => setup(kind, 0, 1));
      add(`${k}-${sname}-face`, CAM.face, () => setup(kind, 0, 1));
      add(`${k}-${sname}-pov`, CAM.pov, () => setup(kind, 0, 1));
      add(`${k}-${sname}-lowface`, CAM.lowFace, () => setup(kind, 0, 1));
    }
    for (let v = 0; v < 5; v++) {
      add(`${k}-v${v}`, CAM.three, () => states.rest!(kind, v, v === 4 ? 0.65 : 1));
      add(`${k}-v${v}-face`, CAM.face, () => states.rest!(kind, v, v === 4 ? 0.65 : 1));
    }
    add(`${k}-low`, CAM.three, () => { tier = 'low'; return states.rest!(kind, 0, 1); });
    add(`${k}-low-far`, CAM.far, () => { tier = 'low'; return states.rest!(kind, 0, 1); });
    add(`${k}-turn`, CAM.three, () => {
      const s = spawn(kind, 0, 1).state; setMode(s, 'follow'); playerNear(s, 60, 5); go(s, 6); run(1.5);
      run(0.6, () => { s.yaw += 2.4 / 60; go(s, 6); }); return s;
    });
  }
  // Every kind together with the sloth, for scale and family likeness.
  add('lineup', { az: 0, dist: 8.5, h: 1.6, fov: 34, lookY: 0.75 }, () => {
    const kinds = KINDS.filter((k) => factories[k]);
    let x = 1.2 * kinds.length;
    for (const kind of kinds) {
      spawn(kind, 0, 1, x, 0, -0.6);
      x -= kind === 'dragon' ? 3 : 2.4;
    }
    sloth = createSloth();
    scene.add(sloth.object);
    player.pos = { x: x + 0.4, y: 0, z: 0.3 };
    run(2.5);
    const c = makeFriend('capybara', 0, 1, 99);
    c.pos.x = 0.4;
    return c;
  });
  add('capy-family', { az: 0, dist: 7, h: 1.8, fov: 34, lookY: 0.6 }, () => {
    for (let v = 0; v < 5; v++) spawn('capybara', v, v === 4 ? 0.65 : [1, 1.12, 0.92, 1.2][v]!, 3.2 - v * 1.6, v % 2 ? -0.6 : 0.4, -0.3 + 0.15 * v);
    player.pos = { x: 0, y: 0, z: 4 };
    run(2.5);
    return makeFriend('capybara', 0, 1, 99);
  });
}

// Motion strips: 8 frames across one cycle, side view, camera following.
const stripPeriods: Record<string, { setup: () => FriendState; period: number }> = {};
function defineStrips(stride: Record<string, (v: number) => number>): void {
  const gaitStrip = (name: string, kind: FriendKind, speed: number, mode: FriendMode, len: (v: number) => number) => {
    stripPeriods[name] = {
      setup: () => { const s = spawn(kind, 0, 1).state; setMode(s, mode); playerNear(s, 90, 6); go(s, speed); run(2); return s; },
      period: len(speed) / speed,
    };
  };
  if (factories.capybara) {
    gaitStrip('capy-potter', 'capybara', 1.2, 'idle', stride.capyWalk!);
    gaitStrip('capy-trot', 'capybara', 3.6, 'follow', stride.capyTrot!);
    gaitStrip('capy-bound', 'capybara', 10, 'follow', stride.capyBound!);
    stripPeriods['capy-bop'] = { setup: () => { const s = spawn('capybara').state; playerNear(s, 90, 4); run(1); s.sinceBop = 0; s.bopDir = { x: -1, y: 0.1, z: 0 }; return s; }, period: 0.9 };
    stripPeriods['capy-bounce'] = { setup: () => { const s = spawn('capybara').state; playerNear(s, 90, 3, 2); run(1); s.sinceBop = 0; s.bopDir = { x: 0, y: -1, z: 0 }; return s; }, period: 0.7 };
    stripPeriods['capy-hop'] = { setup: () => { const s = spawn('capybara').state; setMode(s, 'follow'); playerNear(s, 90, 6); go(s, 5); run(1); s.vel.y = 8; return s; }, period: 1.1 };
    stripPeriods['capy-sitdown'] = { setup: () => { const s = spawn('capybara').state; playerNear(s, 90, 4); go(s, 1.2); run(1); go(s, 0); return s; }, period: 2.2 };
  }
  if (factories.leopard) {
    gaitStrip('leo-prowl', 'leopard', 1.4, 'idle', stride.leoWalk!);
    gaitStrip('leo-trot', 'leopard', 4, 'follow', stride.leoTrot!);
    gaitStrip('leo-bound', 'leopard', 15, 'follow', stride.leoGallop!);
    stripPeriods['leo-pounce'] = {
      setup: () => {
        const s = spawn('leopard').state; setMode(s, 'follow'); playerNear(s, 90, 6); go(s, 8); run(1.5);
        setMode(s, 'pounce'); go(s, 14); s.vel.y = 5;
        return s;
      },
      period: 0.8,
    };
    stripPeriods['leo-flip'] = { setup: () => { const s = spawn('leopard').state; playerNear(s, 90, 4); run(1); s.sinceBop = 0; s.bopDir = { x: 0, y: 0.2, z: -1 }; return s; }, period: 1.2 };
    stripPeriods['leo-lie'] = { setup: () => { const s = spawn('leopard').state; playerNear(s, 90, 4); run(4); return s; }, period: 2.4 };
  }
}

/** Per-step hooks while a strip plays (gravity and landings for the airborne ones). */
function stripStep(name: string, s: FriendState, dt: number): void {
  if (name === 'capy-hop' && s.pos.y > 0) s.vel.y -= 16 * dt;
  if (name === 'leo-pounce') {
    if (s.mode === 'pounce') {
      s.vel.y -= 22 * dt;
      if (s.modeTime >= 0.45) { s.pos.y = 0; s.vel.y = 0; setMode(s, 'follow'); go(s, 3); }
    } else go(s, Math.max(0, Math.hypot(s.vel.x, s.vel.z) - 10 * dt));
  }
}

// ---------------------------------------------------------------- rendering

function reset(): void {
  clear();
  tier = 'high';
  time = 0;
  Object.assign(player, { pos: { x: 0, y: 0, z: 4 }, vel: { x: 0, y: 0, z: 0 }, mode: 'ground', speed: 0 });
}

function draw(cam: Cam, focus: FriendState, w: number, h: number): string {
  place(cam, focus, w, h);
  renderer.setSize(w, h, false);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png');
}

function render(name: string, w: number, h: number): string {
  const s = shots[name];
  if (!s) throw new Error(`no shot ${name}`);
  reset();
  const focus = s.setup();
  return draw(s.cam, focus, w, h);
}

async function sheet(names: string[], cell: number, cols: number): Promise<string> {
  const rows = Math.ceil(names.length / cols);
  const c = document.createElement('canvas');
  c.width = cols * cell;
  c.height = rows * cell;
  const g = c.getContext('2d')!;
  for (let i = 0; i < names.length; i++) {
    const n = names[i]!;
    const url = n.startsWith('strip:') ? null : render(n, cell, cell);
    const x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
    if (url) {
      const img = new Image();
      img.src = url;
      await img.decode();
      g.drawImage(img, x, y);
    }
    label(g, n, x, y);
  }
  return c.toDataURL('image/png');
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  g.font = '14px sans-serif';
  const w = g.measureText(text).width + 10;
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.fillRect(x, y, w, 20);
  g.fillStyle = '#fff';
  g.fillText(text, x + 5, y + 15);
}

/** Rows of 8 frames across one cycle each. */
async function strips(names: string[], cell: number): Promise<string> {
  const c = document.createElement('canvas');
  c.width = 8 * cell;
  c.height = names.length * cell;
  const g = c.getContext('2d')!;
  for (let r = 0; r < names.length; r++) {
    const spec = stripPeriods[names[r]!];
    if (!spec) continue;
    reset();
    const s = spec.setup();
    const dt = spec.period / 8;
    for (let i = 0; i < 8; i++) {
      const url = draw(CAM.strip, s, cell, cell);
      const img = new Image();
      img.src = url;
      await img.decode();
      g.drawImage(img, i * cell, r * cell);
      // Advance with the hooks applied each 1/60 s.
      const steps = Math.max(1, Math.round(dt * 60));
      for (let k = 0; k < steps; k++) run(dt / steps, () => stripStep(names[r]!, s, dt / steps));
    }
    label(g, names[r]!, 0, r * cell);
  }
  return c.toDataURL('image/png');
}

function info(): unknown {
  const out: Record<string, unknown> = {};
  for (const kind of KINDS) {
    if (!factories[kind]) continue;
    for (const t of ['high', 'low'] as const) {
      reset();
      tier = t;
      const a = spawn(kind, 0, 1);
      playerNear(a.state);
      run(0.2);
      place(CAM.three, a.state, 64, 64);
      renderer.setSize(64, 64, false);
      ground.visible = false;
      const bg = scene.background;
      scene.background = null;
      renderer.info.autoReset = false;
      // Colour pass only: the shadow depth pass is counted separately.
      renderer.shadowMap.autoUpdate = false;
      renderer.info.reset();
      renderer.render(scene, camera);
      const calls = renderer.info.render.calls;
      const drawn = renderer.info.render.triangles;
      renderer.shadowMap.autoUpdate = true;
      renderer.info.reset();
      renderer.render(scene, camera);
      const shadowCalls = renderer.info.render.calls - calls;
      renderer.info.autoReset = true;
      ground.visible = true;
      scene.background = bg;
      let nan = 0;
      a.model.object.traverse((o) => {
        const m = o as Mesh;
        const n = m.isMesh ? m.geometry.getAttribute('normal') : null;
        if (n) for (let i = 0; i < n.array.length; i++) if (!Number.isFinite(n.array[i]!)) nan++;
      });
      out[`${kind}-${t}`] = { reported: a.model.triangles, calls, drawn, shadowCalls, nan };
    }
  }
  return out;
}

/** Checks that springs survive dt 0 and dt spikes: returns the largest bone offset after abuse. */
function abuse(): unknown {
  const out: Record<string, number> = {};
  for (const kind of KINDS) {
    if (!factories[kind]) continue;
    reset();
    const a = spawn(kind, 0, 1);
    setMode(a.state, 'follow');
    go(a.state, 9);
    run(1);
    for (const dt of [0, 0, 0.5, 0, 2, 1 / 60, 0.25, 0]) frame(dt);
    a.state.sinceBop = 0;
    for (const dt of [0, 3, 0, 0.0001, 1]) frame(dt);
    let worst = 0;
    a.model.object.traverse((o) => {
      for (const v of [o.position.x, o.position.y, o.position.z, o.quaternion.x, o.quaternion.w, o.scale.x]) {
        if (!Number.isFinite(v)) worst = Infinity;
      }
      if (o !== a.model.object) worst = Math.max(worst, o.position.length());
    });
    out[kind] = worst;
  }
  return out;
}

await loading;
defineAll();
{
  const stride: Record<string, (v: number) => number> = {};
  for (const [path, load] of Object.entries(modules)) {
    const m = (await load()) as Record<string, unknown>;
    if (path.includes('capybara') && typeof m.capybaraStride === 'function') {
      const f = m.capybaraStride as (v: number) => { walk: number; trot: number; bound: number };
      stride.capyWalk = (v) => f(v).walk;
      stride.capyTrot = (v) => f(v).trot;
      stride.capyBound = (v) => f(v).bound;
    }
    if (path.includes('leopard') && typeof m.leopardStride === 'function') {
      const f = m.leopardStride as (v: number) => { walk: number; trot: number; gallop: number };
      stride.leoWalk = (v) => f(v).walk;
      stride.leoTrot = (v) => f(v).trot;
      stride.leoGallop = (v) => f(v).gallop;
    }
  }
  defineStrips(stride);
}

Object.assign(window, {
  __shot: render,
  __sheet: sheet,
  __strips: strips,
  __names: () => Object.keys(shots),
  __stripNames: () => Object.keys(stripPeriods),
  __info: info,
  __abuse: abuse,
  __kinds: () => Object.keys(factories),
  __setVirtual: (h: number) => { virtualH = h; },
  __ready: true,
});
