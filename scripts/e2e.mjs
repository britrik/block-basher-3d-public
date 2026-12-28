#!/usr/bin/env node
// End-to-end checks for the built game. Run `npm run build` first.
import { chromium } from 'playwright';
import { headersFor } from './headers.mjs';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve('.');
const DIST = resolve('dist');
const STANDALONE = resolve('dist-standalone/index.html');
const VIEWPORT = { width: 480, height: 270 };
const TIMEOUT = 30_000;
const ONLY = process.env.E2E_ONLY ?? '';
const failures = [];
const results = [];
const tests = [];
let sharedPlayingSession = null;
let sharedTitleSession = null;

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('dist/index.html is missing: run `npm run build` first.');
  process.exit(2);
}
if (!existsSync(STANDALONE)) {
  execFileSync('npm', ['run', 'build:standalone'], { stdio: 'inherit' });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const HEADERS = readFileSync(resolve('public/_headers'), 'utf8');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  let file = normalize(join(DIST, pathname));
  if (file !== DIST && !file.startsWith(`${DIST}${sep}`)) {
    response.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', ...headersFor(HEADERS, pathname) });
  createReadStream(file).pipe(response);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const baseUrl = `http://127.0.0.1:${server.address().port}/?debug`;

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--js-flags=--expose-gc'],
});

function record(name, result) {
  results.push({ name, result });
  console.log(`${result === 'PASS' ? 'PASS' : 'FAIL'} ${name}`);
}

async function makePage({ touch = false, reducedMotion = 'no-preference', init, url = baseUrl, blockNetwork = false } = {}) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    hasTouch: touch,
    isMobile: touch,
    deviceScaleFactor: 1,
    reducedMotion,
  });
  if (init) await context.addInitScript(init);
  if (blockNetwork) {
    await context.route('**/*', route => {
      if (new URL(route.request().url()).protocol === 'file:') return route.continue();
      return route.abort();
    });
  }
  const page = await context.newPage();
  const problems = [];
  page.on('console', message => {
    if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
  });
  page.on('pageerror', error => problems.push(`page error: ${error.message}`));
  await page.goto(url, { waitUntil: 'load', timeout: TIMEOUT });
  await page.waitForFunction(() => Boolean(window.__game), null, { timeout: TIMEOUT });
  return { context, page, problems };
}

async function closePage(session) {
  assert(session.problems.length === 0, session.problems.join('\n'));
  if (session === sharedPlayingSession || session === sharedTitleSession) return;
  await session.context.close();
}

async function state(page) {
  return page.evaluate(() => {
    const game = window.__game;
    const player = game.sim.player;
    return {
      ...game.stats(),
      player: {
        x: player.pos.x, y: player.pos.y, z: player.pos.z, mode: player.mode, pitch: player.pitch,
        vx: player.vel.x, vy: player.vel.y, vz: player.vel.z,
      },
      alivePuffballs: game.sim.targets.filter(target => target.def.kind === 'puffball' && target.alive).length,
      litGongs: game.sim.targets.filter(target => target.def.kind === 'gong' && target.lit).length,
      festival: player.festival,
    };
  });
}

async function step(page, count) {
  await page.evaluate(n => window.__game.step(n), count);
}

async function frames(page, count) {
  await page.evaluate(total => new Promise(done => {
    let seen = 0;
    const next = () => {
      seen += 1;
      if (seen >= total) done(undefined);
      else requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  }), count);
}

async function startByClick(page) {
  const box = await page.locator('.bb-play-title').boundingBox();
  assert(box, 'the mouse play button is missing');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => window.__game.stats().mode === 'playing');
}

async function reloadTitle(page) {
  await page.reload({ waitUntil: 'load', timeout: TIMEOUT });
  await page.waitForFunction(() => Boolean(window.__game), null, { timeout: TIMEOUT });
}

async function startBySpace(page) {
  await page.keyboard.press('Space');
  await page.waitForFunction(() => window.__game.stats().mode === 'playing');
}

async function startByTouch(page) {
  const box = await page.locator('.bb-play-title').boundingBox();
  assert(box, 'the touch play button is missing');
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => window.__game.stats().mode === 'playing');
}

async function setPad(page, index, down) {
  await page.evaluate(({ index, down }) => {
    window.__e2ePad.buttons[index] = { pressed: down, value: down ? 1 : 0 };
  }, { index, down });
}

const PAD_INIT = () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  window.__e2ePad = { connected: true, id: 'E2E pad', index: 0, mapping: 'standard', axes: [0, 0, 0, 0], buttons };
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [window.__e2ePad] });
};

async function startByPad(page) {
  await setPad(page, 0, true);
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done(undefined))));
  await setPad(page, 0, false);
  await page.waitForFunction(() => window.__game.stats().mode === 'playing');
}

/** Waits for him to stand on the ground, then lets the somersault settle. */
async function untilStanding(page) {
  const mode = await page.evaluate(() => {
    const game = window.__game;
    for (let i = 0; i < 600 && game.sim.player.mode !== 'ground'; i += 1) game.step(1);
    game.step(20);
    return game.sim.player.mode;
  });
  assert(mode === 'ground', `he did not come down to the ground, still in ${mode}`);
}

