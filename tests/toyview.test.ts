import { InstancedMesh, PerspectiveCamera, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/settings';
import { ARTS, createToysView, TOY_BUDGET, type ToysView } from '../src/render/toys';
import { DETAILS, triangles, type DetailName } from '../src/render/toys/build';
import type { FrameContext, Tier } from '../src/render/view';
import { GameCore } from '../src/game';
import { createSim } from '../src/sim/sim';
import type { InputFrame, PlayerState, Sim, SimEvent, ToyKind, ToyState, World } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

const COUNTS: Readonly<Record<ToyKind, number>> = { drum: 5, bellflower: 6, jelly: 4, melon: 4, lantern: 8, popcorn: 3, cloud: 4, puffer: 4 };
const FLYING: ReadonlySet<ToyKind> = new Set(['lantern', 'popcorn', 'cloud', 'puffer']);
const KINDS = Object.keys(COUNTS) as ToyKind[];

/** The island as far as the toys need it: flat ground at y 0. */
const world = {
  groundHeight: () => 0,
  terrainHeight: () => 0,
  terrainNormal: (_x: number, _z: number, out: { x: number; y: number; z: number }) => Object.assign(out, { x: 0, y: 1, z: 0 }),
  islands: [],
} as unknown as World;

function toy(id: number, kind: ToyKind, variant: number, x: number, z: number): ToyState {
  const y = FLYING.has(kind) ? 10 : 0;
  return {
    id, kind, variant, scale: 1, home: { x, y, z }, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: Math.PI,
    sinceWhack: Number.MAX_SAFE_INTEGER, sinceFire: Number.MAX_SAFE_INTEGER, hitDir: { x: 0, y: 0, z: 1 }, charge: kind === 'popcorn' ? 1 : 0,
  };
}

/** Every toy of the spec, in rows in front of a camera at the origin looking down +Z. */
function island(spacing = 4): ToyState[] {
  const out: ToyState[] = [];
  let row = 0;
  for (const kind of KINDS) {
    for (let i = 0; i < COUNTS[kind]; i += 1) out.push(toy(out.length, kind, i, (i - (COUNTS[kind] - 1) / 2) * spacing, 8 + row * spacing));
    row += 1;
  }
  return out;
}

interface Harness {
  view: ToysView;
  frame: FrameContext;
  events: SimEvent[];
  step(dt?: number): void;
}

function harness(toys: ToyState[], tier: Tier = 'high'): Harness {
  const view = createToysView(toys, tier);
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 900);
  camera.position.set(0, 3, -4);
  camera.lookAt(0, 3, 20);
  camera.updateMatrixWorld();
  const player = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } } as unknown as PlayerState;
  const events: SimEvent[] = [];
  const sim = { world, player, targets: [], friends: [], toys } as unknown as Sim;
  const frame: FrameContext = {
    sim, player, pose: { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0 }, friends: [], dt: 1 / 60, realDt: 1 / 60, time: 0, steps: 1, alpha: 1,
    camera, settings: { ...PRESETS.fun, sound: 0, music: 0, buzz: false, tilt: false, preset: 'fun' }, events, tier,
  };
  return {
    view, frame, events,
    step(dt = 1 / 60): void {
      frame.dt = dt;
      frame.realDt = dt;
      frame.time += dt;
      view.update(frame);
      events.length = 0;
    },
  };
}

function meshes(view: ToysView): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  view.object.traverse(o => { if (o instanceof InstancedMesh) out.push(o); });
  return out;
}

function whack(h: Harness, t: ToyState, strength = 1): void {
  t.sinceWhack = 0;
  t.hitDir = { x: 0.3, y: 0, z: 0.95 };
  h.events.push({ type: 'toy', action: 'whack', kind: t.kind, variant: t.variant, pos: { ...t.pos }, dir: { ...t.hitDir }, id: t.id, strength });
}

