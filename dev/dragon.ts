// Throwaway harness: renders the dragon (and the sloth riding it) in the game's lighting from a faked
// FriendState, and returns PNG data URLs. Driven by dev/dragon-shot.mjs.
import {
  ACESFilmicToneMapping,
  CanvasTexture,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Ray,
  Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Triangle,
  Vector3,
  WebGLRenderer,
} from 'three';
import { createDragon, SADDLE, type DragonModel } from '../src/render/friends/dragon';
import { createSloth, type SlothView } from '../src/render/sloth';
import type { FrameContext, Pose } from '../src/render/view';
import type { FriendState, PlayerState, Sim, SimEvent } from '../src/sim/types';

const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.toneMapping = ACESFilmicToneMapping;
renderer.outputColorSpace = SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new Scene();
const skyTex = (() => {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#2A6FDB');
  grad.addColorStop(1, '#FFD9A0');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
})();
scene.background = skyTex;
scene.add(new HemisphereLight(new Color('#9CC8FF'), new Color('#8FB36A'), 1.1));
const sun = new DirectionalLight(new Color('#FFE3B0'), 3);
const sunDir = new Vector3(-0.5, 0.75, -0.4).normalize();
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 40 });
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 3;
scene.add(sun, sun.target);
const ground = new Mesh(new PlaneGeometry(80, 80), new ShadowMaterial({ color: new Color('#3B4A8C'), opacity: 0.4 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const camera = new PerspectiveCamera(40, 1, 0.05, 600);

const settings = { thrill: 0.6, shake: 0.7, sound: 0.7, music: 0.5, hitStop: true, buzz: false, tilt: false, preset: 'fun' } as const;

function freshFriend(variant = 0): FriendState {
  return {
    id: 8 + variant, kind: 'dragon', variant, scale: 1,
    pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0,
    mode: 'idle', modeTime: 10, speed: 0, sinceBop: 1e6, bopDir: { x: 0, y: 0, z: 1 }, sinceFire: 1e6,
  };
}
function freshPlayer(): PlayerState {
  return {
    pos: { x: 0, y: 0, z: 40 }, vel: { x: 0, y: 0, z: 0 }, yaw: Math.PI, pitch: 0, bank: 0, mode: 'ground', speed: 0,
    modeTime: 0, swingTime: -1, swingSide: 1, chain: 0, chainHeat: 0, festival: 0, riding: -1,
  };
}

let friend = freshFriend();
let player = freshPlayer();
let dragon: DragonModel = createDragon(friend, 'high') as DragonModel;
let sloth: SlothView | null = null;
let tier: 'high' | 'low' = 'high';
let time = 0;
let events: SimEvent[] = [];
const sim = { world: null, player, targets: [], friends: [friend], step() {}, drainEvents: () => [] } as unknown as Sim;
scene.add(dragon.object);

function dispose(o: { traverse: (f: (o: unknown) => void) => void }): void {
  o.traverse((x) => {
    const m = x as Mesh;
    if (m.isMesh && m.name.startsWith('sloth')) {
      m.geometry.dispose();
    }
  });
}

function reset(variant = 0, withSloth = false): void {
  scene.remove(dragon.object);
  if (sloth) {
    scene.remove(sloth.object);
    dispose(sloth.object as never);
    sloth = null;
  }
  friend = freshFriend(variant);
  player = freshPlayer();
  (sim as unknown as { player: PlayerState }).player = player;
  dragon = createDragon(friend, tier) as DragonModel;
  scene.add(dragon.object);
  if (withSloth) {
    sloth = createSloth();
    scene.add(sloth.object);
  }
  time = 0;
}

function frame(dt: number): void {
  time += dt;
  const f: FrameContext = {
    sim, player, pose: { pos: player.pos, yaw: player.yaw, pitch: player.pitch, bank: player.bank }, dt, realDt: dt, time, steps: 1, alpha: 1, camera,
    settings: settings as never, events, tier,
  };
  dragon.update(friend, f);
  if (sloth) {
    if (player.riding >= 0) {
      // The rider sits where the dragon carries its saddle.
      player.pos = { x: dragon.saddle.x, y: dragon.saddle.y, z: dragon.saddle.z };
      player.yaw = friend.yaw;
      player.pitch = friend.pitch;
      player.bank = friend.bank;
      player.vel = { ...friend.vel };
      player.speed = friend.speed;
    }
    const pose: Pose = { pos: player.pos, yaw: player.yaw, pitch: player.pitch, bank: player.bank };
    sloth.update({ ...f, pose });
  }
  events = [];
}

/** Steps the dragon for `seconds`, integrating its velocity. */
function run(seconds: number, each?: (t: number) => void): void {
  const dt = 1 / 60;
  let t = 0;
  while (t < seconds - 1e-9) {
    const h = Math.min(dt, seconds - t);
    each?.(t);
    friend.pos.x += friend.vel.x * h;
    friend.pos.y += friend.vel.y * h;
    friend.pos.z += friend.vel.z * h;
    friend.speed = Math.hypot(friend.vel.x, friend.vel.y, friend.vel.z);
    friend.modeTime += h;
    friend.sinceBop += h;
    friend.sinceFire += h;
    player.modeTime += h;
    if (player.swingTime >= 0) player.swingTime += h;
    frame(h);
    t += h;
  }
}

function setMode(mode: FriendState['mode']): void {
  friend.mode = mode;
  friend.modeTime = 0;
}

/** Level flight at speed along the current yaw, with pitch from the velocity. */
function fly(speed: number, pitch: number, bank = 0): void {
  friend.pitch = pitch;
  friend.bank = bank;
  friend.vel = { x: Math.sin(friend.yaw) * Math.cos(pitch) * speed, y: Math.sin(pitch) * speed, z: Math.cos(friend.yaw) * Math.cos(pitch) * speed };
}

function mount(): void {
  setMode('ridden');
  player.riding = friend.id;
  player.mode = 'glide';
  events.push({ type: 'glideOpen', pos: player.pos });
}

type Cam = 'faceFront' | 'faceThree' | 'faceSide' | 'front' | 'three' | 'side' | 'back' | 'backThree' | 'top' | 'below' | 'face' | 'ride' | 'rideWide' | 'rideZoom' | 'sky' | 'skyBehind' | 'eye' | 'rideSide' | 'rideFront' | 'neckSide' | 'neckThree' | 'pawSide' | 'pawFront';

function place(cam: Cam): void {
  const p = new Vector3(friend.pos.x, friend.pos.y, friend.pos.z);
  const fwd = new Vector3(Math.sin(friend.yaw), 0, Math.cos(friend.yaw));
  const right = new Vector3(-Math.cos(friend.yaw), 0, Math.sin(friend.yaw));
  const look = p.clone().add(new Vector3(0, 1.4, 0));
  let eye: Vector3;
  camera.fov = 40;
  switch (cam) {
    case 'front': eye = p.clone().addScaledVector(fwd, 9).add(new Vector3(0, 1.8, 0)); break;
    case 'three': eye = p.clone().addScaledVector(fwd, 7).addScaledVector(right, -5.5).add(new Vector3(0, 2.6, 0)); look.addScaledVector(fwd, -0.4); break;
    case 'side': eye = p.clone().addScaledVector(right, -10).add(new Vector3(0, 1.6, 0)); look.addScaledVector(fwd, -0.5); break;
    case 'back': eye = p.clone().addScaledVector(fwd, -9).add(new Vector3(0, 2.4, 0)); break;
    case 'backThree': eye = p.clone().addScaledVector(fwd, -7).addScaledVector(right, 5).add(new Vector3(0, 3.2, 0)); break;
    case 'top': eye = p.clone().add(new Vector3(0, 12, 0)).addScaledVector(fwd, -0.5); look.copy(p).add(new Vector3(0, 1, -0.4)); camera.fov = 45; break;
    case 'below': eye = p.clone().add(new Vector3(0, -9, 0)).addScaledVector(fwd, -2); look.copy(p).add(new Vector3(0, 1, 0)); camera.fov = 45; break;
    case 'faceFront': case 'faceThree': case 'faceSide': {
      // Close on the head wherever the pose has put it, in the head's own heading.
      const hb = dragon.object.getObjectByName('dragon_head')!;
      hb.getWorldPosition(look);
      const hf = new Vector3(0, 0, 1).transformDirection(hb.matrixWorld);
      hf.y = 0;
      if (hf.lengthSq() < 1e-4) hf.copy(fwd);
      hf.normalize();
      const hr = new Vector3(-hf.z, 0, hf.x);
      look.addScaledVector(hf, 0.45).add(new Vector3(0, 0.15, 0));
      const dir = cam === 'faceFront' ? hf.clone() : cam === 'faceThree' ? hf.clone().multiplyScalar(0.8).addScaledVector(hr, 0.6) : hr.clone();
      eye = look.clone().addScaledVector(dir.normalize(), 4.4).add(new Vector3(0, 0.3, 0));
      camera.fov = 26;
      break;
    }
    case 'neckSide': case 'neckThree': {
      // Close on the throat, where the cream front meets the neck.
      dragon.object.getObjectByName('dragon_neck1')!.getWorldPosition(look);
      look.addScaledVector(fwd, 0.25);
      const dir = cam === 'neckSide' ? right.clone().negate() : fwd.clone().multiplyScalar(0.8).addScaledVector(right, -0.6);
      eye = look.clone().addScaledVector(dir.normalize(), 4.6).add(new Vector3(0, 0.4, 0));
      camera.fov = 30;
      break;
    }
    case 'pawSide': case 'pawFront': {
      // Close on the left forepaw and its wrist.
      dragon.object.getObjectByName('dragon_pawL')!.getWorldPosition(look);
      const dir = cam === 'pawSide' ? right.clone().negate().addScaledVector(fwd, 0.3) : fwd.clone().addScaledVector(right, -0.5);
      eye = look.clone().addScaledVector(dir.normalize(), 2.6).add(new Vector3(0, 0.5, 0));
      camera.fov = 30;
      break;
    }
    case 'face': {
      // Framed on the head wherever the pose has put it.
      dragon.object.getObjectByName('dragon_head')!.getWorldPosition(look);
      look.addScaledVector(fwd, 0.35).add(new Vector3(0, 0.2, 0));
      eye = look.clone().addScaledVector(fwd, 3.4).addScaledVector(right, -1.2).add(new Vector3(0, 0.35, 0));
      camera.fov = 30;
      break;
    }
    case 'eye': eye = p.clone().addScaledVector(fwd, 7).addScaledVector(right, 2).add(new Vector3(0, 1.3, 0)); look.y = p.y + 1.6; camera.fov = 50; break;
    case 'ride': case 'rideWide': case 'rideZoom': {
      // The riding camera: about 9 m behind the rider and 3 m up, looking a little ahead.
      const r = new Vector3(dragon.saddle.x, dragon.saddle.y, dragon.saddle.z);
      // As the chase camera does in a glide, the boom lowers as the nose rises.
      const elev = Math.atan2(3, 9) - friend.pitch * 0.55;
      const reach = Math.hypot(9, 3);
      eye = r.clone().add(new Vector3(0, 1.25, 0)).addScaledVector(fwd, -reach * Math.cos(elev)).add(new Vector3(0, reach * Math.sin(elev), 0));
      look.copy(r).add(new Vector3(0, 1.6, 0)).addScaledVector(fwd, 4);
      camera.fov = cam === 'rideZoom' ? 26 : cam === 'rideWide' ? 75 : 66;
      if (cam === 'rideZoom') look.copy(r).add(new Vector3(0, 0.6, 0));
      break;
    }
    case 'rideSide': eye = p.clone().addScaledVector(right, -6).addScaledVector(fwd, 1).add(new Vector3(0, 2.4, 0)); look.copy(p).add(new Vector3(0, 2, 0.3)); camera.fov = 40; break;
    case 'rideFront': eye = p.clone().addScaledVector(fwd, 6).addScaledVector(right, -2).add(new Vector3(0, 2.6, 0)); look.copy(p).add(new Vector3(0, 2.1, 0.3)); camera.fov = 40; break;
    case 'sky': eye = p.clone().add(new Vector3(0, -22, 0)).addScaledVector(right, -26).addScaledVector(fwd, 18); camera.fov = 30; break;
    case 'skyBehind': eye = p.clone().add(new Vector3(0, -8, 0)).addScaledVector(fwd, -39); camera.fov = 30; break;
    default: eye = p.clone().addScaledVector(fwd, 8);
  }
  camera.position.copy(eye);
  camera.lookAt(look);
  camera.near = cam.startsWith('sky') ? 1 : 0.05;
  sun.position.copy(p).addScaledVector(sunDir, 20);
  sun.target.position.copy(p);
  ground.position.set(p.x, 0, p.z);
  ground.visible = friend.pos.y < 3;
}

interface Shot { cam: Cam; setup: () => void; variant?: number; sloth?: boolean }
const scenes: Record<string, Shot> = {};
const add = (name: string, cam: Cam, setup: () => void, opt: { variant?: number; sloth?: boolean } = {}) => { scenes[name] = { cam, setup, ...opt }; };

// ---- sitting
const sit = () => run(2);
for (const c of ['front', 'three', 'side', 'back', 'top', 'face', 'backThree'] as const) add(`sit_${c}`, c, sit);
add('sit_violet', 'three', sit, { variant: 1 });
add('sit_near', 'face', () => { player.pos = { x: -2, y: 0, z: 5 }; run(3); });
add('sit_lowTier', 'three', () => { tier = 'low'; reset(0); run(2); tier = 'high'; });
for (let k = 0; k < 4; k++) add(`breath${k}`, 'face', () => run(2 + k * 0.7));

// ---- face close-ups: asleep, awake (a little after a bop), happy and breathing fire
const awake = () => { player.pos = { x: -2, y: 0, z: 7 }; run(1.5); friend.sinceBop = 0; run(1.35); };
for (const c of ['faceFront', 'faceThree', 'faceSide'] as const) {
  add(`asleep_${c}`, c, () => run(2.2));
  add(`awake_${c}`, c, awake);
}
add('happy_faceThree', 'faceThree', () => { player.pos = { x: 0, y: 0, z: 4 }; run(1.5); friend.sinceBop = 0; run(0.3); });
add('fire_faceThree', 'faceThree', () => { air(); setMode('fly'); friend.modeTime = 5; fly(14, 0); run(2); friend.sinceFire = 0; run(0.3); });
add('awake_three', 'three', awake);
add('awake_front', 'front', awake);
add('awake_side', 'side', awake);
add('awake_neckSide', 'neckSide', awake);
add('awake_neckThree', 'neckThree', awake);

// ---- bop
const bop = (t: number) => () => {
  player.pos = { x: 0, y: 0, z: 4 };
  run(1.5);
  friend.sinceBop = 0;
  friend.bopDir = { x: 0.3, y: 0, z: -0.95 };
  run(t);
};
for (const [k, t] of [[0, 0.03], [1, 0.08], [2, 0.14], [3, 0.25], [4, 0.45], [5, 0.8]] as const) add(`bop${k}`, 'three', bop(t));
add('bopFace', 'face', bop(0.3));

// ---- flight
const air = (y = 14) => { friend.pos.y = y; };
const flight = (speed: number, pitch: number, bank = 0, seconds = 2.5) => () => {
  air();
  setMode('fly');
  friend.modeTime = 5;
  fly(speed, pitch, bank);
  run(seconds);
};
for (const c of ['three', 'side', 'back', 'front', 'top', 'below'] as const) add(`fly_${c}`, c, flight(14, 0));
add('fly_violet', 'three', flight(14, 0), { variant: 1 });
add('dive_three', 'three', flight(30, -0.6));
add('dive_side', 'side', flight(30, -0.6));
add('bank_back', 'back', () => {
  air();
  setMode('fly');
  friend.modeTime = 5;
  run(2, () => { friend.yaw += 1.2 / 60; fly(18, 0, 0.55); });
});
add('sky40', 'sky', flight(16, 0.1));
add('sky40b', 'sky', flight(16, 0.3, 0, 2.3));
add('skyBehind', 'skyBehind', flight(16, 0.25, 0, 2.2));
// Beat cycle while climbing: frames across one beat.
for (let k = 0; k < 6; k++) add(`climb${k}`, 'side', flight(12, 0.32, 0, 3 + k * (1 / 1.3) / 6));
for (let k = 0; k < 6; k++) add(`climbF${k}`, 'front', flight(12, 0.32, 0, 3 + k * (1 / 1.3) / 6));

// ---- take-off and landing
for (const [k, t] of [[0, 0.1], [1, 0.22], [2, 0.4], [3, 0.65], [4, 0.95], [5, 1.4]] as const) {
  add(`takeoff${k}`, 'three', () => {
    run(1.5);
    friend.sinceBop = 0;
    run(0.05);
    setMode('fly');
    run(t, (tt) => { if (tt > 0.2) { friend.vel.y = 6; friend.vel.z = 3; friend.pitch = 0.3; } });
  });
}
for (const [k, t] of [[0, -0.4], [1, 0.05], [2, 0.25], [3, 0.5], [4, 0.9], [5, 1.8]] as const) {
  add(`land${k}`, 'three', () => {
    friend.pos = { x: 0, y: 3, z: -6 };
    setMode('fly');
    friend.modeTime = 10;
    fly(5, -0.35);
    const approach = 2 + Math.min(0, t);
    run(approach);
    if (t < 0) return;
    friend.pos.y = 0;
    friend.vel = { x: 0, y: 0, z: 0 };
    friend.pitch = 0;
    setMode('idle');
    run(t);
  });
}

// ---- fire
for (const [k, t] of [[0, 0.06], [1, 0.12], [2, 0.2], [3, 0.35], [4, 0.55], [5, 0.72]] as const) {
  add(`fire${k}`, 'three', () => {
    air();
    setMode('fly');
    friend.modeTime = 5;
    fly(14, 0);
    run(2);
    friend.sinceFire = 0;
    run(t);
  });
}
add('fireFace', 'face', () => { run(1.5); friend.sinceFire = 0; run(0.3); });

// ---- ridden
const ride = (speed: number, pitch: number, bank = 0, seconds = 2.5, yawRate = 0) => () => {
  air(20);
  mount();
  friend.modeTime = 3;
  run(seconds, () => { friend.yaw += yawRate / 60; fly(speed, pitch, bank); });
};
add('ride_back', 'ride', ride(19, 0));
add('ride_backZ', 'rideZoom', ride(19, 0));
add('ride_bank', 'ride', ride(20, 0, 0.6, 2.5, 1.3));
add('ride_bankL', 'ride', ride(20, 0, -0.6, 2.5, -1.3));
add('ride_climb', 'ride', ride(13, 0.45));
add('ride_dive', 'ride', ride(32, -0.5));
add('ride_side', 'rideSide', ride(19, 0));
add('ride_front', 'rideFront', ride(19, 0));
add('ride_three', 'three', ride(19, 0));
add('ride_violet', 'ride', ride(19, 0), { variant: 1 });
add('ride_fire', 'ride', () => { ride(19, 0, 0, 2)(); friend.sinceFire = 0; player.swingTime = 0; run(0.3); player.swingTime = -1; });
add('ride_charge', 'rideSide', () => { ride(19, 0, 0, 2)(); player.swingTime = 0; run(0.14); });
add('ride_chargeB', 'ride', () => { ride(19, 0, 0, 2)(); player.swingTime = 0; run(0.16); });
add('ride_neck', 'neckSide', ride(19, 0));
add('ride_paw', 'pawSide', ride(19, 0));
add('ride_chargePaw', 'pawSide', () => { ride(19, 0, 0, 2)(); player.swingTime = 0; run(0.14); });
add('ride_sit', 'three', () => { mount(); friend.pos.y = 0; run(0.2); });
for (const k of Object.keys(scenes)) if (k.startsWith('ride')) scenes[k]!.sloth = true;
// The back view across one beat, climbing.
for (let k = 0; k < 6; k++) add(`rideBeat${k}`, 'ride', ride(13, 0.4, 0, 3 + k * (1 / 1.3) / 6), { sloth: true });

// ---- close-ups of the joins: paws and throat
add('asleep_paw', 'pawFront', () => run(2.2));
add('asleep_pawSide', 'pawSide', () => run(2.2));
add('fly_paw', 'pawSide', flight(14, 0));
add('takeoff_paw', 'pawSide', () => { run(1.5); setMode('fly'); run(0.4, (tt) => { if (tt > 0.2) { friend.vel.y = 6; friend.pitch = 0.3; } }); });

function render(name: string, w: number, h: number): string {
  const s = scenes[name];
  if (!s) throw new Error(`no scene ${name}`);
  reset(s.variant ?? 0, s.sloth ?? false);
  frame(0);
  s.setup();
  place(s.cam);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  scene.fog = s.cam.startsWith('sky') ? new Fog(new Color('#9CC8FF'), 90, 420) : null;
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png');
}

async function sheet(names: string[], cell: number, cols: number, cellH = cell): Promise<string> {
  const rows = Math.ceil(names.length / cols);
  const c = document.createElement('canvas');
  c.width = cols * cell;
  c.height = rows * cellH;
  const g = c.getContext('2d')!;
  for (let i = 0; i < names.length; i++) {
    const url = render(names[i]!, cell, cellH);
    const img = new Image();
    img.src = url;
    await img.decode();
    const x = (i % cols) * cell, y = Math.floor(i / cols) * cellH;
    g.drawImage(img, x, y);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(x, y, 130, 20);
    g.fillStyle = '#fff';
    g.font = '14px sans-serif';
    g.fillText(names[i]!, x + 5, y + 15);
  }
  return c.toDataURL('image/png');
}

function info(): unknown {
  render('sit_front', 64, 64);
  const ri = renderer.info;
  let nan = 0;
  dragon.object.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    for (const a of ['position', 'normal']) {
      const n = m.geometry.getAttribute(a);
      if (n) for (let i = 0; i < n.array.length; i++) if (!Number.isFinite(n.array[i]!)) nan++;
    }
  });
  return { nan, triangles: dragon.triangles, groups: (dragon.object.children[1] as Mesh).geometry.groups.length, calls: ri.render.calls, saddle: SADDLE, mouth: dragon.mouth.toArray().map((v) => +v.toFixed(3)) };
}

/** Robustness: dt 0, spikes and NaN-free springs. */
function stress(): unknown {
  reset(0, true);
  frame(0);
  air(14);
  mount();
  let bad = 0;
  const check = () => {
    dragon.object.traverse((o) => { if (!Number.isFinite(o.position.x + o.quaternion.x + o.scale.x)) bad++; });
    if (!Number.isFinite(dragon.mouth.x + dragon.saddle.y)) bad++;
  };
  for (let i = 0; i < 30; i++) { frame(0); check(); }
  for (const dt of [0.5, 2, 1 / 60, 0, 10, 1 / 240]) {
    friend.yaw += 3;
    friend.pitch = -friend.pitch + 0.4;
    frame(dt);
    check();
  }
  return { bad };
}

/** Rider hands and the handle plate in world space, for tuning the riding pose. */
function riderProbe(name: string): unknown {
  const s = scenes[name]!;
  reset(s.variant ?? 0, true);
  frame(0);
  s.setup();
  const out: Record<string, number[]> = {};
  const v = new Vector3();
  sloth!.object.traverse((o) => {
    if (['handL', 'handR', 'hips', 'footL', 'footR', 'root'].includes(o.name)) out[o.name] = o.getWorldPosition(v).toArray().map((x) => +x.toFixed(3));
  });
  const handle = new Vector3(0.08, 2.0, 0.98);
  dragon.object.traverse((o) => { if (o.name === 'dragon_chest') out.chest = o.getWorldPosition(v).toArray().map((x) => +x.toFixed(3)); });
  out.saddle = dragon.saddle.toArray().map((x) => +x.toFixed(3));
  out.tipRel = sloth!.stickTip.clone().sub(sloth!.stickBase).normalize().toArray().map((x) => +x.toFixed(2));
  out.handle = dragon.object.localToWorld(handle).toArray().map((x) => +x.toFixed(3));
  return out;
}

/** Lowest and frontmost skinned vertex of each bone's region, in dragon space, for planting the sit. */
function contact(name: string): unknown {
  const s = scenes[name]!;
  reset(s.variant ?? 0, false);
  frame(0);
  s.setup();
  const mesh = dragon.object.getObjectByName('dragonMesh') as unknown as import('three').SkinnedMesh;
  const g = mesh.geometry;
  const pos = g.getAttribute('position'), si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
  const names = mesh.skeleton.bones.map((b) => b.name.replace('dragon_', ''));
  const out: Record<string, number[]> = {};
  const v = new Vector3();
  const inv = dragon.object.matrixWorld.clone().invert();
  for (let i = 0; i < pos.count; i++) {
    let best = 0, bw = -1;
    for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) > bw) { bw = sw.getComponent(i, k); best = si.getComponent(i, k); }
    mesh.getVertexPosition(i, v);
    v.applyMatrix4(mesh.matrixWorld).applyMatrix4(inv);
    const n = names[best]!;
    const r = out[n] ??= [Infinity, -Infinity, 0, 0, 0];
    if (v.y < r[0]!) r[0] = v.y;
    if (v.z > r[1]!) { r[1] = v.z; r[2] = v.x; r[3] = v.y; }
  }
  for (const k of Object.keys(out)) out[k] = out[k]!.slice(0, 4).map((x) => +x.toFixed(2));
  return out;
}

