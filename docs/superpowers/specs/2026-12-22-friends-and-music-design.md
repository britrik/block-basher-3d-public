# Slugger Sloth round two: animal friends, solid scenery, real music

Feedback after the first play: it works and it is cute, the sound effects are good, the music is plinky and has to go, the name must change (done: Slugger Sloth), the stick must connect with everything, and there should be capybaras, snow leopards and dragons. `src/sim/types.ts` holds the contract for all of this.

Principles
- Animals are never hurt, never sad, never lost. A whack is a bop: a squash, a happy noise, and they want to play. There is no fail state and nothing to look after.
- An animal is a toy with one obvious verb. Capybara: collects into a parade. Leopard: smashes things with you. Dragon: you ride it.
- Everything a stick can reach answers it, with sound, movement and a small buzz. Only targets add to the chain.
- One player, about eight, phone and PC. Generous reach everywhere. No text.

## 1. Friends in the simulation (`src/sim/friends.ts`, deterministic, fixed step)
Five capybaras (ids 0-4), three leopards (5-7), two dragons (8-9). Homes, moved to the nearest clear spot if blocked:
- Capybaras: (7,17), (-9,14), (12,24) in the meadow; two on the bank of the waterfall pool near (17,80).
- Leopards: (30,24) at the jungle edge, one on the ridge near (-8,119), one on island 0's top, off centre.
- Dragons: (-15,27) in the meadow, visible from the start; one on the ridge near (22,120).
Scale: capybara 0.9 to 1.25 (one per parade is a tiny 0.65), leopard 1 to 1.1, dragon 1.

Bodies (radius, back height, scale 1): capybara 0.75, 1.05; leopard 0.8, 1.2; dragon 1.5, 1.9.

Shared
- Bop: in the swing window an animal in reach (as for targets, using its body) is bopped once per swing: `sinceBop = 0`, `bopDir`, event `friend/bop`. Slams bop within their radius. No chain. Swings lunge or turn to a friend only when no target qualifies. A ridden dragon is never bopped.
- Bounce: falling (vel.y < -2) on to the back of a capybara or leopard launches the player at 17 m/s (event `friend/bounce`, sinceBop 0), and counts as an invitation, like a bop.
- Animals walk on `groundHeight`, keep off slopes over 40 degrees, trunks, stems and each other, and never leave land. If a follower is stuck or over 45 m behind on the ground, it catches up by hopping: a ballistic arc of at most 1.2 s to clear ground 6 to 10 m behind the player, out of the camera's forward view if possible. Never a visible teleport. If that cannot work it goes home by the same hop.
- They are not solid to the player: a player walking into one nudges it aside.

Capybara
- idle: potters within 5 m of home at 1.2 m/s, long sits. Bop or bounce: joins the parade (event `join`), mode follow, no time limit.
- Parade: followers run beside the player in pairs, 4.5 m out and just ahead, each pair wider and further forward, where the camera sees them and a swing does not hit them by accident (a line behind the player ran behind the camera). The herd's heading lags the player's, so turns sweep it round. Speed up to 1.25 x the player's cap, eased.
- Player in air or gliding for over 0.6 s: mode wait, sit and face the player. On landing within 60 m, follow again. Further than that: go home after 8 s (event `leave`), walking or hopping.

Leopard
- idle: lies or prowls slowly within 6 m. Bop or bounce: follow for 45 s, refreshed by any bop; then `leave` and go home.
- follow: bounds at the player's flank, 5.4 m to the side and 3.4 m ahead, up to 18 m/s.
- pounce: every 1.6 s at most, if a live target other than a gong or floater is within 10 m of it and 18 m of the player and the player is grounded: a 0.45 s leap that lands on the target, which takes a slam-strength hit through Combat, so it breaks, adds to the chain and emits the normal `hit`. Event `pounce` at take-off, `arrive` on landing. Then straight back to follow.

Dragon
- idle: sits. Bop: mode fly for 30 s, refreshed by bops: flaps beside the player, 5 m to the side and 2 m above, max 30 m/s, and every 2.2 s breathes fire at the nearest live target within 16 m of it and 60 degrees of its heading. Then flies home and lands, idle.
- Mount: player in air or glide, descending or gliding, within 2.6 m of the saddle (generous on purpose) and not within 0.8 s of a dismount. From the ground, a jump pressed within 3.4 m of an idle or flying dragon also mounts: a homing hop of 0.35 s into the saddle. Event `mount`.
- Ridden: `player.mode = 'glide'`, `player.riding = id`, dragon mode ridden. For the first 1.2 s it climbs steeply by itself. Then steering is as in the glide but it never sinks or stalls: neutral is level at 19 m/s, forward dives to 32 m/s, back climbs at 13 m/s with no limit up to y 120, where it levels. Turn rate 2.3 rad/s falling to 1.8 at speed, and turning and diving together gives all of both. Soft floor: it holds at least 2.2 m above terrain, island tops and, outside land, y = cloudY + 8. Trunks, island sides and the cliff deflect it, never stop it: it goes round on the side being steered to and never turns against the player or back to an old heading. A dragon mounted on top of an island lifts off it. Updrafts, homing and bounce pads do nothing while riding. No rescue is possible.
- Whack while riding, or within 7 m of a flying dragon: fire. Range 26 m, half-angle 22 degrees from the heading (pitch included), event `fire`. Every live target in the cone takes a slam-strength hit, at most eight per breath, nearest first, staggered 0.03 s per hit by distance so it ripples. Gongs ring. The ordinary stick hit still works. Repeat rate is the held-whack rate.
- Jump while riding: dismount (event), mode air, vel.y 12, keeps horizontal speed up to 24. A second press opens the leaf as usual. The dragon flies alongside (45 s, then home). When the player stands still it lands 3.6 m away in his view and waits, with the ride picture showing; a jump within 5 m climbs on. It takes off again if he runs more than 11 m away or glides.
- During a festival or anything else, nothing dismounts the player but a jump.