/** The instance data of a toy's mesh: matrices and the four state vectors of the drawn slots. */
function snapshot(view: ToysView, kind: ToyKind): number[] {
  const out: number[] = [];
  for (const mesh of meshes(view)) {
    if (!mesh.name.startsWith(`toys-${kind}-`)) continue;
    const n = mesh.count;
    out.push(...Array.from(mesh.instanceMatrix.array as Float32Array).slice(0, n * 16));
    for (const name of ['aToyA', 'aToyB', 'aToyC', 'aToyD']) out.push(...Array.from(mesh.geometry.getAttribute(name).array as Float32Array).slice(0, n * 4));
  }
  return out;
}

describe('toy budgets', () => {
  it('keeps every toy and effect together under the tier budget, even with all of them in view', () => {
    for (const tier of ['high', 'low'] as Tier[]) {
      let far = 0;
      for (const kind of KINDS) far += COUNTS[kind] * triangles(ARTS[kind].geometry(tier === 'high' ? 'highFar' : 'lowFar'));
      const h = harness(island(), tier);
      h.step();
      expect(h.view.stats.drawn).toBe(38);
      // The floor: every toy at its far level, plus the effects at their fullest.
      expect(far + h.view.stats.effects).toBeLessThanOrEqual(TOY_BUDGET[tier]);
      expect(h.view.stats.triangles + h.view.stats.effects).toBeLessThanOrEqual(TOY_BUDGET[tier]);
      // And the near level really is used for the ones close by.
      console.log(`${tier}: all far ${far}, effects at most ${h.view.stats.effects}, drawn ${h.view.stats.triangles} with ${h.view.stats.near} near`);
      // On low, the fuller clouds leave room for the nearest two even with every toy in view.
      expect(h.view.stats.near).toBeGreaterThan(tier === 'high' ? 6 : 1);
    }
  });

  it('draws each kind in at most two instanced meshes and the effects in two', () => {
    const h = harness(island());
    h.step();
    const all = meshes(h.view);
    for (const kind of KINDS) expect(all.filter(m => m.name.startsWith(`toys-${kind}-`))).toHaveLength(2);
    // The sprite batch is a plain mesh; the bits are instanced.
    let fxDraws = 0;
    h.view.fx.object.traverse(o => { if ((o as { isMesh?: boolean }).isMesh) fxDraws += 1; });
    expect(fxDraws).toBeLessThanOrEqual(4);
    expect(h.view.stats.draws).toBeLessThanOrEqual(16);
  });

  it('shares one program for every kind, and one for their shadows', () => {
    const h = harness(island());
    const keys = new Set<string>();
    const depthKeys = new Set<string>();
    const sources = new Set<string>();
    for (const mesh of meshes(h.view)) {
      const material = mesh.material as Material;
      keys.add(material.customProgramCacheKey());
      sources.add(material.onBeforeCompile.toString());
      if (mesh.customDepthMaterial) depthKeys.add(mesh.customDepthMaterial.customProgramCacheKey());
      if (mesh.name.startsWith('toys-')) expect(mesh.castShadow).toBe(true);
    }
    expect([...keys]).toEqual(['toy']);
    expect([...depthKeys]).toEqual(['toyDepth']);
    expect(sources.size).toBe(1);
  });

  it('has a far level of detail lighter than the near one for every kind and tier', () => {
    for (const kind of KINDS) {
      const count = (d: DetailName): number => triangles(ARTS[kind].geometry(d));
      expect(count('highFar')).toBeLessThan(count('highNear') * 0.5);
      expect(count('lowFar')).toBeLessThan(count('lowNear') * 0.6);
      expect(count('lowNear')).toBeLessThan(count('highNear'));
      for (const d of Object.keys(DETAILS) as DetailName[]) {
        const g = ARTS[kind].geometry(d);
        for (const name of ['position', 'normal', 'color', 'aPat', 'aFace']) {
          for (const v of g.getAttribute(name).array as Float32Array) expect(Number.isFinite(v)).toBe(true);
        }
      }
    }
  });
});

