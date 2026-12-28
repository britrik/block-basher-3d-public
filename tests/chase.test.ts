import { describe, expect, it } from 'vitest';
import { ChaseCamera, insideIsland, type ChaseOutput, type ChasePose } from '../src/camera/chase';
import { makeRng } from '../src/core/math';
import { createPlayer } from '../src/sim/player';
import { createSim } from '../src/sim/sim';
import type { InputFrame, PlayerState, World } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

const DEG = Math.PI / 180;
const world: World = createWorld();
const still = { lookX: 0, lookY: 0 };

function poseOf(player: PlayerState): ChasePose {
  return { pos: { ...player.pos }, yaw: player.yaw, pitch: player.pitch, bank: player.bank };
}

function direction(out: ChaseOutput): { x: number; y: number; z: number } {
  const x = out.target.x - out.pos.x;
  const y = out.target.y - out.pos.y;
  const z = out.target.z - out.pos.z;
  const length = Math.hypot(x, y, z);
  return { x: x / length, y: y / length, z: z / length };
}

function angleBetween(a: ChaseOutput, b: ChaseOutput): number {
  const da = direction(a);
  const db = direction(b);
  return Math.acos(Math.min(1, da.x * db.x + da.y * db.y + da.z * db.z));
}

/** A player gliding over the flat meadow, for tests that do not need the full simulation. */
function glider(speed: number, bank: number, pitch = 0): PlayerState {
  const player = createPlayer(world);
  player.mode = 'glide';
  player.pos.y = 14;
  player.speed = speed;
  player.bank = bank;
  player.pitch = pitch;
  player.vel.x = 0;
  player.vel.y = Math.sin(pitch) * speed;
  player.vel.z = Math.cos(pitch) * speed;
  return player;
}

