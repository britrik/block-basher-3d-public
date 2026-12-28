// Throwaway harness: renders the sloth alone in the game's lighting and returns PNG data URLs.
import {
  ACESFilmicToneMapping,
  CanvasTexture,
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { createSloth } from '../src/render/sloth';
import type { FrameContext, Pose } from '../src/render/view';
import type { PlayerState, Sim, SimEvent } from '../src/sim/types';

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
  grad.addColorStop(1, '#FFD9A0');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  scene.background = tex;
}
scene.add(new HemisphereLight(new Color('#9CC8FF'), new Color('#8FB36A'), 1.1));
const sun = new DirectionalLight(new Color('#FFE3B0'), 3);
const sunDir = new Vector3(-0.5, 0.75, -0.4).normalize();
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -4;
sun.shadow.camera.right = 4;
sun.shadow.camera.top = 4;
sun.shadow.camera.bottom = -4;
sun.shadow.camera.near = 0.5;
sun.shadow.camera.far = 30;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 3;
scene.add(sun, sun.target);
const ground = new Mesh(new PlaneGeometry(60, 60), new ShadowMaterial({ color: new Color('#3B4A8C'), opacity: 0.4 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

let sloth = createSloth();
scene.add(sloth.object);
function fresh(): void {
  scene.remove(sloth.object);
  sloth.object.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as ShadowMaterial).dispose();
    }
  });
  sloth = createSloth();
  scene.add(sloth.object);
}
const camera = new PerspectiveCamera(60, 1, 0.05, 200);

const player: PlayerState = {
  pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, mode: 'ground', speed: 0,
  modeTime: 0, swingTime: -1, swingSide: 1, chain: 0, chainHeat: 0, festival: 0,
};
const sim = { world: null, player, targets: [], step() {}, drainEvents: () => [] } as unknown as Sim;
const pose: Pose = { pos: player.pos, yaw: 0, pitch: 0, bank: 0 };
let time = 0;
let events: SimEvent[] = [];
let tier: 'high' | 'low' = 'high';

function frame(dt: number, realDt = dt): void {
  time += realDt;
  pose.pos = player.pos;
  pose.yaw = player.yaw;
  pose.pitch = player.pitch;
  pose.bank = player.bank;
  const f: FrameContext = {
    sim, player, pose, dt, realDt, time, camera,
    settings: { thrill: 0.6, shake: 0.7, sound: 0.7, music: 0.5, hitStop: true, buzz: false, tilt: false, preset: 'fun' },
    events, tier,
  };
  sloth.update(f);
  events = [];
}

function reset(): void {
  tier = 'high';
  Object.assign(player, {
    pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, mode: 'ground', speed: 0,
    modeTime: 0, swingTime: -1, swingSide: 1, festival: 0, chainHeat: 0,
  });
}

/** Steps the sloth for `seconds` with a movement integrator. */
function run(seconds: number, each?: (t: number) => void): void {
  const dt = 1 / 60;
  let t = 0;
  while (t < seconds - 1e-9) {
    const h = Math.min(dt, seconds - t);
    each?.(t);
    player.pos.x += player.vel.x * h;
    player.pos.y += player.vel.y * h;
    player.pos.z += player.vel.z * h;
    if (player.mode === 'ground') player.pos.y = 0;
    player.speed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    player.modeTime += h;
    frame(h);
    t += h;
  }
}

type Cam = 'front' | 'three' | 'back' | 'side' | 'glideFront' | 'below' | 'face' | 'backThree' | 'chase' | 'chaseZoom';