/** Skinned vertices (dragon space) and triangles of a named piece of the high mesh. */
function piece(name: string): { v: Vector3[]; tri: Triangle[] } {
  const mesh = dragon.object.getObjectByName('dragonMesh') as unknown as import('three').SkinnedMesh;
  const g = mesh.geometry;
  const ranges = (g.userData.ranges as Record<string, [number, number][]>)[name] ?? [];
  const inv = dragon.object.matrixWorld.clone().invert();
  const at = new Map<number, Vector3>();
  const get = (i: number) => {
    let p = at.get(i);
    if (!p) {
      p = mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv);
      at.set(i, p);
    }
    return p;
  };
  const inRange = (i: number) => ranges.some(([a, b]) => i >= a && i < b);
  const v: Vector3[] = [];
  for (const [a, b] of ranges) for (let i = a; i < b; i++) v.push(get(i));
  const tri: Triangle[] = [];
  const idx = g.getIndex()!;
  for (let k = 0; k < idx.count; k += 3) {
    const i0 = idx.getX(k);
    if (!inRange(i0)) continue;
    const t = new Triangle(get(i0), get(idx.getX(k + 1)), get(idx.getX(k + 2)));
    if (t.getArea() > 1e-10) tri.push(t);
  }
  return { v, tri };
}

