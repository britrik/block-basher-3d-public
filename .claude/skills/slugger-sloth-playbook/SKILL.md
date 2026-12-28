---
name: slugger-sloth-playbook
description: Use when changing, reviewing, testing or releasing Slugger Sloth, briefing another model to work on it, or looking into a player's report such as stuck zoom on iPhone, moves that will not trigger, clipping, floating grass, or the sloth sticking to a cliff.
---

# Slugger Sloth playbook

**Passing tests has never been enough here.** The bugs players found all got past a green test run. Judge the game by playing and looking.

## The feel to protect

- The pleasure is Minecraft's: **bashing things**. Everything answers the stick.
- **Movement you feel in your stomach.** Do not cap dives or flatten the camera for safety; the Calm setting is there for that.
- **Cute, rounded and lush.** Never blocky, gory or violent. Being bopped is a game to the animals.
- No score, timer, damage or way to lose. If a request breaks this, offer the comic version (a tumble, ducks round his head) and let the owner choose.
- Warm colours are for hitting, cool colours are scenery. No glare or hard flashing.
- Names must be easy for a child to say.

## Releasing

1. Run every check. The two groups can run side by side, two heavy jobs at most:
   - `npm run check` and `npm test`
   - `npm run build && npm run build:standalone`, then `npm run e2e`
   If `git diff --name-only` against `main` lists only `.md` files outside `public/`, the first group is enough; skip step 2.
2. Play the change in the built game and look at pictures of it in motion.
3. Push your branch and open a pull request into `main`. This does not go live: Cloudflare builds a preview, whose address is on the `Cloudflare Pages` check. In a checkout where `origin` has a disabled push address, that is a guard against workers pushing: leave it, and the lead pushes to the repository's full URL.
4. Work through the reviewers' findings. Reproduce each one before fixing it, and say why when you leave one.
5. Get the owner's go-ahead, unless they have already asked for this change to go live. Then merge. This is the release.
6. Wait for the `Cloudflare Pages` and `verify` checks on `main`, then load the live site and confirm the change is there. `verify` does not run the browser tests, so step 1 is their only run.

While working, run some browser tests by name: `E2E_ONLY="double tap D rolls in flight|no pinch can enlarge the page" npm run e2e`.

The card and the making-of panel on vibingfun.com are in another repository, `digital-playground-studio`, whose `main` is live. Ask before pushing there.

## Lessons from real reports

Fix the cause in the place named, and keep its test passing.

| Report | Cause | Where the fix belongs | Test |
| --- | --- | --- | --- |
| iPhone page enlarged and stuck | iPhones ignore `user-scalable=no`. A pinch starting on a button zoomed in; the play surface then refused the pinch to zoom out | `src/ui/noZoom.ts`, `.zoomed` in `index.html`. Always leave a way back out | e2e `no pinch can enlarge the page` |
| Rolls and loops will not trigger | The double tap was timed for a test script, not a thumb, and another held key hid it | `src/sim/tricks.ts`, `src/input/keyboard.ts`. Time press and gap apart; watch each direction alone | `tests/taps.test.ts`, e2e `every flying trick answers an unhurried double tap` |
| Stick goes through his head when running | The pose was only checked standing still | `src/render/sloth/rig.ts`. Measure clearance at every speed | `tests/stick.test.ts` |
| Grass on thin air at cliff edges | Grass was right; the **drawn ground** cut the corner, as its triangles were too coarse at the lip | `refine` in `src/render/world/terrain.ts`. Do not move the grass | `tests/ground.test.ts` |
| Stuck at the mountain top when flying | Hitting a too-steep slope put him back where he was, every frame | `src/sim/player.ts`. Slide along rock; never restore the old position | `tests/stuck.test.ts` |
| Friends will not be bounced on (found in review) | The animal stepped aside as he came down on it | `nudgeFromPlayer` in `src/sim/friends.ts`. Test the whole move, not just the last step of it | `tests/friends.test.ts` |
| Cannot get back on the dragon | It never landed, and the hint showed only once | Anything he can leave must come back and explain itself again | `tests/friends.test.ts` |

What they share:

- **Test the way a child plays:** slow taps, two keys at once, thumbs, holding forward into a wall, doing it again after leaving.
- **Test the whole range**, not one case: every speed, every steep edge, every pose.
- **Physics, drawn ground and planted scenery must agree.** `world.terrainHeight` is the truth.
- Write the failing test first, from the player's report.

## Seeing it move

- `node scripts/shot.mjs <outDir>` photographs named scenes; `dev/*-shot.mjs` and `dev/bonk-strip.mjs` film moves, animals, toys and effects. Most need `npm run build` first; each file's header says how to use it.
- `?debug` on the address exposes `window.__game` for setting up a scene.
- Chromium cannot reproduce Safari's zoom, sound unlocking, heat or real smoothness. Say plainly what still needs a real iPhone, and ask the owner to try it.

Look for: snaps at the start and end of a move, leaning the wrong way, left and right swapped, props through the body, the camera inside something, targets too far apart to finish.

## Working with a crew of models

The lead makes the design choices, writes the brief, judges the feel and does the final fixes. The game's workers run in Kiro CLI. These are impressions from one build, not a benchmark:

| Worker family | Give it | Watch for |
| --- | --- | --- |
| Opus | Anything you see: models, animation, camera, effects | Slow; can over-build a simple change |
| Sol | Rules, physics, input, sounds, speed | Meets the written spec yet misses the feel; play its work |
| Grok | Criticism: red-teaming a design, reviewing code | Not tried as a builder |

- `kiro-cli chat --list-models` shows what is available now. Give reviews to a different family from the author.
- A brief says what it should feel like, which files are the worker's, which are not, the tests to write first, and "do not commit or push; stay in this checkout".
- Give two workers separate worktrees when their files could overlap.
- Read the diff and the tests yourself. "All passed" has hidden tests that checked almost nothing.