/** Play begins with him hanging from the home branch: Space lets go, and he lands on his feet. */
async function letGo(page) {
  await page.keyboard.down('Space');
  await step(page, 2);
  await page.keyboard.up('Space');
  await untilStanding(page);
}

async function playingPage(options = {}) {
  if (Object.keys(options).length === 0 && sharedPlayingSession) return sharedPlayingSession;
  const session = await makePage(options);
  await startByClick(session.page);
  await letGo(session.page);
  if (Object.keys(options).length === 0) sharedPlayingSession = session;
  return session;
}

async function releaseSharedPlaying() {
  if (!sharedPlayingSession) return;
  const session = sharedPlayingSession;
  sharedPlayingSession = null;
  await session.context.close();
  assert(session.problems.length === 0, session.problems.join('\n'));
}

function test(name, fn) {
  // E2E_ONLY names one case, or several separated by |.
  if (!ONLY || ONLY.split('|').includes(name)) tests.push({ name, fn });
}

async function runTest({ name, fn }) {
  try {
    await fn();
    record(name, 'PASS');
  } catch (error) {
    record(name, 'FAIL');
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`${name}: ${detail}`);
    failures.push(`${name}: ${detail}`);
  }
}

await test('start by click', async () => {
  const session = await makePage();
  sharedTitleSession = session;
  await startByClick(session.page);
  assert((await state(session.page)).mode === 'playing', 'click did not start play');
  await closePage(session);
});

await test('start by Space', async () => {
  const session = sharedTitleSession ?? await makePage();
  sharedTitleSession = session;
  await reloadTitle(session.page);
  await startBySpace(session.page);
  assert((await state(session.page)).mode === 'playing', 'Space did not start play');
  assert(session.problems.length === 0, session.problems.join('\n'));
  sharedTitleSession = null;
  await session.context.close();
});

await test('start by touch', async () => {
  const session = await makePage({ touch: true });
  await startByTouch(session.page);
  assert((await state(session.page)).mode === 'playing', 'touch did not start play');
  await closePage(session);
});

await test('start by gamepad', async () => {
  const session = await makePage({ init: PAD_INIT });
  await startByPad(session.page);
  assert((await state(session.page)).mode === 'playing', 'gamepad A did not start play');
  await closePage(session);
});

await test('gamepad Start on the title does not leave the game silent', async () => {
  const session = await makePage({
    init: () => {
      window.__e2eSounds = 0;
      const { start } = AudioBufferSourceNode.prototype;
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.__e2eSounds += 1;
        return start.apply(this, args);
      };
    },
  });
  const { page } = session;
  await page.evaluate(PAD_INIT);
  await setPad(page, 9, true);
  await frames(page, 5);
  await setPad(page, 9, false);
  await frames(page, 5);
  await startByClick(page);
  // The music alone is enough: silenced, nothing at all is played.
  await page.waitForFunction(() => window.__e2eSounds > 0, null, { timeout: 8000 })
    .catch(() => { throw new Error('no sound played after gamepad Start on the title'); });
  await closePage(session);
});

await test('turning the phone while paused keeps the picture behind the menu', async () => {
  const session = await makePage();
  const { page } = session;
  await startByClick(page);
  await page.evaluate(() => window.__game.pause());
  const colours = () => page.evaluate(() => new Promise(done => {
    // Read in the same task as the redraw, before the browser lets go of the picture.
    window.dispatchEvent(new Event('resize'));
    const small = document.createElement('canvas');
    small.width = 16;
    small.height = 16;
    const draw = small.getContext('2d');
    draw.drawImage(document.querySelector('canvas'), 0, 0, 16, 16);
    const { data } = draw.getImageData(0, 0, 16, 16);
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4) seen.add(`${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`);
    done(seen.size);
  }));
  await page.setViewportSize({ width: 500, height: 700 });
  assert(await colours() > 12, 'the picture behind the pause menu was blank');
  await closePage(session);
});

await test('after a crash the fallback shows and the music stays off', async () => {
  const session = await makePage({
    init: () => {
      window.__e2eSounds = 0;
      const { start } = AudioBufferSourceNode.prototype;
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.__e2eSounds += 1;
        return start.apply(this, args);
      };
    },
  });
  const { page } = session;
  await startByClick(page);
  await page.waitForFunction(() => window.__e2eSounds > 0, null, { timeout: 8000 });
  await page.evaluate(() => { window.__game.sim.step = () => { throw new Error('e2e crash'); }; });
  await page.waitForSelector('.fallback-reload');
  const before = await page.evaluate(() => window.__e2eSounds);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  // A key that would close the pause menu, if there were still a game behind it.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);
  assert(await page.evaluate(() => window.__e2eSounds) === before, 'sound started again behind the fallback');
  // The crash itself is reported in the console, so the usual clean-console check does not apply.
  assert(session.problems.every(problem => problem.includes('e2e crash')), session.problems.join('\n'));
  await session.context.close();
});