## 2. Solid scenery (simulation)
- `world.trees` trunks and mushroom stems (radius 0.42 x pad radius, up to the cap underside) are vertical cylinders the player slides round, in every mode, capsule radius 0.45, with a spatial grid so the cost does not grow with the count. No speed loss beyond the component into the trunk; a head-on glide deflects sideways to the clearer side. Never trap, never launch.
- Clonk: when a swing window opens and passes with no target or friend hit by its midpoint (0.14 s), the nearest of these in reach (3.0 m + radius, 80 degrees, same height rules) emits one `clonk`: trunk (tree id), mushroom (pad index), else rock (id -1) if a probe 2.6 m ahead at chest height is inside the cliff, a steep terrain rise over 1.2 m, or an island's side or underside. `pos` is the contact point on the surface facing the player, at chest height; `dir` is the push direction. In the air the same with a 3.6 m reach. A small bounce back of 2 m/s on the ground.
- Swings turn (not lunge) to a trunk or stem when no target or friend qualifies.
- A slam clonks up to four trunks or stems in its radius.
- Clonks never touch the chain, hit-stop or targets.
- On the run (over 5 m/s) a swing stays live to 0.32 s and reaches all round him, because he covers metres in it; the clonk then waits until 0.25 s.

### Seeing ducks
- Running or walking into a trunk, or a standing blossom tree, at 2.2 m/s or more towards it and within about 53 degrees of head on: event `bonk`, he is thrown back, and `player.dizzy` runs for 1.9 to 2.9 s. Slower or more glancing contact only slides. A swing in progress fends it off.
- He reels for 0.3 s, then weaves at up to 4.6 m/s where he is steered, or totters on the spot. Whacking and jumping still work. He never staggers off an edge. A glide or a dragon clears his head.
- For 1.2 s afterwards he cannot be bonked again, so holding forward always gets him past the tree.
- Four little yellow ducks (three on the low tier) circle his head; two draws. Eyes roll, head lolls, arms out, a hollow knock, a few quacks, a 35 ms buzz. The view stays steady rather than weaving with him.

## 3. How animals look (`src/render/friends`)
Same family as the sloth: soft rounded forms, big glossy eyes with catchlights, honeyed light, tiny details that reward a close look. Procedural geometry, no image files. Baby proportions: head about 40 percent of body length, short legs.
- Capybara: loaf body, blunt square muzzle, small round ears, half-closed blissful eyes, warm biscuit brown with a paler belly; a mandarin with a leaf on the head, and per variant a pancake stack, a flower, a lily pad hat or nothing on the smallest.
- Snow leopard: thick cream and silver-grey coat, charcoal rosettes, huge paws, pale blue-green eyes, pink nose, and a tail as long as the body and nearly as thick as a leg, which leads every movement.
- Dragon: plump, coral with a cream ribbed belly and honey horns and back plates (second: violet with a peach belly), stubby snout with two nostril puffs, big amber eyes, ears like leaves, wings wider than its body is long, a leaf-shaped tail tip and a woven leaf saddle so it reads as "sit here".
- Motion is everything: anticipation, squash and stretch, overlap in ears and tail, eyes that look at the player. Bop: a big squash along bopDir, a hop, a happy face.

## 4. Budget
High 400k triangles and 170 draw calls, low 200k and 100. Per animal at most 5,000 triangles high and 2,000 low (dragon 7,000 and 3,000), one skinned mesh and at most two draws, one or two materials shared per kind. Animals beyond 110 m are hidden. All materials compile in the title warm-up.

## 5. Sound
Four recorded loops in `src/audio/media` replace the generated music. On the ground: funk and highlife, in turn. In a glide or on a dragon for over 1.2 s: soar. Festival: brass from its first bar, 25 s, ending with the show. Crossfades of 1.8 s up, 2.5 s down (0.25 s into brass). Sound effects stay exactly as they are, plus wood, mushroom and stone knocks, animal voices and fire.

## 6. Calm preset and light
Fire is warm, soft and puffy, never a flash: no full-screen brightening, no more than two breaths a second. Calm keeps everything but shake, hit-stop and speed effects.