describe('ChaseCamera', () => {
  it('never comes within 0.3 m of the terrain or enters an island across a 60 s random flight', () => {
    const rng = makeRng(99);
    const sim = createSim(world);
    const camera = new ChaseCamera();
    const settings = { thrill: 1, shake: 1 };
    const frame: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };
    const starts = [
      { x: 3, z: 118 },
      { x: world.islands[0]!.x + 4, z: world.islands[0]!.z },
      { x: world.islands[2]!.x - 10, z: world.islands[2]!.z + 6 },
      { x: -85, z: 25 },
    ];
    let worstClearance = Infinity;
    let flewFast = false;
    const step = 1 / 60;
    for (let leg = 0; leg < starts.length; leg += 1) {
      const start = starts[leg]!;
      const player = sim.player;
      player.pos.x = start.x;
      player.pos.z = start.z;
      player.pos.y = world.groundHeight(start.x, 1e4, start.z) + 0.05;
      player.vel.x = 0;
      player.vel.y = 0;
      player.vel.z = 0;
      player.mode = 'air';
      player.yaw = rng() * Math.PI * 2;
      camera.reset(poseOf(player));
      let hold = 0;
      for (let t = 0; t < 15; t += step) {
        hold -= step;
        if (hold <= 0) {
          hold = 0.4 + rng() * 1.6;
          frame.moveX = rng() * 2 - 1;
          frame.moveY = rng() < 0.6 ? rng() : -rng();
          frame.jump = rng() < 0.5;
          frame.whack = rng() < 0.3;
        }
        frame.lookX = rng() < 0.05 ? (rng() - 0.5) * 0.4 : 0;
        frame.lookY = rng() < 0.05 ? (rng() - 0.5) * 0.4 : 0;
        sim.step(frame, camera.yaw, step);
        for (const event of sim.drainEvents()) {
          if (event.type === 'slam') camera.punch('slam', 1);
          if (event.type === 'land') camera.punch('land', 0.5);
        }
        if (rng() < 0.02) camera.punch('hit', rng());
        const realDt = rng() < 0.1 ? step * (1 + rng() * 2) : step;
        const out = camera.update(poseOf(player), player, world, settings, frame, realDt, realDt);
        if (player.speed > 30) flewFast = true;
        expect(Number.isFinite(out.pos.x + out.pos.y + out.pos.z + out.fov + out.roll)).toBe(true);
        const clearance = out.pos.y - world.terrainHeight(out.pos.x, out.pos.z);
        worstClearance = Math.min(worstClearance, clearance);
        expect(insideIsland(world, out.pos.x, out.pos.y, out.pos.z, 0)).toBe(false);
      }
    }
    expect(worstClearance).toBeGreaterThanOrEqual(0.3);
    expect(flewFast).toBe(true);
  });

  it('keeps the field of view at 60 and the roll at 0 when thrill is 0', () => {
    const camera = new ChaseCamera();
    const calm = { thrill: 0, shake: 1 };
    let player = glider(44, 50 * DEG, -50 * DEG);
    camera.reset(poseOf(player));
    for (let i = 0; i < 600; i += 1) {
      if (i % 120 === 0) camera.punch('slam', 1);
      player = glider(44, (i % 200 < 100 ? 1 : -1) * 50 * DEG, -50 * DEG + i * 0.001);
      player.pos.z = i * 0.7;
      const out = camera.update(poseOf(player), player, world, calm, still, 1 / 60);
      expect(out.fov).toBe(60);
      expect(out.roll).toBe(0);
    }

    // The same flight with full thrill does widen and roll, so the check above means something.
    const wild = new ChaseCamera();
    let maxFov = 0;
    let maxRoll = 0;
    player = glider(44, 50 * DEG);
    wild.reset(poseOf(player));
    for (let i = 0; i < 300; i += 1) {
      player.pos.z = i * 0.7;
      const out = wild.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
      maxFov = Math.max(maxFov, out.fov);
      maxRoll = Math.max(maxRoll, out.roll);
    }
    expect(maxFov).toBeGreaterThan(88);
    expect(maxFov).toBeLessThanOrEqual(92 + 1e-9);
    expect(maxRoll).toBeGreaterThan(25 * DEG);
    expect(maxRoll).toBeLessThanOrEqual(28 * DEG + 1e-9);
  });

  it('never shakes more than 3 degrees, however much trauma piles up', () => {
    const shaken = new ChaseCamera();
    const steady = new ChaseCamera();
    const player = createPlayer(world);
    shaken.reset(poseOf(player));
    steady.reset(poseOf(player));
    let largest = 0;
    for (let i = 0; i < 900; i += 1) {
      if (i % 7 === 0) {
        shaken.punch('slam', 1, 1);
        shaken.punch('break', 1, 1);
        steady.punch('slam', 1, 1);
        steady.punch('break', 1, 1);
      }
      const a = shaken.update(poseOf(player), player, world, { thrill: 1, shake: 1 }, still, 1 / 60);
      const b = steady.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
      expect(a.pos).toEqual(b.pos);
      largest = Math.max(largest, angleBetween(a, b));
    }
    expect(largest).toBeLessThanOrEqual(3 * DEG);
    expect(largest).toBeGreaterThan(1.5 * DEG);
  });

  it('shakes smoothly rather than with white noise', () => {
    const shaken = new ChaseCamera();
    const steady = new ChaseCamera();
    const player = createPlayer(world);
    shaken.reset(poseOf(player));
    steady.reset(poseOf(player));
    let previous = 0;
    let biggestJump = 0;
    const dt = 1 / 240;
    for (let i = 0; i < 240; i += 1) {
      if (i % 20 === 0) {
        shaken.punch('slam', 1, 1);
        steady.punch('slam', 1, 1);
      }
      const a = shaken.update(poseOf(player), player, world, { thrill: 1, shake: 1 }, still, dt);
      const b = steady.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, dt);
      const angle = angleBetween(a, b);
      if (i > 0) biggestJump = Math.max(biggestJump, Math.abs(angle - previous));
      previous = angle;
    }
    // At 18 Hz a full swing takes 1/18 s, so a 1/240 s step moves only a fraction of the cap.
    expect(biggestJump).toBeLessThan(1.2 * DEG);
  });

  it('keeps shaking through hit-stop while the follow springs hold still', () => {
    const camera = new ChaseCamera();
    const player = createPlayer(world);
    player.vel.z = 9;
    player.speed = 9;
    camera.reset(poseOf(player));
    camera.update(poseOf(player), player, world, { thrill: 1, shake: 1 }, still, 1 / 60);
    const before = { ...camera.out.pos };
    const firstLook = direction(camera.out);
    camera.punch('slam', 1);
    let turned = 0;
    for (let i = 0; i < 5; i += 1) {
      const out = camera.update(poseOf(player), player, world, { thrill: 1, shake: 1 }, still, 0, 1 / 60);
      // Only the vertical punch, driven by real time, may move it.
      expect(out.pos.x).toBeCloseTo(before.x, 9);
      expect(out.pos.z).toBeCloseTo(before.z, 9);
      const look = direction(out);
      turned = Math.max(turned, Math.acos(Math.min(1, look.x * firstLook.x + look.y * firstLook.y + look.z * firstLook.z)));
    }
    expect(camera.out.pos.y).toBeLessThan(before.y - 0.1);
    expect(turned).toBeGreaterThan(0.2 * DEG);
  });

  it('leaves no residual velocity after reset', () => {
    const rng = makeRng(5);
    const wild = new ChaseCamera();
    let player = glider(40, 0.6, -0.8);
    wild.reset(poseOf(player));
    for (let i = 0; i < 400; i += 1) {
      player = glider(10 + rng() * 35, (rng() - 0.5) * 1.6, (rng() - 0.5) * 1.6);
      player.pos.x = Math.sin(i * 0.05) * 30;
      player.pos.z = i * 0.6;
      player.yaw = rng() * 6;
      if (i % 50 === 0) wild.punch('slam', 1, 1);
      wild.update(poseOf(player), player, world, { thrill: 1, shake: 1 }, { lookX: rng() * 0.1, lookY: 0 }, 1 / 60);
    }
    const standing = createPlayer(world);
    const fresh = new ChaseCamera();
    wild.reset(poseOf(standing));
    fresh.reset(poseOf(standing));
    let first: ChaseOutput | null = null;
    for (let i = 0; i < 120; i += 1) {
      const a = wild.update(poseOf(standing), standing, world, { thrill: 1, shake: 1 }, still, 1 / 60);
      const b = fresh.update(poseOf(standing), standing, world, { thrill: 1, shake: 1 }, still, 1 / 60);
      expect(a.pos.x).toBeCloseTo(b.pos.x, 9);
      expect(a.pos.y).toBeCloseTo(b.pos.y, 9);
      expect(a.pos.z).toBeCloseTo(b.pos.z, 9);
      expect(a.target).toEqual(b.target);
      expect(a.fov).toBe(b.fov);
      if (!first) first = JSON.parse(JSON.stringify(a)) as ChaseOutput;
      else expect(a.pos.y).toBeCloseTo(first.pos.y, 9);
    }
  });

  it('dips: walking off a ledge, the view hangs above him by up to 0.8 m x thrill', () => {
    const measure = (thrill: number): number => {
      const camera = new ChaseCamera();
      const player = createPlayer(world);
      player.pos.y = 30;
      camera.reset(poseOf(player));
      let lag = 0;
      player.mode = 'air';
      for (let i = 0; i < 40; i += 1) {
        player.vel.y -= 40 / 60;
        player.pos.y += player.vel.y / 60;
        const out = camera.update(poseOf(player), player, world, { thrill, shake: 0 }, still, 1 / 60);
        lag = Math.max(lag, out.target.y - (player.pos.y + 1.6));
      }
      return lag;
    };
    expect(measure(1)).toBeGreaterThan(0.7);
    expect(measure(1)).toBeLessThan(0.9);
    expect(measure(0.5)).toBeLessThan(0.5);
    expect(measure(0)).toBeLessThan(0.1);
  });

  it('turns the view right for positive look and recentres after a second', () => {
    const camera = new ChaseCamera();
    const player = createPlayer(world);
    player.vel.z = 8;
    camera.reset(poseOf(player));
    camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, { lookX: 0.5, lookY: 0 }, 1 / 60);
    expect(camera.yaw).toBeCloseTo(-0.5, 6);
    for (let i = 0; i < 50; i += 1) camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
    expect(camera.yaw).toBeCloseTo(-0.5, 6);
    for (let i = 0; i < 180; i += 1) camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
    expect(Math.abs(camera.yaw)).toBeLessThan(3 * DEG);
  });

  it('punches 0.35 m down on a slam and springs back', () => {
    const camera = new ChaseCamera();
    const player = createPlayer(world);
    camera.reset(poseOf(player));
    const rest = camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60).pos.y;
    camera.punch('slam', 1);
    let lowest = rest;
    for (let i = 0; i < 12; i += 1) lowest = Math.min(lowest, camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60).pos.y);
    expect(rest - lowest).toBeGreaterThan(0.3);
    expect(rest - lowest).toBeLessThanOrEqual(0.35 + 1e-9);
    for (let i = 0; i < 90; i += 1) camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
    expect(camera.out.pos.y).toBeCloseTo(rest, 3);
  });

  it('eases to the taller, more distant riding view in about 0.8 seconds', () => {
    const camera = new ChaseCamera();
    const player = glider(0, 0);
    player.pos.y = 20;
    player.vel.x = 0;
    player.vel.y = 0;
    player.vel.z = 0;
    camera.reset(poseOf(player));
    for (let i = 0; i < 120; i += 1) camera.update(poseOf(player), player, world, { thrill: 0, shake: 0 }, still, 1 / 60);
    const normal = Math.hypot(camera.out.pos.x - player.pos.x, camera.out.pos.z - player.pos.z);
    player.riding = 8;
    let after = normal;
    for (let i = 0; i < 48; i += 1) {
      const out = camera.update(poseOf(player), player, world, { thrill: 0, shake: 0 }, still, 1 / 60);
      after = Math.hypot(out.pos.x - player.pos.x, out.pos.z - player.pos.z);
    }
    expect(normal).toBeCloseTo(5.4, 1);
    expect(after).toBeGreaterThan(9.2);
    expect(after).toBeLessThanOrEqual(9.5);
    for (let i = 0; i < 80; i += 1) camera.update(poseOf(player), player, world, { thrill: 0, shake: 0 }, still, 1 / 60);
    expect(Math.hypot(camera.out.pos.x - player.pos.x, camera.out.pos.z - player.pos.z)).toBeCloseTo(9.5, 1);
    expect(camera.out.pos.y - player.pos.y - 1.25).toBeCloseTo(3, 1);
  });

  it('comes back upright when a loop is cut short part way round', () => {
    for (const cut of [1, 2.6, 3.5, 5]) {
      const camera = new ChaseCamera();
      const player = glider(30, 0);
      const settings = { thrill: 1, shake: 0 };
      const film = (flipPitch: number, frames: number): void => {
        for (let i = 0; i < frames; i += 1) camera.update({ ...poseOf(player), flipPitch, flipRoll: 0 }, player, world, settings, still, 1 / 60);
      };
      camera.reset(poseOf(player));
      film(0, 60);
      camera.notice({ type: 'trick', trick: 'loop', side: 1, pos: { ...player.pos } });
      for (let angle = 0; angle < cut; angle += 0.1) film(angle, 1);
      // The golden ribbon takes him: his turn is dropped at once.
      player.coasting = 10;
      film(0, 60);
      player.coasting = -1;
      film(0, 240);
      expect(camera.out.up.y, `cut at ${cut}`).toBeGreaterThan(0.9);
    }
  });

  it('widens quickly with speed and narrows slowly', () => {
    const timeTo = (fromSpeed: number, toSpeed: number): number => {
      const camera = new ChaseCamera();
      let player = glider(fromSpeed, 0);
      camera.reset(poseOf(player));
      for (let i = 0; i < 600; i += 1) camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
      const start = camera.out.fov;
      player = glider(toSpeed, 0);
      const goal = 60 + 32 * (toSpeed > fromSpeed ? 1 : 0);
      for (let i = 0; i < 600; i += 1) {
        const out = camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
        if (Math.abs(out.fov - goal) < Math.abs(goal - start) * 0.1) return i / 60;
      }
      return Infinity;
    };
    const up = timeTo(10, 45);
    const down = timeTo(45, 10);
    expect(up).toBeLessThan(0.5);
    expect(down).toBeGreaterThan(up * 3);
    expect(down).toBeLessThan(4);
  });

  it('compresses and sinks as he pulls out of a dive', () => {
    const camera = new ChaseCamera();
    let player = glider(42, 0, -55 * DEG);
    camera.reset(poseOf(player));
    for (let i = 0; i < 120; i += 1) camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
    // Level flight at the same speed for comparison.
    const level = new ChaseCamera();
    const flat = glider(42, 0, 0);
    level.reset(poseOf(flat));
    for (let i = 0; i < 240; i += 1) level.update(poseOf(flat), flat, world, { thrill: 1, shake: 0 }, still, 1 / 60);
    const levelDistance = Math.hypot(level.out.pos.x - flat.pos.x, level.out.pos.z - flat.pos.z);
    let closest = Infinity;
    for (let i = 0; i < 30; i += 1) {
      const pitch = -55 * DEG + (i / 30) * 60 * DEG;
      player = glider(42, 0, pitch);
      const out = camera.update(poseOf(player), player, world, { thrill: 1, shake: 0 }, still, 1 / 60);
      closest = Math.min(closest, Math.hypot(out.pos.x - player.pos.x, out.pos.y - player.pos.y - 1.25, out.pos.z - player.pos.z));
    }
    const levelReach = Math.hypot(levelDistance, level.out.pos.y - flat.pos.y - 1.25);
    expect(closest).toBeLessThan(levelReach * 0.9);
  });
});