const _ray = new Ray(), _hit = new Vector3(), _q = new Vector3();
/** Nearest distance between two skinned surfaces: zero where they pass through each other. */
function surfaceGap(A: { v: Vector3[]; tri: Triangle[] }, B: { v: Vector3[]; tri: Triangle[] }): number {
  const crosses = (X: typeof A, Y: typeof A) => {
    for (const t of X.tri) {
      for (const [p, q] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) {
        const len = p.distanceTo(q);
        _ray.origin.copy(p);
        _ray.direction.copy(q).sub(p).normalize();
        for (const u of Y.tri) if (_ray.intersectTriangle(u.a, u.b, u.c, false, _hit) && _hit.distanceTo(p) <= len) return true;
      }
    }
    return false;
  };
  if (crosses(A, B) || crosses(B, A)) return 0;
  let best = Infinity;
  for (const p of A.v) for (const t of B.tri) best = Math.min(best, t.closestPointToPoint(p, _q).distanceTo(p));
  for (const p of B.v) for (const t of A.tri) best = Math.min(best, t.closestPointToPoint(p, _q).distanceTo(p));
  return best;
}

/**
 * Per scene and limb (armL-pawL, armR-pawR, thighL-footL, thighR-footR): the nearest distance between
 * the paw's surface and its leg's (zero: they overlap), then the nearest vertex-to-vertex distance.
 */
function limbGaps(names: string[]): unknown {
  const out: Record<string, string[]> = {};
  const pairs = [['armL', 'pawL'], ['armR', 'pawR'], ['thighL', 'footL'], ['thighR', 'footR']] as const;
  for (const name of names) {
    const s = scenes[name]!;
    reset(s.variant ?? 0, s.sloth ?? false);
    frame(0);
    s.setup();
    out[name] = pairs.map(([leg, paw]) => {
      const A = piece(leg), B = piece(paw);
      let vert = Infinity;
      for (const a of A.v) for (const b of B.v) vert = Math.min(vert, a.distanceToSquared(b));
      return `${surfaceGap(A, B).toFixed(3)}/${Math.sqrt(vert).toFixed(3)}`;
    });
  }
  return out;
}

Object.assign(window, { __limbs: limbGaps, __contact: contact, __shot: render, __sheet: sheet, __names: () => Object.keys(scenes), __info: info, __stress: stress, __probe: riderProbe, __ready: true });
