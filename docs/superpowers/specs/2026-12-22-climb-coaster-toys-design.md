# Slugger Sloth round three: hanging, climbing, aerobatics, a sky coaster and toys

Asked for by the children who play it: start hanging upside down from a tree and press jump to get going; climb trees and hang upside down; flying that turns your tummy like a rollercoaster, rolling and dropping; more things that answer a whack with their own noise and response, including flying things that answer the dragon's fire. Cute, never gory.

`src/sim/types.ts` holds the contract. The principles of round two still hold: no fail state, no text, generous reach, one obvious verb each, nothing is hurt, nothing flashes more than three times a second, the Calm preset has no roll, shake or speed effects.

No new buttons. Everything is move, jump and whack.

## 1. Hanging and climbing (`src/sim/player.ts`, `climb.ts`, `scenery.ts`)
- Every scenery tree has one stout, level branch (`SceneryTree.branch`): it starts at the trunk's centre at height `y`, points along (dirX, dirZ) and is `length` long. y = tree.y + trunkHeight - 0.15; length 3.4 x scale, at least 2.8. Its direction is the one with the most open air, chosen deterministically.
- A home tree is appended LAST in `world.trees` (`world.homeTree` is its index): silhouette 0, trunk at (4.4, 1.5), scale 1, branch towards -X, length 7. It must not disturb any target, path, updraft or animal's home.
- `createSim(world, { hanging: true })` starts him hanging from the home branch at x = 0. The game uses this. Without it he starts standing at the spawn, as before.
- Mode `hang`. He is upside down, body level under the branch, belly up. `pos` is 1.35 m below the branch, so the usual capsule covers him; `yaw` is the way his head points along the branch; `perch` is the tree index; `swing` is the pendulum angle in radians, positive swinging to his `right(yaw)`. Input is relative to the camera: along the branch he shimmies hand over hand at 2.2 m/s between 0.9 m from the trunk and 0.4 m from the tip; across it he pumps the swing, up to 0.95 rad, dying away when let go (period about 1.6 s). Nothing makes him fall.
- Jump from a hang: with a direction held he is flung that way at 5 + 9e m/s and up at 8 + 5e, where e is 0..1 swing energy; with none he drops, vel.y 2. Yaw turns to the way he goes, or to the camera's heading. `flipPitch` starts at PI and unwinds to 0 over 0.5 s, so he always lands on his feet. Event `perch` action `drop`.
- Mode `climb`. In mode `air`, touching a trunk while moving or steering into it, with no swing in progress, grabs it: event `perch`, action `grab`. Running into a tree on the ground still means ducks: run in and bonk, jump in and climb. `pos` is on the surface of the trunk, `yaw` faces it. Forward climbs at 4.2 m/s, back descends at 5, left and right go round at 2.6. He clings if nothing is pressed. At the bottom he steps off. At the top, still pressing up, he swings out under the branch into `hang` in 0.35 s without a jump cut (action `hang`). Shimmying into the trunk from the branch for 0.25 s goes back to the top of the climb.
- Jump from a climb: springs away from the trunk at 8 m/s, up 11, with one backwards somersault (`flipPitch` over 0.6 s). No regrab for 0.45 s.
- Whacking works in both. Dizzy is cleared by grabbing. A second jump after either opens the leaf as usual. No rescue, homing, updraft or friend can take him off a tree. Dragons do not mount from a perch until he jumps.

## 2. Tricks (`src/sim/tricks.ts`)
Double tap a direction in a glide or on a dragon: two presses of the same direction (over 0.6, let go under 0.35), the first held no longer than 0.32 s and the second within 0.34 s of letting go. Each direction is watched on its own, so it works with another one held down. Same for keys, stick and thumb. Of two opposite keys the last pressed wins. (The first version gave 0.34 s from press to press, too quick for real fingers.)
- Left or right: barrel roll. `flipRoll` goes 0 to one full turn that way in 0.75 s, eased, with a 5 m sidestep and +4 m/s.
- Back: loop the loop. The flight path itself turns a full circle at a constant 1.5 s (`flipPitch` 0 to 2 PI, velocity follows it), and comes out level at the speed it went in, at least 22.
- Forward: plunge. Nose to -72 degrees with 16 m of air below, less with less, down to a level corkscrew dash near the ground. Two corkscrew rolls in 1.1 s, 42 m/s gliding or 38 on a dragon, then it pulls out by itself above the floor.
- One at a time; one asked for during another follows on from it within 0.9 s. Collisions are swept as usual; a loop or plunge that meets something ends at once, easing upright in 0.25 s. `flipPitch` and `flipRoll` are always 0 or a whole turn when a trick ends, and are then reset to 0 in the same step. Event `trick`.