/** The game's chase camera at rest (src/camera/chase.ts): 5.4 m back and 2.2 m up, further out at speed. */
function chaseEye(p: Vector3, fwd: Vector3, eye: Vector3, target: Vector3): number {
  const s = Math.min(1, Math.max(0, (player.speed - 11) / 29));
  const speedT = s * s * (3 - 2 * s);
  const back = 5.4 + (9 - 5.4) * speedT;
  const rise = 2.2 + (3.1 - 2.2) * speedT;
  const elev = Math.atan2(rise, back) + (player.mode === 'glide' ? -player.pitch * 0.55 : 0);
  const reach = Math.hypot(back, rise);
  const head = p.clone().add(new Vector3(0, 1.25, 0));
  eye.copy(head).addScaledVector(fwd, -reach * Math.cos(elev)).add(new Vector3(0, reach * Math.sin(elev), 0));
  target.copy(head).addScaledVector(fwd, 1.5 + 2.5 * speedT).add(new Vector3(0, 0.35, 0));
  return 60 + 32 * 0.6 * speedT;
}
function place(cam: Cam): void {
  const p = new Vector3(player.pos.x, player.pos.y, player.pos.z);
  const fwd = new Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw));
  const right = new Vector3(-Math.cos(player.yaw), 0, Math.sin(player.yaw));
  const look = p.clone().add(new Vector3(0, 0.78, 0));
  let eye: Vector3;
  camera.fov = 32;
  switch (cam) {
    case 'front': eye = p.clone().addScaledVector(fwd, 4.6).add(new Vector3(0, 1.0, 0)); break;
    case 'three': eye = p.clone().addScaledVector(fwd, 3.6).addScaledVector(right, -2.6).add(new Vector3(0, 1.5, 0)); break;
    case 'side': eye = p.clone().addScaledVector(right, -4.8).add(new Vector3(0, 0.9, 0)); break;
    case 'backThree': eye = p.clone().addScaledVector(fwd, -3.4).addScaledVector(right, 2.6).add(new Vector3(0, 1.6, 0)); break;
    case 'face': eye = p.clone().addScaledVector(fwd, 2.0).add(new Vector3(0, 1.25, 0)); look.y = p.y + 1.15; camera.fov = 30; break;
    case 'glideFront': eye = p.clone().addScaledVector(fwd, 4.8).addScaledVector(right, -1.2).add(new Vector3(0, 0.3, 0)); look.y = p.y + 0.6; break;
    case 'chase': eye = new Vector3(); camera.fov = chaseEye(p, fwd, eye, look); break;
    case 'chaseZoom': {
      eye = new Vector3();
      chaseEye(p, fwd, eye, look);
      // Same viewpoint, narrow lens on the sloth, for inspecting the gameplay view.
      look.copy(p).add(new Vector3(0, 0.72, 0));
      camera.fov = 15;
      if (player.mode !== 'ground') camera.fov = 22;
      if (player.mode === 'glide') camera.fov = 24;
      break;
    }
    case 'below': eye = p.clone().addScaledVector(fwd, 2.5).add(new Vector3(0, -2.2, 0)); look.y = p.y + 0.6; camera.fov = 50; break;
    default:
      eye = p.clone().addScaledVector(fwd, -6.5).add(new Vector3(0, 2.6, 0));
      look.copy(p).add(new Vector3(0, 1.0, 0)).addScaledVector(fwd, 2);
      camera.fov = 60;
  }
  camera.position.copy(eye);
  camera.lookAt(look);
  sun.position.copy(p).addScaledVector(sunDir, 12);
  sun.target.position.copy(p);
  ground.position.set(p.x, 0, p.z);
  ground.visible = player.pos.y < 3;
}

interface Scene1 { cam: Cam; setup: () => void }
const scenes: Record<string, Scene1> = {};
const add = (name: string, cam: Cam, setup: () => void) => { scenes[name] = { cam, setup }; };