await test('play starts hanging from the branch until Space lets go', async () => {
  const session = await makePage();
  const { page } = session;
  await startByClick(page);
  const hanging = await page.evaluate(() => {
    const game = window.__game;
    game.step(240);
    return {
      mode: game.sim.player.mode,
      hint: document.querySelector('.bb-hint-hang.is-shown:not(.is-done)') !== null,
    };
  });
  assert(hanging.mode === 'hang', `play began in ${hanging.mode}, not hanging`);
  assert(hanging.hint, 'no picture showed how to let go of the branch');
  await page.evaluate(() => {
    window.__e2ePerch = [];
    window.__e2eStop = window.__game.listen(events => {
      for (const event of events) if (event.type === 'perch') window.__e2ePerch.push(event.action);
    });
  });
  await letGo(page);
  const seen = await page.evaluate(() => { window.__e2eStop(); return window.__e2ePerch; });
  assert(seen.some(action => action === 'drop' || action === 'leap'), `letting go raised no drop or leap, saw ${seen.join(', ')}`);
  const after = await page.evaluate(() => ({
    hint: document.querySelector('.bb-hint-hang.is-shown:not(.is-done)') !== null,
    y: window.__game.sim.player.pos.y,
  }));
  assert(!after.hint, 'the let go picture stayed after he let go');
  assert(Number.isFinite(after.y), 'he landed somewhere not finite');
  await closePage(session);
});

await test('first mouse whack hits a puffball', async () => {
  const session = await playingPage();
  const before = await state(session.page);
  await session.page.mouse.move(240, 140);
  await session.page.mouse.down();
  await step(session.page, 18);
  await session.page.mouse.up();
  const after = await state(session.page);
  assert(after.alivePuffballs < before.alivePuffballs, 'the first mouse whack did not break a puffball');
  await closePage(session);
});

await test('holding whack repeats', async () => {
  const session = await playingPage();
  const tree = await session.page.evaluate(() => {
    const target = window.__game.sim.targets.find(candidate => candidate.def.kind === 'tree');
    return target && { x: target.def.pos.x, z: target.def.pos.z };
  });
  assert(tree, 'world does not contain a tree to test repeat whacks');
  await session.page.evaluate(({ x, z }) => window.__game.teleport(x, null, z - 2, 0), tree);
  await session.page.keyboard.down('KeyJ');
  await step(session.page, 75);
  await session.page.keyboard.up('KeyJ');
  const broken = await session.page.evaluate(({ x, z }) => {
    const target = window.__game.sim.targets.find(candidate => candidate.def.kind === 'tree' && candidate.def.pos.x === x && candidate.def.pos.z === z);
    return target?.alive === false;
  }, tree);
  assert(broken, 'held whack did not repeat to break a two-hit tree');
  await closePage(session);
});

await test('W and D move relative to the camera', async () => {
  const session = await playingPage();
  await session.page.evaluate(() => window.__game.teleport(0, null, 0, 0));
  await step(session.page, 3);
  const initial = await state(session.page);
  await session.page.keyboard.down('KeyW');
  await step(session.page, 90);
  await session.page.keyboard.up('KeyW');
  const forward = await state(session.page);
  await session.page.keyboard.down('KeyD');
  await step(session.page, 90);
  await session.page.keyboard.up('KeyD');
  const right = await state(session.page);
  // At yaw zero the chase camera is behind the player, so world -X projects to screen right.
  const projectX = point => -point.x;
  assert(forward.player.z > initial.player.z + 2, 'W did not move the child away from the camera');
  assert(projectX(right.player) > projectX(forward.player) + 2, 'D did not move the child to projected screen right');
  await closePage(session);
});

await test('double jump opens the cape', async () => {
  const session = await playingPage();
  await session.page.keyboard.down('Space');
  await step(session.page, 2);
  await session.page.keyboard.up('Space');
  await step(session.page, 10);
  await session.page.keyboard.down('Space');
  await step(session.page, 2);
  await session.page.keyboard.up('Space');
  await step(session.page, 3);
  assert((await state(session.page)).player.mode === 'glide', 'second Space did not open the cape');
  await closePage(session);
});

await test('Escape pauses and resume clears held input', async () => {
  const session = await playingPage();
  await session.page.evaluate(() => window.__game.resume());
  await session.page.keyboard.down('KeyW');
  await session.page.waitForFunction(() => Math.hypot(window.__game.sim.player.pos.x, window.__game.sim.player.pos.z) > 0.5);
  await session.page.keyboard.press('Escape');
  await session.page.waitForFunction(() => window.__game.stats().paused === true);
  const paused = await state(session.page);
  await frames(session.page, 3);
  const stillPaused = await state(session.page);
  assert(Math.abs(stillPaused.player.x - paused.player.x) < 0.001 && Math.abs(stillPaused.player.z - paused.player.z) < 0.001, 'simulation advanced while paused');
  await session.page.locator('.bb-play-pause').click();
  await session.page.waitForFunction(() => window.__game.stats().paused === false);
  await session.page.waitForFunction(() => Math.hypot(window.__game.sim.player.vel.x, window.__game.sim.player.vel.z) < 0.2);
  await session.page.keyboard.up('KeyW');
  await closePage(session);
});