describe('toy reactions', () => {
  it('answers a whack in the very frame it happens, for every kind', () => {
    for (const kind of KINDS) {
      const t = toy(0, kind, 1, 0, 8);
      const h = harness([t]);
      for (let i = 0; i < 30; i += 1) h.step();
      const before = snapshot(h.view, kind);
      // What idling alone would change in one frame.
      h.step();
      const idle = snapshot(h.view, kind);
      const drift = Math.max(...idle.map((v, i) => Math.abs(v - before[i]!)));
      whack(h, t);
      h.step();
      const after = snapshot(h.view, kind);
      const change = Math.max(...after.map((v, i) => Math.abs(v - idle[i]!)));
      expect(change, kind).toBeGreaterThan(Math.max(0.05, drift * 3));
    }
  });

  it('never jumps between frames through a whack and a breath of fire, at 30, 60, 144 Hz and through hit-stop', () => {
    for (const rate of [30, 60, 144]) {
      for (const kind of KINDS) {
        const t = toy(0, kind, 2, 0, 8);
        const h = harness([t]);
        for (let i = 0; i < 20; i += 1) h.step(1 / rate);
        let last = snapshot(h.view, kind);
        let worst = 0;
        const frames = Math.round(rate * 4);
        for (let i = 0; i < frames; i += 1) {
          if (i === 2) whack(h, t);
          if (i === Math.round(rate * 1.5)) {
            t.sinceFire = 0;
            h.events.push({ type: 'toy', action: 'fire', kind, variant: 2, pos: { ...t.pos }, dir: { x: 0, y: 0, z: 1 }, id: 0, strength: 1 });
          }
          // A hit-stop: no visual time passes for a few frames.
          h.step(i > 30 && i < 34 ? 0 : 1 / rate);
          t.sinceWhack += 1 / rate;
          t.sinceFire += 1 / rate;
          const now = snapshot(h.view, kind);
          // Translation in the matrix (elements 12..14 of each 16) is the part that would read as a snap.
          for (let k = 12; k < 15; k += 1) worst = Math.max(worst, Math.abs(now[k]! - last[k]!));
          last = now;
        }
        expect(worst, `${kind} at ${rate} Hz`).toBeLessThan(0.35);
      }
    }
  });

  it('follows a rolling melon smoothly between simulation steps on a fast display', () => {
    const t = toy(0, 'melon', 0, 0, 8);
    const h = harness([t]);
    h.step();
    const xs: number[] = [];
    // The simulation moves it at 6 m/s in 60 Hz steps; the display runs at 120 Hz.
    for (let i = 0; i < 40; i += 1) {
      if (i % 2 === 0) { t.pos.x += 0.1; t.vel.x = 6; }
      h.frame.steps = i % 2 === 0 ? 1 : 0;
      h.frame.alpha = i % 2 === 0 ? 0.25 : 0.75;
      h.step(1 / 120);
      xs.push(snapshot(h.view, 'melon')[12]!);
    }
    const steps = xs.slice(1).map((x, i) => x - xs[i]!);
    for (const s of steps.slice(4)) expect(s).toBeGreaterThan(0.02);
  });

  it('stays finite when time stands still, spikes, or the state is extreme', () => {
    const toys = island();
    const h = harness(toys);
    for (const dt of [0, 0, 0.5, 2, 1 / 60, 0, 0.0001]) h.step(dt);
    for (const t of toys) { whack(h, t); t.charge = 1; t.vel = { x: 40, y: -30, z: 12 }; }
    for (const dt of [0, 3, 1 / 60, 0.25, 0]) h.step(dt);
    for (const t of toys) { t.sinceWhack = Number.MAX_SAFE_INTEGER; t.sinceFire = Number.NaN; t.charge = Number.NaN; }
    for (let i = 0; i < 5; i += 1) h.step();
    for (const kind of KINDS) for (const v of snapshot(h.view, kind)) expect(Number.isFinite(v), kind).toBe(true);
  });

  it('plays the drum fill and the lantern show at a finale', () => {
    const toys = island();
    const h = harness(toys);
    h.step();
    const lantern = toys.find(t => t.kind === 'lantern')!;
    for (const t of toys) if (t.kind === 'lantern') t.charge = 1;
    h.events.push({ type: 'toy', action: 'finale', kind: 'lantern', variant: 0, pos: { ...lantern.pos }, dir: { x: 0, y: 0, z: 1 }, id: lantern.id, strength: 1 });
    const drum = toys.find(t => t.kind === 'drum')!;
    h.events.push({ type: 'toy', action: 'finale', kind: 'drum', variant: 0, pos: { ...drum.pos }, dir: { x: 0, y: 0, z: 1 }, id: drum.id, strength: 1 });
    const drums = h.view.actors.filter(a => a.toy.kind === 'drum');
    let beats = 0;
    for (let i = 0; i < 150; i += 1) {
      h.step();
      if (i === 0) expect(h.view.fx.showing).toBe(true);
      for (const a of drums) if (a.tWhack === 0) beats += 1;
    }
    // Three beats for each of the five drums.
    expect(beats).toBe(15);
  });
});