add('front', 'front', () => run(1.5));
add('three', 'three', () => run(1.5));
add('back', 'back', () => run(1.5));
add('backThree', 'backThree', () => run(1.5));
add('side', 'side', () => run(1.5));
add('face', 'face', () => run(1.5));
for (let k = 0; k < 4; k++) {
  add(`run${k}`, 'side', () => {
    player.vel.z = 9;
    const period = 1 / (1.5 + 9 * 0.23);
    run(2 + (period * k) / 4);
  });
}
add('runThree', 'three', () => { player.vel.z = 9; run(2.03); });
add('runBack', 'back', () => { player.vel.z = 10; run(2.05); });
add('runFast', 'three', () => { player.vel.z = 15; run(2.05); });
for (const [k, t] of [[0, 0.03], [1, 0.1], [2, 0.15], [3, 0.24]] as const) {
  add(`swing${k}`, 'three', () => {
    run(1);
    player.swingTime = 0;
    run(t, (tt) => { player.swingTime = tt; });
    player.swingTime = t;
    frame(0.0001);
  });
}
add('swingBack', 'back', () => {
  run(1);
  run(0.15, (tt) => { player.swingTime = tt; });
});
add('swingRun', 'three', () => {
  player.vel.z = 9;
  run(1.5);
  run(0.14, (tt) => { player.swingTime = tt; });
});
add('backhand', 'three', () => {
  run(1);
  player.swingSide = -1;
  run(0.15, (tt) => { player.swingTime = tt; });
});
const glideSetup = (speed: number, pitch: number, bank = 0) => () => {
  player.pos.y = 12;
  player.mode = 'glide';
  player.pitch = pitch;
  player.bank = bank;
  events.push({ type: 'glideOpen', pos: player.pos });
  player.vel = { x: 0, y: Math.sin(pitch) * speed, z: Math.cos(pitch) * speed };
  run(1.5);
};
add('glideBack', 'back', glideSetup(18, -0.08));
add('glideFront', 'glideFront', glideSetup(18, -0.08));
add('glideThree', 'three', glideSetup(18, -0.08));
add('glideBank', 'back', glideSetup(20, -0.05, 0.6));
add('dive', 'back', glideSetup(40, -0.85));
add('diveFront', 'glideFront', glideSetup(40, -0.85));
add('swoop', 'three', glideSetup(26, 0.35));
// The gameplay view at the game's camera distance, plus a narrow lens from the same spot.
for (const [suffix, cam] of [['', 'chase'], ['Z', 'chaseZoom']] as const) {
  add(`chaseIdle${suffix}`, cam, () => run(1.5));
  add(`chaseRun${suffix}`, cam, () => { player.vel.z = 10; run(2.05); });
  add(`chaseRunB${suffix}`, cam, () => { player.vel.z = 10; run(2.19); });
  add(`chaseFast${suffix}`, cam, () => { player.vel.z = 15.5; run(2.1); });
  add(`chaseTurn${suffix}`, cam, () => {
    player.vel.z = 11;
    run(1.8, (t) => {
      if (t < 0.8) return;
      player.yaw -= 2.2 / 60;
      player.vel.x = 11 * Math.sin(player.yaw);
      player.vel.z = 11 * Math.cos(player.yaw);
    });
  });
  add(`chaseSwing${suffix}`, cam, () => {
    player.vel.z = 10;
    run(1.5);
    run(0.15, (tt) => { player.swingTime = tt; });
  });
  add(`chaseSwingB${suffix}`, cam, () => {
    player.vel.z = 10;
    player.swingSide = -1;
    run(1.5);
    run(0.2, (tt) => { player.swingTime = tt; });
  });
  add(`chaseJump${suffix}`, cam, () => {
    player.vel.z = 10;
    run(1.5);
    player.mode = 'air';
    player.vel.y = 15;
    events.push({ type: 'jump', pos: player.pos });
    run(0.3, () => { player.vel.y -= 28 / 60; });
  });
  add(`chaseFall${suffix}`, cam, () => {
    player.vel.z = 10;
    run(1.5);
    player.mode = 'air';
    player.pos.y = 3;
    player.vel.y = -10;
    run(0.4, () => { player.vel.y -= 40 / 60; });
  });
  add(`chaseGlide${suffix}`, cam, glideSetup(18, -0.08));
  add(`chaseBank${suffix}`, cam, glideSetup(20, -0.05, 0.6));
  add(`chaseDive${suffix}`, cam, glideSetup(40, -0.85));
  add(`chaseRoll${suffix}`, cam, () => {
    glideSetup(20, -0.05)();
    run(0.14, (tt) => { player.swingTime = tt; });
  });
}
add('glideOpening', 'three', () => {
  player.pos.y = 12;
  player.mode = 'air';
  player.vel = { x: 0, y: -2, z: 14 };
  run(0.3);
  player.mode = 'glide';
  events.push({ type: 'glideOpen', pos: player.pos });
  run(0.09);
});
add('glideRoll', 'back', () => {
  glideSetup(20, -0.05)();
  run(0.14, (tt) => { player.swingTime = tt; });
});
add('yawn', 'three', () => run(6.6));
add('yawnFace', 'face', () => run(6.6));
add('grinFace', 'face', () => { player.vel.z = 15; run(2.05); });
add('scratch', 'three', () => run(5 + 14 + 1.6));
add('jump', 'three', () => {
  run(1);
  player.mode = 'air';
  player.vel = { x: 0, y: 15, z: 3 };
  events.push({ type: 'jump', pos: player.pos });
  run(0.12, () => { player.vel.y -= 28 / 60; });
});
add('apex', 'three', () => {
  run(1);
  player.mode = 'air';
  player.pos.y = 3.6;
  player.vel = { x: 0, y: 0.3, z: 3 };
  run(0.4, () => { player.pos.y = 3.6; });
});
add('fall', 'three', () => {
  run(1);
  player.mode = 'air';
  player.pos.y = 3;
  player.vel = { x: 0, y: -12, z: 3 };
  run(0.5, () => { player.vel.y = -12; });
});
add('land', 'three', () => {
  run(1);
  events.push({ type: 'land', pos: player.pos, impact: 16 });
  run(0.07);
});
add('rescue', 'three', () => {
  player.mode = 'rescue';
  player.pos.y = 6;
  player.vel = { x: 0, y: 2, z: 4 };
  run(1.3, () => { player.pos.y = 6; });
});
add('lowTier', 'three', () => { tier = 'low'; run(1.5); });
add('dance', 'three', () => {
  player.festival = 20;
  run(2.2);
});
add('hitstop', 'three', () => {
  run(1);
  run(0.14, (tt) => { player.swingTime = tt; });
  for (let i = 0; i < 3; i++) frame(0, 1 / 60);
});