await test('blur pauses and releases a held input', async () => {
  const session = await playingPage();
  await session.page.keyboard.down('KeyW');
  await session.page.waitForFunction(() => Math.hypot(window.__game.sim.player.pos.x, window.__game.sim.player.pos.z) > 0.5);
  await session.page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await session.page.waitForFunction(() => window.__game.stats().paused === true);
  const paused = await state(session.page);
  await frames(session.page, 3);
  const stillPaused = await state(session.page);
  assert(Math.abs(stillPaused.player.x - paused.player.x) < 0.001 && Math.abs(stillPaused.player.z - paused.player.z) < 0.001, 'simulation advanced after blur pause');
  await session.page.locator('.bb-play-pause').click();
  await session.page.waitForFunction(() => Math.hypot(window.__game.sim.player.vel.x, window.__game.sim.player.vel.z) < 0.2);
  await session.page.keyboard.up('KeyW');
  await closePage(session);
});

await test('gamepad Start pauses without resuming on release', async () => {
  const session = await playingPage();
  await session.page.evaluate(PAD_INIT);
  await setPad(session.page, 9, true);
  await step(session.page, 2);
  await session.page.waitForFunction(() => window.__game.stats().paused === true);
  await setPad(session.page, 9, false);
  await frames(session.page, 5);
  assert((await state(session.page)).paused === true, 'releasing Start resumed the game');
  await closePage(session);
  await releaseSharedPlaying();
});

for (const [name, init] of [
  ['corrupt localStorage uses defaults', () => localStorage.setItem('sloth-basher-settings', '{bad')],
  ['throwing localStorage uses defaults', () => Object.defineProperty(window, 'localStorage', { configurable: true, get: () => { throw new Error('blocked'); } })],
]) {
  await test(name, async () => {
    const session = await makePage({ init });
    await startByClick(session.page);
    assert((await state(session.page)).mode === 'playing', 'game did not start with unavailable settings storage');
    await closePage(session);
  });
}

await test('reduced motion starts in Calm', async () => {
  const session = await makePage({ reducedMotion: 'reduce' });
  const gear = await session.page.locator('.bb-gear').boundingBox();
  assert(gear, 'the settings button is missing');
  await session.page.mouse.click(gear.x + gear.width / 2, gear.y + gear.height / 2);
  await session.page.waitForFunction(() => document.querySelector('.bb-card-calm')?.getAttribute('aria-pressed') === 'true');
  await closePage(session);
});

await test('WebGL context loss and restore returns to play', async () => {
  const session = await playingPage();
  const supported = await session.page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
    const extension = gl?.getExtension('WEBGL_lose_context');
    if (!extension) return false;
    extension.loseContext();
    window.__e2eContext = extension;
    return true;
  });
  assert(supported, 'WEBGL_lose_context is unavailable in Chromium');
  await session.page.waitForFunction(() => window.__game.stats().paused === true);
  await session.page.evaluate(() => window.__e2eContext.restoreContext());
  await session.page.waitForFunction(() => window.__game.stats().contextLost === false);
  assert((await state(session.page)).paused === true, 'play went on by itself after the picture came back');
  await session.page.locator('.bb-play-pause').click();
  await session.page.waitForFunction(() => window.__game.stats().paused === false);
  await session.page.evaluate(() => window.__game.teleport(0, null, 0, 0));
  await step(session.page, 3);
  await session.page.keyboard.down('KeyW');
  await step(session.page, 30);
  await session.page.keyboard.up('KeyW');
  assert((await state(session.page)).player.z > 1, 'game did not accept input after context restoration');
  await closePage(session);
});

await test('walking off the coast rescues the child', async () => {
  const session = await playingPage();
  await session.page.evaluate(() => window.__game.teleport(0, null, 154, 0));
  await session.page.keyboard.down('KeyW');
  await step(session.page, 180);
  await session.page.keyboard.up('KeyW');
  await step(session.page, 300);
  const after = await state(session.page);
  assert(Math.hypot(after.player.x, after.player.z) < 7 && after.player.mode !== 'rescue', 'walking off the coast did not return to the meadow');
  await closePage(session);
});

await test('five teleported gong hits start the festival', async () => {
  const session = await playingPage();
  const gongs = await session.page.evaluate(() => window.__game.sim.targets
    .filter(target => target.def.kind === 'gong')
    .map(target => ({ x: target.def.pos.x, y: target.def.pos.y, z: target.def.pos.z })));
  assert(gongs.length === 5, 'world does not contain five gongs');
  for (const gong of gongs) {
    await session.page.evaluate(({ x, y, z }) => window.__game.teleport(x, y, z - 1.4, 0), gong);
    await session.page.keyboard.press('KeyJ');
    await step(session.page, 18);
  }
  const after = await state(session.page);
  assert(after.litGongs === 5 && after.festival > 24, 'five gongs did not start the festival');
  await closePage(session);
});