describe('toy culling', () => {
  it('hides ground toys beyond about 90 m but keeps flying ones in sight further', () => {
    const toys = [toy(0, 'drum', 0, 0, 100), toy(1, 'lantern', 0, 0, 150), toy(2, 'melon', 0, 0, 60)];
    const h = harness(toys);
    h.step();
    const [drum, lantern, melon] = h.view.actors;
    expect(drum!.visible).toBe(false);
    expect(lantern!.visible).toBe(true);
    expect(melon!.visible).toBe(true);
  });

  it('adds nothing at all while the island has no toys', () => {
    const h = harness([]);
    h.step();
    expect(h.view.object.children).toHaveLength(0);
  });
});

describe('toys in the real game loop', () => {
  const settings = { ...PRESETS.fun, sound: 0, music: 0, buzz: false, tilt: false, preset: 'fun' as const };
  function game(rate: number) {
    const world = createWorld();
    const sim = createSim(world);
    const core = new GameCore(sim, () => settings);
    core.start();
    const view = createToysView(sim.toys, 'high');
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 900);
    const frame: FrameContext = {
      sim, player: sim.player, pose: core.pose, friends: core.friends.drawn, dt: 0, realDt: 0, time: 0, steps: 0, alpha: 1,
      camera, settings, events: core.events, tier: 'high',
    };
    const input: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };
    const tick = (): void => {
      core.frame(1 / rate, input, 0);
      frame.dt = core.dt;
      frame.realDt = core.realDt;
      frame.time = core.time;
      frame.steps = core.steps;
      frame.alpha = core.alpha;
      camera.position.set(core.pose.pos.x, core.pose.pos.y + 3, core.pose.pos.z - 6);
      camera.lookAt(core.pose.pos.x, core.pose.pos.y + 1, core.pose.pos.z + 10);
      camera.updateMatrixWorld();
      view.update(frame);
    };
    return { sim, core, view, input, tick };
  }

  it('keeps step with the game clock, so a struck melon glides evenly at 144 Hz', () => {
    for (const rate of [144, 75, 60, 30]) {
      const g = game(rate);
      for (let i = 0; i < 30; i += 1) g.tick();
      const melon = g.sim.toys.find(t => t.kind === 'melon')!;
      const actor = g.view.actors.find(a => a.toy === melon)!;
      melon.vel.x = 15; melon.vel.y = 9;
      const xs: number[] = [];
      for (let i = 0; i < Math.round(rate * 0.6); i += 1) { g.tick(); xs.push(actor.pos.x); }
      // Steady sideways speed through the air, before the first bounce: every frame should move it alike.
      const moves = xs.slice(3).map((x, i) => x - xs[i + 2]!);
      const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
      const worst = Math.max(...moves.map(m => Math.abs(m - mean)));
      expect(worst / mean, `${rate} Hz`).toBeLessThan(0.12);
    }
  });
});