function render(name: string, w: number, h: number): string {
  const s = scenes[name];
  if (!s) throw new Error(`no scene ${name}`);
  reset();
  fresh();
  frame(0);
  s.setup();
  place(s.cam);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png');
}

async function sheet(names: string[], cell: number, cols: number): Promise<string> {
  const rows = Math.ceil(names.length / cols);
  const c = document.createElement('canvas');
  c.width = cols * cell;
  c.height = rows * cell;
  const g = c.getContext('2d')!;
  for (let i = 0; i < names.length; i++) {
    const url = render(names[i]!, cell, cell);
    const img = new Image();
    img.src = url;
    await img.decode();
    const x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
    g.drawImage(img, x, y);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(x, y, 150, 22);
    g.fillStyle = '#fff';
    g.font = '15px sans-serif';
    g.fillText(names[i]!, x + 6, y + 16);
  }
  return c.toDataURL('image/png');
}

function info(): unknown {
  const info = renderer.info;
  render('front', 64, 64);
  let nan = 0;
  sloth.object.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const n = m.geometry.getAttribute('normal');
    if (n) for (let i = 0; i < n.array.length; i++) if (!Number.isFinite(n.array[i]!)) nan++;
  });
  return { nan, stats: sloth.stats, calls: info.render.calls, triangles: info.render.triangles, tip: sloth.stickTip.toArray(), base: sloth.stickBase.toArray() };
}

function tipPath(): number[][] {
  reset();
  fresh();
  frame(0);
  run(1);
  const out: number[][] = [];
  run(0.34, (tt) => {
    player.swingTime = tt;
    out.push([tt, sloth.stickTip.x, sloth.stickTip.y, sloth.stickTip.z]);
  });
  return out;
}

function probe(t: number): unknown {
  reset();
  fresh();
  frame(0);
  run(1);
  run(t, (tt) => { player.swingTime = tt; });
  const out: Record<string, number[]> = {};
  sloth.object.traverse((o) => {
    if (['upperArmR', 'foreArmR', 'handR', 'chest'].includes(o.name)) {
      const v = new Vector3();
      o.getWorldPosition(v);
      out[o.name] = [...v.toArray().map((x) => +x.toFixed(2)), +o.rotation.x.toFixed(2), +o.rotation.y.toFixed(2), +o.rotation.z.toFixed(2)];
    }
  });
  out.tip = sloth.stickTip.toArray().map((x) => +x.toFixed(2));
  return out;
}

function feet(v: number): number[][] {
  reset();
  fresh();
  frame(0);
  player.vel.z = v;
  run(2);
  const out: number[][] = [];
  const a = new Vector3(), b = new Vector3();
  run(0.4, () => {
    sloth.object.traverse((o) => {
      if (o.name === 'footL') o.getWorldPosition(a);
      if (o.name === 'footR') o.getWorldPosition(b);
    });
    out.push([a.y, a.z - player.pos.z, b.y, b.z - player.pos.z].map((x) => +x.toFixed(3)));
  });
  return out;
}

Object.assign(window, { __feet: feet, __probe: probe, __shot: render, __sheet: sheet, __names: () => Object.keys(scenes), __info: info, __tipPath: tipPath, __ready: true });