await test('a bopped capybara joins in and keeps up', async () => {
  const session = await playingPage();
  await session.page.evaluate(() => {
    const game = window.__game;
    const friend = game.sim.friends.find(candidate => candidate.kind === 'capybara');
    game.teleport(friend.pos.x, null, friend.pos.z - 1.8, 0);
    game.input({ whack: true });
    game.step(20);
    game.input({ moveY: 1 });
    game.step(180);
    game.input(null);
  });
  const result = await session.page.evaluate(() => {
    const { player, friends } = window.__game.sim;
    const friend = friends.find(candidate => candidate.kind === 'capybara');
    return { mode: friend.mode, gap: Math.hypot(friend.pos.x - player.pos.x, friend.pos.z - player.pos.z) };
  });
  assert(result.mode === 'follow', `the capybara is in mode ${result.mode}, not following`);
  assert(result.gap < 12, `the capybara fell ${result.gap} m behind`);
  await closePage(session);
});

await test('scenery trees answer the stick', async () => {
  const session = await playingPage();
  const misses = await session.page.evaluate(() => {
    const game = window.__game;
    const world = game.sim.world;
    const dry = [];
    let tried = 0;
    // An even spread of the trees that never score, each from the side nearest the middle of the map.
    for (let i = 0; i < world.trees.length; i += 9) {
      const tree = world.trees[i];
      const inward = Math.hypot(tree.x, tree.z) || 1;
      const reach = tree.trunkRadius + 1.3;
      const x = tree.x - tree.x / inward * reach;
      const z = tree.z - tree.z / inward * reach;
      game.teleport(x, null, z, Math.atan2(tree.x - x, tree.z - z));
      game.input({});
      game.step(2);
      let heard = false;
      const off = game.listen(events => { if (events.some(event => event.type === 'clonk' || event.type === 'hit')) heard = true; });
      game.input({ whack: true });
      game.step(24);
      game.input(null);
      off();
      tried += 1;
      if (!heard) dry.push(i);
    }
    return { tried, dry };
  });
  assert(misses.tried > 10, 'too few scenery trees were tried');
  assert(misses.dry.length === 0, `the stick passed through trees ${misses.dry.join(', ')} of ${misses.tried}`);
  await closePage(session);
});

await test('running into a tree sets him seeing ducks, then lets him go', async () => {
  const session = await playingPage();
  const { page } = session;
  const seen = await page.evaluate(() => {
    const g = window.__game;
    const events = [];
    const stop = g.listen(list => events.push(...list.map(event => event.type)));
    const tree = g.sim.world.trees.filter(t => t.trunkHeight > 3).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
    const yaw = Math.atan2(tree.x, tree.z);
    g.teleport(tree.x - Math.sin(yaw) * 6, null, tree.z - Math.cos(yaw) * 6, yaw);
    g.input({}); g.step(20);
    g.input({ moveY: 1 });
    for (let i = 0; i < 90 && !events.includes('bonk'); i += 1) g.step(1);
    g.input({}); g.step(30);
    const during = { dizzy: g.sim.player.dizzy, hint: document.querySelector('.bb-hint.is-shown:not(.is-done)') !== null };
    g.step(180);
    const after = g.sim.player.dizzy;
    g.input({ whack: true }); g.step(3); g.input({});
    stop();
    return { bonks: events.filter(type => type === 'bonk').length, during, after, swung: events.includes('whoosh') };
  });
  assert(seen.bonks === 1, `expected one bonk, saw ${seen.bonks}`);
  assert(seen.during.dizzy > 1, 'he was not dizzy');
  assert(!seen.during.hint, 'a hint covered the ducks');
  assert(seen.after === 0, 'he never recovered');
  assert(seen.swung, 'he could not swing afterwards');
  await closePage(session);
});

await test('ride a dragon, breathe fire and hop off', async () => {
  const session = await playingPage();
  const seen = await session.page.evaluate(() => {
    const game = window.__game;
    const dragon = game.sim.friends.find(candidate => candidate.kind === 'dragon');
    game.teleport(dragon.pos.x, null, dragon.pos.z - 2.4, 0);
    game.input({});
    game.step(10);
    game.input({ jump: true });
    game.step(4);
    // Round over the meadow, clear of the updraft beyond it.
    game.input({ moveX: 1 });
    game.step(90);
    game.input({});
    const riding = game.sim.player.riding === dragon.id && dragon.mode === 'ridden';
    game.input({ whack: true });
    game.step(6);
    game.input({});
    const fired = dragon.sinceFire < 1;
    game.step(20);
    game.input({ jump: true });
    game.step(4);
    game.input({});
    game.step(20);
    const off = game.sim.player.riding === -1;
    for (let i = 0; i < 40 && dragon.mode !== 'wait'; i += 1) game.step(30);
    const waited = dragon.mode === 'wait';
    game.step(6);
    const shown = document.querySelector('.bb-hint-ride.is-shown:not(.is-done)') !== null;
    game.input({ jump: true });
    game.step(4);
    game.input({});
    game.step(40);
    const again = game.sim.player.riding === dragon.id;
    game.input(null);
    return { riding, fired, off, waited, shown, again };
  });
  assert(seen.riding, 'jumping beside the dragon did not mount it');
  assert(seen.fired, 'the whack button did not breathe fire');
  assert(seen.off, 'jumping did not hop off');
  assert(seen.waited, 'the dragon did not land and wait');
  assert(seen.shown, 'no picture showed how to climb back on');
  assert(seen.again, 'jumping beside the waiting dragon did not climb back on');
  await closePage(session);
});

