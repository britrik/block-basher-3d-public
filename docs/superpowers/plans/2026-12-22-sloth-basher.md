# Block Basher 3D Implementation Plan

> **For agentic workers:** executed with superpowers:subagent-driven-development; one task per worker.

**Goal:** A playable browser game where a sloth runs, leaps, dives and whacks its way round a lush floating island.
**Architecture:** Pure TypeScript simulation (`src/sim`) steps at 60 Hz and emits events. Rendering, audio and haptics read its state and events and never change it.
**Tech Stack:** three (WebGLRenderer), TypeScript strict, Vite, Vitest, plain DOM/CSS UI. No other runtime dependencies.
**Spec:** docs/superpowers/specs/2026-12-22-sloth-basher-design.md

## Global Constraints
- `src/sim/types.ts` is the contract. Import from it; do not change it. If it seems wrong, stop and say so.
- Nothing in `src/sim`, `src/core` or `src/camera` imports three or touches the DOM (settings storage is injected).
- Right of forward(yaw) is (-cos yaw, 0, sin yaw). Turning right decreases yaw. Models face +Z.
- Never use Math.random in `src/sim`; use the seeded rng. Same seed, same world.
- No per-frame allocation in step/update paths: reuse vectors.
- All art, textures and sounds are generated in code. No downloads, no network requests, no external fonts.
- British English in text and comments. No em dashes, no emoji. Comments only where the reason is not obvious.
- No full-screen flashes. No text a child must read to play.
- `npm run check && npm test && npm run build` must pass with no warnings.
- Do not push, open pull requests, or touch anything outside this repository. Do not commit; the orchestrator commits.

## Review Focus
1. Pointer cancelled or window blurred mid-hold: nothing stays held.
2. A 5-second frame gap (tab in background): no teleport, at most 5 catch-up steps.
3. Diving at 45 m/s straight at an island rim, ridge or its underside: never ends inside or beneath solid ground.
4. localStorage throwing or holding junk: game starts with defaults.
5. All gongs lit, then the festival ends: gongs relight, chain and state stay sane.

---

### Task 1: Scaffold, maths, settings, fixed-step clock
**Files:** package.json, tsconfig.json, vite.config.ts, index.html, .gitignore, .github/workflows/ci.yml, src/main.ts (placeholder), src/core/{math,settings,clock}.ts, tests/{math,settings,clock}.test.ts
**Produces:**
- math: `clamp(v,lo,hi)`, `lerp(a,b,t)`, `damp(current,target,ratePerSec,dt)` (exponential, frame-rate independent), `wrapAngle(a)` to (-PI, PI], `dampAngle(a,b,rate,dt)`, `smoothstep(e0,e1,x)`, `makeRng(seed): () => number`, `valueNoise2(x,z,seed): number` in [-1,1], smooth.
- settings: `Settings {thrill,shake,sound,music:number; hitStop,buzz,tilt:boolean; preset:'calm'|'fun'|'bonkers'|'custom'}`; `PRESETS`; `loadSettings(store: Pick<Storage,'getItem'|'setItem'>|null, prefersReducedMotion:boolean): Settings`; `class SettingsStore { get(); set(patch); applyPreset(name); subscribe(fn): unsubscribe }`. Presets change thrill, shake, hitStop only. Moving thrill or shake sets preset 'custom'. Values clamp to 0..1; junk fields fall back individually. Key `sloth-basher-settings`. Nothing is saved until the player changes something.
- clock: `class FixedClock(step=1/60, maxSteps=5) { freeze(seconds); advance(realDt): {steps:number, alpha:number}; reset() }`. While frozen, real time is consumed by the freeze, steps = 0 and nothing accumulates; a new freeze takes the max of remaining and new. Excess beyond maxSteps is discarded.
**Tests must include:** damp gives the same result in 1x0.1 s and 10x0.01 s (1e-9); same seed same rng; throwing storage and `"{bad"` return defaults; `thrill: 9` clamps, `thrill:"x"` defaults; reduced motion gives calm; a saved choice beats reduced motion; `advance(5)` returns 5 steps and next `advance(0)` returns 0; freeze(0.09) then six advances of 1/60 yields 0 steps for the first five.
CI: Node 22, npm ci, check, test, build; `permissions: contents: read`. Vite `base: './'`, target es2022. Scripts: dev, build, preview, check (tsc --noEmit), test (vitest run).