## 3. The sky coaster (`src/sim/coaster.ts`)
A ribbon of golden wind through the sky. Fly or jump into it, with or without a dragon, and it carries him.
- `world.coaster` has `length` and `sample(s, out)` giving position, yaw, pitch and roll. Pitch and roll are unbounded, so a loop is pitch rising by 2 PI at a nearly steady yaw. Built once by integrating smooth yaw, pitch and roll profiles along the track.
- The ride, 600 to 900 m and 24 to 34 s: a start gate where the meadow updraft delivers him; a slow lift to 75 m or more; a crest that hangs; a first drop of at least 45 m at 60 to 72 degrees; a skim 5 to 9 m over the ground or the sea of cloud; a vertical loop of radius 9 to 12; three hills that lift him out of his seat; a corkscrew; a banked helix of at least one full turn; and home to within 30 m of the start gate, heading towards it, so he can go again.
- It keeps 4 m from terrain (except the skim, 5 m), 5 m from islands, trees and mushrooms, and 6 m from itself.
- Boarding: in air, glide or on a dragon, within 4 m of the ribbon and not flying against it, or within 6 m of the start gate whatever his heading. He is drawn on over 0.5 s without a jump cut. Not within 2.5 s of leaving.
- Speed is energy: gravity 20 along the slope, a little drag, never below 13 or above 48. Left and right slide him up to 2.2 m across the ribbon. Whack works, and breathes fire on a dragon. A row of floaters is not needed.
- `player.coasting` is metres along it, or -1. mode is `glide` and `riding` is kept. `flipPitch + pitch` is his whole pitch and `flipRoll + bank` his whole roll.
- Jump leaves it, keeping his velocity, still gliding or still on the dragon. The end does the same at 26 m/s or more.
- Events `coaster`: `board`, `crest` (just before the big drop), `drop` (each steep fall as it begins), `leave`, `finish`.

## 4. Toys (`src/sim/toys.ts`)
Things that never break. Each has its own noise and its own silly answer to a whack; the four that fly answer fire too. Toys never touch the chain or hit-stop. Swings reach them like friends, after targets and friends in preference, and lunge to them. `charge` is 0..1 and means what the table says. All return to normal by themselves.

| Kind | Where | Whack | Fire |
|---|---|---|---|
| `drum` x5, a set in the meadow edge, variants 0-4 are notes of a pentatonic scale | ground | a deep tuned bong, skin dips, a ring of dust. All five within 6 s: the set plays itself a little fill (`finale`) | same as a whack |
| `bellflower` x6, two clumps, variants are notes | ground | rings, sways on its stem, sheds petals. Neighbours within 5 m answer 0.12 s later, softer | same |
| `jelly` x4 | ground | wobbles hugely (charge 1 dying over 2.5 s) with a boing. Falling on it bounces him at 21 m/s | same |
| `melon` x4, a big stripy ball | ground | flies off the way it was hit at 17 m/s and up 10, bounces and rolls with real bounces (`bounce` events, quieter each time), goes home by a hop after 9 s of rest or if it leaves the land | same |
| `lantern` x8, a drifting flock over the meadow and one by the coaster | flying, 9 to 22 m | bobs away spinning, papery bop | lights and stays lit 40 s (charge). All eight lit: fireworks (`finale`) and they start again |
| `popcorn` x3, a fat flying corn cob with little wings | flying | rattles like a maraca, tumbles | swells, then bursts into popcorn, pop-pop-pop for 1.4 s (charge 1 to 0), leaves a bare cob that regrows in 8 s |
| `cloud` x4, a grumpy little rain cloud | flying | squeaks and rains for 3 s | giggles, goes pink and wears a rainbow for 12 s (charge) |
| `puffer` x4, a round balloon fish | flying | lets go with a long raspberry and whizzes about in crazy loops for 2.2 s (charge is how deflated), then puffs itself up again | swells to 1.6 times, floats up 5 m, hiccups, settles |

- Flying toys drift slowly round their homes, keep clear of trees, islands and the coaster by 4 m, and are easy to reach from a glide or a dragon: at least two of each kind lie within 45 m of the meadow. Fire uses the same cone and range as for targets, rippling by distance. A dragon flying alongside also aims at toys.
- Body radius: drum 0.9, bellflower 0.7, jelly 1.3, melon 0.95, lantern 0.8, popcorn 1.1, cloud 1.5, puffer 1.0. The ground ones are nudged round, not solid, except the drum, which is a cylinder like a stem.
- Event `toy`: action `whack`, `fire`, `bounce`, `pop` (one per popcorn burst), `finale`.

## 5. Look, camera and sound
- Rig poses for hang (curved claws over the branch, body slung like a hammock, head turned back to look at the player, long arms reaching when shimmying), climb (hugging the trunk, hand over hand), somersault, barrel roll tuck, coaster (arms up over his head on the drops, mouth open, cheeks and fur blown back).
- The camera: hanging, it stands off to the side at right angles to the branch; climbing, it sits back and a little below; tricks tip it by a share of the roll and it stays behind through a loop; on the coaster it rides the ribbon behind him with the track's own up, hangs at the crest and drops late. All of this is scaled by `thrill`, and at Calm the horizon always stays level.
- Sound: a creak and a sleepy hum on the branch, leaf rustle when climbing, a rising whoop at a crest, a long whee and rushing wind on a drop, a swoosh for each roll. Every toy has its own voice.
- Pictures, not words: jump while hanging; jump at a tree to climb; double tap to roll.

## 6. Budgets
High tier 430,000 triangles and 175 draws; low tier 215,000 and 105. Shader programs the same before and after play.

## As built

Where the finished game differs from the plan above:

- The ribbon is 880 m and takes about 34 s. Its speeds are set along the track rather than worked out from height; the loop slips 8 m sideways so its two ends pass clear of each other.
- Drums bounce him at 14 m/s. The lanterns drift close together, so all eight can be lit in one go.
- A whacked puffer empties over its 2.2 s whizz and fills again in 0.9 s.
- The drawn terrain splits its triangles wherever they stray from the true ground, so grass and feet meet it at the cliff edges.
- The title screen may pass the triangle limits by up to 2 per cent, as nobody is playing yet.