await test('jump at a tree to climb it, then leap off onto his feet', async () => {
  const session = await playingPage();
  const { page } = session;
  const tree = await page.evaluate(() => {
    const game = window.__game;
    const t = game.sim.world.trees.filter(candidate => candidate.trunkHeight > 4.5)
      .sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
    game.teleport(t.x - 3, null, t.z, Math.PI / 2);
    game.step(20);
    window.__e2ePerch = [];
    window.__e2eStop = game.listen(events => {
      for (const event of events) if (event.type === 'perch') window.__e2ePerch.push(event.action);
    });
    return { y: t.trunkHeight };
  });
  assert(tree, 'no tree tall enough to climb');
  await page.keyboard.down('KeyW');
  await step(page, 8);
  await page.keyboard.down('Space');
  await step(page, 2);
  await page.keyboard.up('Space');
  const grabbed = await page.evaluate(() => {
    const game = window.__game;
    for (let i = 0; i < 90 && game.sim.player.mode !== 'climb'; i += 1) game.step(1);
    return { mode: game.sim.player.mode, y: game.sim.player.pos.y };
  });
  assert(grabbed.mode === 'climb', `jumping at the tree left him in ${grabbed.mode}, not climbing`);
  await step(page, 60);
  await page.keyboard.up('KeyW');
  const climbed = await state(page);
  assert(climbed.player.mode === 'climb', `he fell off the trunk into ${climbed.player.mode}`);
  assert(climbed.player.y > grabbed.y + 0.5, `holding W did not climb: ${grabbed.y.toFixed(2)} to ${climbed.player.y.toFixed(2)}`);
  await page.keyboard.down('Space');
  await step(page, 2);
  await page.keyboard.up('Space');
  await untilStanding(page);
  const actions = await page.evaluate(() => { window.__e2eStop(); return window.__e2ePerch; });
  assert(actions[0] === 'grab', `the first perch event was ${actions[0]}, not grab`);
  assert(actions.includes('leap') || actions.includes('drop'), `leaving the trunk raised ${actions.join(', ')}`);
  await closePage(session);
});

await test('double tap D rolls in flight', async () => {
  const session = await playingPage();
  const { page } = session;
  await page.evaluate(() => {
    const game = window.__game;
    game.teleport(10, 40, -60, 0);
    window.__e2eTricks = [];
    window.__e2eStop = game.listen(events => {
      for (const event of events) if (event.type === 'trick') window.__e2eTricks.push(event.trick);
    });
  });
  for (const wait of [8, 30]) {
    await page.keyboard.down('Space');
    await step(page, 2);
    await page.keyboard.up('Space');
    await step(page, wait);
  }
  assert((await state(page)).player.mode === 'glide', 'two Space presses did not open the cape');
  for (let tap = 0; tap < 2; tap += 1) {
    await page.keyboard.down('KeyD');
    await step(page, 3);
    await page.keyboard.up('KeyD');
    await step(page, 3);
  }
  const rolled = await page.evaluate(() => {
    const game = window.__game;
    let most = 0;
    for (let i = 0; i < 90; i += 1) { game.step(1); most = Math.max(most, Math.abs(game.sim.player.flipRoll)); }
    window.__e2eStop();
    return { tricks: window.__e2eTricks, most, mode: game.sim.player.mode, view: game.view() };
  });
  assert(rolled.tricks.includes('roll'), `double tapping D did ${rolled.tricks.join(', ') || 'nothing'}`);
  assert(rolled.most > Math.PI, `he only rolled ${rolled.most.toFixed(2)} radians`);
  assert([rolled.view.up.x, rolled.view.up.y, rolled.view.up.z, rolled.view.fov].every(Number.isFinite), 'the camera went non-finite in the roll');
  await closePage(session);
});

await test('every flying trick answers an unhurried double tap', async () => {
  const session = await playingPage();
  const { page } = session;
  for (const [key, trick, held] of [['KeyD', 'roll'], ['KeyA', 'roll', 'KeyW'], ['KeyS', 'loop'], ['ArrowDown', 'loop', 'KeyW'], ['KeyW', 'plunge'], ['ArrowUp', 'plunge']]) {
    await page.evaluate(() => {
      const game = window.__game;
      game.teleport(10, 60, -60, 0);
      window.__e2eTricks = [];
      window.__e2eStop = game.listen(events => {
        for (const event of events) if (event.type === 'trick') window.__e2eTricks.push(event.trick);
      });
    });
    // How many presses it takes depends on what he was doing before.
    for (let press = 0; press < 3 && (await state(page)).player.mode !== 'glide'; press += 1) {
      await page.keyboard.down('Space');
      await step(page, 2);
      await page.keyboard.up('Space');
      await step(page, 10);
    }
    assert((await state(page)).player.mode === 'glide', 'Space did not open the cape');
    if (held) { await page.keyboard.down(held); await step(page, 25); }
    for (let tap = 0; tap < 2; tap += 1) {
      await page.keyboard.down(key);
      await step(page, 11);
      await page.keyboard.up(key);
      await step(page, 13);
    }
    if (held) await page.keyboard.up(held);
    await step(page, 100);
    const tricks = await page.evaluate(() => { window.__e2eStop(); return window.__e2eTricks; });
    assert(tricks.join() === trick, `${key} twice${held ? ` with ${held} held` : ''} did ${tricks.join(', ') || 'nothing'}, not a ${trick}`);
  }
  await closePage(session);
});