### Task 2: World and movement
**Files:** src/sim/{world,player,sim}.ts, tests/{world,player}.test.ts
**Produces:** `createWorld(seed=7): World`; `createPlayer(world): PlayerState`; `class PlayerController { constructor(world, state, emit:(e:SimEvent)=>void); step(input,cameraYaw,dt); addAirBoost(); lunge(toward:Vec3) }`; `createSim(world): Sim` (combat added in Task 4; leave one clearly named call site).
**Layout (metres, x,z; the design's numbers are fixed):** radius 160, cloudY -18. Meadow at (0,0), flat within 18 m, height 4. Rolling noise amplitude 3 elsewhere, wavelength about 45. Ridge: a long smooth hog-back centred (0,118), half-width 26, half-length 70 along x, peak 48, with a walkable ramp (slope < 32 degrees) up its -X end and a steep face towards the meadow. Gully: a smooth channel 8 m deep around (-85,25), radius 30. Grove: gentle bowl around (-25,-85), radius 34. Jungle: knolls around (75,15), radius 45. Coast: from 146 m to 160 m the ground curves down below cloudY.
Islands {x,y,z,radius,depth}: (34,40,62,14,12), (-48,54,58,12,11), (6,78,8,16,14), (82,46,-34,13,12).
Updrafts radius 4, each topping out 9 m above its island, sited on ground about 6 m outside the island's rim on the side facing the meadow, plus one at (0,30) topping at 34.
Bounce pads: 7 in the grove, cap radius 2.2 to 3.4, cap heights 2 to 5 above ground, launch 24 to 30, one beside the meadow at (-14,-10).
Targets: 8 puffballs ringed 5 m round spawn; clusters of 4 to 6 puffballs through the meadow and coast (60); trees 46 (jungle heavy); crystals 30 (gully, islands); boulders 22 (ridge, gully, coast); gongs at (0,44), (98,34), (-104,40), island 3 centre, ridge top; floaters in arcs: 9 from ridge top to island 1, 9 to island 2, 8 spiralling from island 1 to island 3, 8 from the (0,30) updraft towards island 1, about 9 m apart. Deterministic, at least 1.5 m apart, none inside a bounce pad, all resting on ground (floaters excepted).
**Movement numbers:** exactly the spec's. Gravity 28 rising, 40 falling; jump 15 m/s, release cuts upward speed to 45%. Air control 60% of ground acceleration. Terminal fall 45.
Glide: pitch target = forward input f: f>0 gives -55 degrees x f; f<0 gives +35 degrees x |f|; none gives +22 degrees x clamp((speed-17)/12,0,1), else -6 degrees. Pitch damps at 4/s. speed' = -24 sin(pitch) - 0.0105 speed^2, clamped 10..45. Below 11 m/s climbing, pitch target becomes -12 degrees. Turn rate lerps 1.7 to 0.95 rad/s over 12..45 m/s; bank target 50 degrees x moveX. Opening the cape keeps horizontal speed, minimum 13.
addAirBoost: glide: speed +5 (max 45) and pitch at least +14 degrees; air: vertical velocity at least 9. Updraft: climb accelerates to 15 m/s; opens the cape if airborne in 'air' and jump is held or falling; steering still works.
Landing: impact = downward speed. impact >= 22 emits slam, radius lerp(4,10) over 22..42. Tangential speed kept up to 24, easing to the run cap over 1.5 s. Bounce pads: feet crossing the cap while descending; launch, emit bounce, refresh glide.
Rescue: feet below cloudY enters 'rescue': no control, a ballistic arc of 3.6 s with gravity 28 landing 3 m from spawn, yaw facing travel, emit rescue. It ends as a normal soft landing (never a slam).
Collision: sweep in substeps of at most 0.25 m. Capsule radius 0.45, height 1.4. Terrain by height function; slopes over 50 degrees slide. Island volume: top surface y = island.y + 0.6 x (1-(r/R)^2); underside a rounded cone of `depth`; entering from the side or below pushes out along the nearest surface and removes inward velocity; landing on top needs feet crossing it while descending.
**Tests must include:** determinism; layout counts and spacing; ramp walkable (steer up it and reach the ridge top in under 25 s); jump apex 3.6..4.4 m; coyote and buffer; input at camera yaw 0 with moveX=1 moves -X; dive from the ridge reaches 38+ m/s, then releasing regains at least 45% of the height lost; hands-off glide never below 10 m/s nor diverging over 60 s; 400 seeded random dives at 45 m/s at islands and ridge from all sides, at dt 1/60, never finish inside solid; walking off the edge rescues to within 6 m of spawn; each updraft lifts a glider to its island's height; 5 minutes of seeded random input yields no NaN and |x|,|z| < 400.

### Task 3: Input
**Files:** src/input/{input,keyboard,touch,gamepad,tilt,tiltMath}.ts, tests/{input,tiltMath}.test.ts
**Produces:** `class Input { constructor(root: HTMLElement, opts:{ isTouch: boolean }); sample(dt:number): InputFrame; readonly lastDevice: 'keyboard'|'touch'|'gamepad'; clear(); onPause(fn); onFirstGesture(fn) ; setTilt(on): Promise<boolean>; recalibrateTilt(); touchState: { stick: {active,ox,oy,x,y}, jump, whack }; bindButton(el, 'jump'|'whack'); dispose() }`; the returned InputFrame object is reused.
Follow the spec's Controls section exactly. Stick radius 56 px, floating origin, left 45% of the surface. Right-side drag looks at 0.005 rad/px, only for pointers that did not start on a button. Radial dead zone 0.18 rescaled to 0..1. A press shorter than a frame still registers for one sample. `onFirstGesture` handlers run synchronously in every trusted pointerdown, keydown and touchend (audio needs this). Space and arrows preventDefault. Two-finger gestures, context menu, double-tap zoom and selection are suppressed on the game surface.
Tilt: pure `tiltToSteer(beta,gamma,screenAngle,neutral): {x:number,y:number}`; steers x only; correct in portrait and both landscapes.
**Tests must include (happy-dom allowed as dev dependency):** each release path clears a held button and stick: pointerup, pointercancel, lostpointercapture, blur, visibility hidden, pagehide; stick and whack held together by two pointers; quick tap is seen once; diagonal keys normalise; dead zone; tilt signs in all four orientations.

### Task 4: Whacking, chain, gongs, festival
**Files:** src/sim/combat.ts, src/sim/sim.ts, tests/combat.test.ts
**Produces:** `class Combat { constructor(world, player, controller, targets, emit); step(input, dt) }`, all numbers from the spec's Whacking section. Swing hits every target in the arc, each once per swing. In the air the arc is a full sphere of 4.2 m so passing a floater while swinging always connects. Lunge towards the best target (closest to straight ahead). Slam breaks all breakables in radius and rings gongs. Airborne hits call addAirBoost once per swing. chainHeat eases towards min(chain,10)/10 and drains over 2 s after the window closes. Run cap = lerp(11,16,chainHeat).
**Tests must include:** at spawn, with no movement, the first whack hits a puffball; holding for 3 s gives 6 or 7 swings; tree breaks on the second hit and regrows at 12 s only once the player is 6 m away; a miss emits whoosh and no hit; no lunge over a drop; a floater hit in a glide raises speed; slam breaks within radius and not beyond; five gongs emit allGongs once, festival 25 s, then festivalEnd and gongs can be relit; chain drains to 0.

### Task 5: Playable slice
**Files:** src/camera/chase.ts, src/game.ts, src/render/{stage,view,greybox}.ts, src/haptics.ts, src/main.ts, tests/{chase,haptics}.test.ts, scripts/shot.mjs
**Produces:**
- `view.ts`: `interface FrameContext { sim: Sim; pose: Pose; dt: number; time: number; camera: THREE.PerspectiveCamera; settings: Settings; heat: number; events: readonly SimEvent[]; tier: 'high'|'low' }`, `interface Pose { pos: Vec3; yaw; pitch; bank }`, `interface View { readonly object: THREE.Object3D; update(f: FrameContext): void }`.
- `chase.ts` (pure): `class ChaseCamera { update(pose, player, world, settings, look, dt); punch(kind:'hit'|'break'|'slam'|'land', strength); reset(pose); out: { pos, target, up, fov, roll } }`, numbers from the spec.
- `game.ts`: owns loop, clock, sim, input, views, hit-stop mapping, pause/resume, resize, adaptive resolution, context loss. `?debug` exposes `window.__game = { sim, input: (frame|null)=>void, teleport(x,y,z,yaw), step(n), pause, resume, stats() }`.
- `haptics.ts`: `createHaptics(nav): { pulse(kind:'hit'|'break'|'slam'|'gong', heat) ; supported }` over navigator.vibrate and gamepad vibrationActuator, silent no-op otherwise, at most one pulse per swing.
- `scripts/shot.mjs`: `node scripts/shot.mjs <outDir> [--only name] [--size WxH] [--touch]` builds nothing, serves `dist` itself, and captures named scenes through `__game`: spawn, whack, ridge, dive, island, grove, gully, jungle, title, touch-portrait, touch-landscape. Fails on any console error.
**Tests must include:** camera never within 0.3 m of terrain or inside an island across a 60 s random flight; thrill 0 keeps fov 60 and roll 0; shake never exceeds 3 degrees; reset leaves no residual velocity.

### Task 6: The world made beautiful
**Files:** src/render/world/{palette,terrain,sky,foliage,water,islands,mushrooms,updrafts,targets}.ts
Replaces the greybox. Brief supplied by the orchestrator with the art direction.

### Task 7: The sloth
**Files:** src/render/sloth/{model,rig,fur,cape,stick,index}.ts
**Produces:** `createSloth(): View`. Brief supplied by the orchestrator.

### Task 8: Impact
**Files:** src/render/fx/{debris,bursts,trail,wind,shockwave,fireworks,index}.ts
**Produces:** `createFx(): View`. Brief supplied by the orchestrator.

### Task 9: Sound
**Files:** src/audio/{engine,voices,music,index}.ts, tests/audio.test.ts
**Produces:** `createAudio(): { unlock(): void; handle(events: readonly SimEvent[], listener: Pose): void; update(player: PlayerState, unlitGongs: readonly TargetState[], dt): void; setLevels(sound, music); suspend(); resume(); state }`. Unlock is synchronous-safe inside a gesture and may be called repeatedly. Never throws when Web Audio is missing.

### Task 10: Interface
**Files:** src/ui/{ui,touchControls,settingsPanel,icons,style}.ts
**Produces:** `createUi(root, deps)`; title over the live world with one big play button, HUD, pause and settings, touch buttons.

### Task 11: Prove it and ship it
**Files:** scripts/e2e.mjs, README.md, docs/DEPLOY.md, vite.standalone.config.ts