await test('ride the coaster from the gate to the finish', async () => {
  const session = await playingPage();
  const { page } = session;
  await page.evaluate(() => {
    const game = window.__game;
    game.teleport(-4.4, 33, 29, 0);
    window.__e2eRide = [];
    window.__e2eStop = game.listen(events => {
      for (const event of events) if (event.type === 'coaster') window.__e2eRide.push(event.action);
    });
  });
  await page.keyboard.down('Space');
  await step(page, 2);
  await page.keyboard.up('Space');
  const ride = await page.evaluate(() => {
    const game = window.__game;
    const player = game.sim.player;
    for (let i = 0; i < 120 && player.coasting < 0; i += 1) game.step(1);
    const boarded = player.coasting >= 0;
    let steps = 0;
    let backwards = 0;
    let last = player.coasting;
    let widest = 0;
    let finite = true;
    // Checked after every step, but drawn only once a second: each picture is slow in software.
    const watch = game.listen(() => {
      steps += 1;
      if (player.coasting >= 0 && player.coasting < last - 1e-6) backwards += 1;
      if (player.coasting >= 0) last = player.coasting;
      const view = game.view();
      widest = Math.max(widest, view.fov);
      finite &&= [player.pos.x, player.pos.y, player.pos.z, view.pos.x, view.pos.y, view.pos.z, view.up.y].every(Number.isFinite);
    });
    while (boarded && steps < 3600 && !window.__e2eRide.includes('finish')) game.step(60);
    watch();
    window.__e2eStop();
    return { boarded, seconds: steps / 60, backwards, widest, finite, actions: window.__e2eRide, length: game.sim.world.coaster.length, last };
  });
  assert(ride.boarded, 'jumping into the gate did not board the ribbon');
  assert(ride.actions[0] === 'board', `the ride began with ${ride.actions[0]}`);
  for (const action of ['crest', 'drop', 'finish']) assert(ride.actions.includes(action), `the ride never raised ${action}: ${ride.actions.join(', ')}`);
  assert(ride.backwards === 0, `he slid backwards along the track ${ride.backwards} times`);
  assert(ride.seconds > 25 && ride.seconds < 45, `the ride took ${ride.seconds.toFixed(1)} s`);
  assert(ride.widest <= 100.01, `the view opened to ${ride.widest.toFixed(1)} degrees`);
  assert(ride.finite, 'the ride went non-finite');
  await closePage(session);
});

await test('two thumbs steer, whack and fly together', async () => {
  await releaseSharedPlaying();
  const session = await makePage({ touch: true });
  const { page } = session;
  await startByTouch(page);
  await page.waitForFunction(() => document.querySelector('.bb-touch')?.classList.contains('is-shown'));
  const centre = async selector => {
    const box = await page.locator(selector).boundingBox();
    assert(box, `${selector} is missing`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const whack = await centre('.bb-touch-whack');
  const jump = await centre('.bb-touch-jump');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const origin = { x: 90, y: 180, id: 1 };
  const pushed = { x: 90, y: 120, id: 1 };
  // He starts hanging from the branch: a tap on jump lets go.
  await touch('touchStart', [{ ...jump, id: 4 }]);
  await step(page, 2);
  await touch('touchEnd', [{ ...jump, id: 4 }]);
  await untilStanding(page);
  const before = await state(page);
  await touch('touchStart', [origin]);
  await touch('touchMove', [pushed]);
  await touch('touchStart', [pushed, { ...whack, id: 2 }]);
  await step(page, 60);
  const both = await state(page);
  assert(both.player.z > before.player.z + 2, 'the left thumb did not move him forward while the right thumb whacked');
  assert(both.alivePuffballs < before.alivePuffballs, 'the right thumb did not whack while the left thumb steered');
  // A touchEnd names the finger being lifted; the others stay down.
  await touch('touchEnd', [{ ...whack, id: 2 }]);
  for (let tap = 0; tap < 2; tap += 1) {
    await touch('touchStart', [pushed, { ...jump, id: 3 }]);
    await step(page, 2);
    await touch('touchEnd', [{ ...jump, id: 3 }]);
    await step(page, 8);
  }
  assert((await state(page)).player.mode === 'glide', 'two thumb taps on jump did not open the cape');
  await touch('touchEnd', [pushed]);
  // Back on the ground with nothing held, he must come to rest.
  await page.evaluate(() => window.__game.teleport(0, null, 0, 0));
  await step(page, 60);
  const rest = await state(page);
  assert(Math.hypot(rest.player.vx, rest.player.vz) < 0.2, 'a control stayed held after both thumbs lifted');
  await closePage(session);
});

await test('no pinch can enlarge the page', async () => {
  await releaseSharedPlaying();
  const session = await makePage({ touch: true });
  const { page } = session;
  // iPhones ignore the limits in the viewport tag, so the game must hold without them.
  await page.evaluate(() => { document.querySelector('meta[name="viewport"]').content = 'width=device-width, initial-scale=1'; });
  const client = await session.context.newCDPSession(page);
  // One finger stays put while the other slides away from it.
  const pinch = async (x, y, shrink = false) => {
    const { width, height } = VIEWPORT;
    const far = { x: x > width / 2 ? 20 : width - 20, y: y > height / 2 ? 20 : height - 20 };
    const touch = (type, t) => client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: t === null ? [] : [{ x, y, id: 0 }, { x: x + (far.x - x) * t, y: y + (far.y - y) * t, id: 1 }],
    });
    await touch('touchStart', shrink ? 1 : 0.2);
    for (let t = 0.25; t <= 1; t += 0.05) await touch('touchMove', shrink ? 1.2 - t : t);
    await touch('touchEnd', null);
    await page.waitForTimeout(100);
    return page.evaluate(() => window.visualViewport.scale);
  };
  assert(await pinch(150, 200) < 1.02, 'a pinch enlarged the title screen');
  await page.evaluate(() => window.__game.start());
  await page.waitForTimeout(400);
  const spots = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => b.getBoundingClientRect())
    .filter(r => r.width > 0).map(r => [r.x + r.width / 2, r.y + r.height / 2]));
  assert(spots.length > 1, 'no buttons to pinch on');
  for (const [x, y] of [[240, 135], ...spots]) assert(await pinch(x, y) < 1.02, `a pinch at ${Math.round(x)}, ${Math.round(y)} enlarged the page`);
  const safari = await page.evaluate(() => !document.dispatchEvent(new Event('gesturestart', { cancelable: true, bubbles: true })));
  assert(safari, 'Safari pinch events are not refused');
  // Should the page be enlarged by some other way, a pinch shrinks it again.
  await client.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
  await page.waitForFunction(() => window.visualViewport.scale < 1.02 || document.documentElement.classList.contains('zoomed'), null, { timeout: 5000 });
  await page.waitForTimeout(400);
  assert(await pinch(60, 60, true) < 1.02, 'an enlarged page could not be shrunk again');
  await closePage(session);
});

await test('touch viewport rotates during play', async () => {
  await releaseSharedPlaying();
  const session = await makePage({ touch: true });
  await startByTouch(session.page);
  await session.page.setViewportSize({ width: 270, height: 480 });
  await session.page.waitForFunction(() => innerWidth === 270 && innerHeight === 480);
  await session.page.setViewportSize(VIEWPORT);
  await session.page.waitForFunction(() => innerWidth === 480 && innerHeight === 270);
  const after = await state(session.page);
  assert(after.mode === 'playing' && Number.isFinite(after.player.x), 'rotation left the touch game unusable');
  await closePage(session);
});

await test('60 second random-input soak stays finite and bounded in memory', async () => {
  const session = await playingPage();
  const before = await session.page.evaluate(() => {
    globalThis.gc?.();
    return performance.memory?.usedJSHeapSize ?? 0;
  });
  let seed = 0x12345678;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const keys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyJ'];
  for (let chunk = 0; chunk < 12; chunk += 1) {
    const held = keys.filter(() => random() < 0.2);
    for (const key of held) await session.page.keyboard.down(key);
    await step(session.page, 300);
    for (const key of held) await session.page.keyboard.up(key);
  }
  const after = await session.page.evaluate(() => {
    globalThis.gc?.();
    const player = window.__game.sim.player;
    return { heap: performance.memory?.usedJSHeapSize ?? 0, values: [player.pos.x, player.pos.y, player.pos.z, player.vel.x, player.vel.y, player.vel.z] };
  });
  assert(after.values.every(Number.isFinite), 'soak produced a non-finite player value');
  if (before && after.heap) assert(after.heap - before < 15 * 1024 * 1024, `heap grew ${(after.heap - before) / 1024 / 1024} MB`);
  await closePage(session);
});

await test('standalone file loads with all network requests blocked', async () => {
  await releaseSharedPlaying();
  const session = await makePage({
    url: `${pathToFileURL(STANDALONE).href}?debug`,
    blockNetwork: true,
  });
  await startByClick(session.page);
  assert((await state(session.page)).mode === 'playing', 'standalone file is not playable');
  await closePage(session);
});

if (tests.length === 0) {
  console.error(`E2E_ONLY matches no test: ${ONLY}`);
  process.exit(2);
}
if (ONLY) {
  const known = new Set(tests.map(({ name }) => name));
  const missing = ONLY.split('|').filter(name => !known.has(name));
  if (missing.length > 0) {
    console.error(`E2E_ONLY names no such test: ${missing.join(', ')}`);
    process.exit(2);
  }
}
const queue = [...tests];
async function worker() {
  for (;;) {
    const next = queue.shift();
    if (!next) return;
    await runTest(next);
  }
}
await worker();
for (const session of new Set([sharedPlayingSession, sharedTitleSession])) {
  if (!session) continue;
  await session.context.close();
  assert(session.problems.length === 0, session.problems.join('\n'));
}

await browser.close();
await new Promise(done => server.close(done));
console.table(results);
if (failures.length > 0) {
  console.error(`\n${failures.join('\n')}`);
  process.exit(1);
}
