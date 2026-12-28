import {
  DynamicDrawUsage, Frustum, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Sphere, Vector3,
  type BufferGeometry, type MeshDepthMaterial, type MeshStandardMaterial,
} from 'three';
import { smoothstep } from '../../core/math';
import type { ToyKind, ToyState, World } from '../../sim/types';
import { ToyFx } from '../fx/toys';
import type { FrameContext, Tier, View } from '../view';
import { ToyActor, type ToyArt, type ToyFrame } from './actor';
import { bellflower } from './bellflower';
import { bitsGeometry } from './bits';
import { triangles, type DetailName } from './build';
import { cloud } from './cloud';
import { drum } from './drum';
import { jelly } from './jelly';
import { lantern } from './lantern';
import { createToyMaterials, toyTime } from './material';
import { melon } from './melon';
import { popcorn } from './popcorn';
import { puffer } from './puffer';

/**
 * Every toy on the island, drawn from ToyState and the 'toy' events. Each kind is two instanced
 * draws, a near and a far level of detail, sharing one material; the effects are two more. Toys
 * nearest the camera get the near mesh while the triangle budget allows. Ground toys are not drawn
 * beyond 90 m, flying ones beyond 170 m, and both shrink away over the last few metres rather than
 * pop.
 */

export const ARTS: Readonly<Record<ToyKind, ToyArt>> = { drum, bellflower, jelly, melon, lantern, popcorn, cloud, puffer };
const KINDS: readonly ToyKind[] = ['drum', 'bellflower', 'jelly', 'melon', 'lantern', 'popcorn', 'cloud', 'puffer'];

/** Triangles for every toy and every effect together. */
export const TOY_BUDGET: Readonly<Record<Tier, number>> = { high: 30_000, low: 12_500 };
/** The near mesh is only for toys closer than this, metres. */
const NEAR: Readonly<Record<Tier, number>> = { high: 26, low: 16 };
const REACH_GROUND = 90;
const REACH_FLYING = 170;
/** Shrinks over this many metres before the reach. */
const FADE = 8;

interface Lod {
  mesh: InstancedMesh;
  high: BufferGeometry;
  low: BufferGeometry;
  a: InstancedBufferAttribute;
  b: InstancedBufferAttribute;
  c: InstancedBufferAttribute;
  d: InstancedBufferAttribute;
  triangles: Record<Tier, number>;
}

interface KindSet {
  art: ToyArt;
  actors: ToyActor[];
  near: Lod;
  far: Lod;
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
}

export interface ToysView extends View {
  /** Triangles drawn last frame by the toys and the most their effects may add, for budgets. */
  readonly stats: { triangles: number; effects: number; near: number; drawn: number; draws: number };
  readonly actors: readonly ToyActor[];
  readonly fx: ToyFx;
  /** Where the game's clock stands between steps, as the view follows it. */
}

function makeLod(name: string, high: BufferGeometry, low: BufferGeometry, count: number, material: MeshStandardMaterial, depth: MeshDepthMaterial, tier: Tier): Lod {
  const make = (): InstancedBufferAttribute => {
    const attribute = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
    attribute.setUsage(DynamicDrawUsage);
    return attribute;
  };
  const a = make(), b = make(), c = make(), d = make();
  for (const g of [high, low]) {
    g.setAttribute('aToyA', a);
    g.setAttribute('aToyB', b);
    g.setAttribute('aToyC', c);
    g.setAttribute('aToyD', d);
  }
  const mesh = new InstancedMesh(tier === 'high' ? high : low, material, count);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.customDepthMaterial = depth;
  // Culling is per toy, below; the mesh itself is always submitted, so its programs compile at once.
  mesh.frustumCulled = false;
  mesh.count = 0;
  return { mesh, high, low, a, b, c, d, triangles: { high: triangles(high), low: triangles(low) } };
}

export function createToysView(toys: readonly ToyState[], tier: Tier): ToysView {
  const object = new Group();
  object.name = 'toys';
  if (toys.length === 0) return emptyView(object, tier);
  const sets: KindSet[] = [];
  const actors: ToyActor[] = [];
  const byId = new Map<number, ToyActor>();
  for (const kind of KINDS) {
    const members = toys.filter(t => t.kind === kind);
    if (members.length === 0) continue;
    const art = ARTS[kind];
    const { material, depth } = createToyMaterials(art.look);
    const geometry = (name: DetailName): BufferGeometry => art.geometry(name);
    const near = makeLod(`toys-${kind}-near`, geometry('highNear'), geometry('lowNear'), members.length, material, depth, tier);
    const far = makeLod(`toys-${kind}-far`, geometry('highFar'), geometry('lowFar'), members.length, material, depth, tier);
    object.add(near.mesh, far.mesh);
    const set: KindSet = { art, actors: [], near, far, material, depth };
    for (const toy of members) {
      const actor = new ToyActor(toy, toys.indexOf(toy), art);
      set.actors.push(actor);
      actors.push(actor);
      byId.set(toy.id, actor);
    }
    sets.push(set);
  }
  const bitMaterial = createToyMaterials({ kind: 'bits', rimStrength: 0.25 }).material;
  const fx = new ToyFx(tier, bitsGeometry(tier), bitMaterial);
  object.add(fx.object);

  let current = tier;
  const frustum = new Frustum();
  const clip = new Matrix4();
  const sphere = new Sphere(new Vector3(), 1);
  const look = new Vector3();
  // Actors are listed kind by kind, so a running index walks them in the same order as the sets.
  const setOf = new Int16Array(actors.length);
  {
    let k = 0;
    sets.forEach((set, n) => { for (let i = 0; i < set.actors.length; i += 1) setOf[k++] = n; });
  }
  const order = new Int32Array(actors.length);
  const near = new Uint8Array(actors.length);
  const stats = { triangles: 0, effects: fx.maxTriangles, near: 0, drawn: 0, draws: 0 };
  let time = 0;
  let terrainOf: World | null = null;
  let terrain: (x: number, z: number) => number = () => Number.NaN;
  const toyFrame: ToyFrame = { frame: null as unknown as FrameContext, dt: 0, time: 0, fx, look };

  const setTier = (next: Tier): void => {
    current = next;
    for (const set of sets) {
      for (const lod of [set.near, set.far]) lod.mesh.geometry = next === 'high' ? lod.high : lod.low;
    }
  };

  const write = (lod: Lod, slot: number, actor: ToyActor): void => {
    lod.mesh.setMatrixAt(slot, actor.matrix);
    (lod.a.array as Float32Array).set(actor.a, slot * 4);
    (lod.b.array as Float32Array).set(actor.b, slot * 4);
    (lod.c.array as Float32Array).set(actor.c, slot * 4);
    (lod.d.array as Float32Array).set(actor.d, slot * 4);
  };

  const flush = (lod: Lod, count: number): void => {
    lod.mesh.count = count;
    if (count === 0) return;
    lod.mesh.instanceMatrix.needsUpdate = true;
    lod.a.needsUpdate = true;
    lod.b.needsUpdate = true;
    lod.c.needsUpdate = true;
    lod.d.needsUpdate = true;
  };

  const update = (frame: FrameContext): void => {
    if (frame.tier !== current) setTier(frame.tier);
    const dt = frame.dt;
    time += dt;
    toyTime.value = time;
    toyFrame.frame = frame;
    toyFrame.dt = dt;
    toyFrame.time = time;
    look.set(frame.pose.pos.x, frame.pose.pos.y + 1.25, frame.pose.pos.z);
    fx.begin(frame.sim?.world ?? null, frame.realDt);

    for (const event of frame.events) {
      if (event.type !== 'toy') continue;
      const actor = byId.get(event.id);
      if (event.action === 'finale') {
        // The whole set answers together.
        for (const set of sets) {
          if (set.art.kind !== event.kind) continue;
          for (const member of set.actors) {
            member.hear('finale', event.strength);
            set.art.event?.(member, 'finale', event.strength, toyFrame);
          }
        }
        continue;
      }
      if (!actor) continue;
      actor.hear(event.action, event.strength);
      actor.art.event?.(actor, event.action, event.strength, toyFrame);
    }

    const camera = frame.camera;
    camera.updateMatrixWorld();
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(clip);
    const eye = camera.position;
    const world = frame.sim?.world ?? null;
    if (world !== terrainOf) {
      terrainOf = world;
      terrain = world ? (x, z) => world.terrainHeight(x, z) : () => Number.NaN;
    }
    let visible = 0;
    let k = 0;
    for (const set of sets) {
      const art = set.art;
      const reach = art.flying ? REACH_FLYING : REACH_GROUND;
      for (const actor of set.actors) {
        actor.sync(frame, frame.steps, frame.alpha);
        if (art.footprint) actor.settle(terrain, art.footprint);
        actor.attend(look, art.centreY, dt);
        const s = actor.toy.scale;
        sphere.center.set(actor.pos.x, actor.pos.y + art.centreY * s, actor.pos.z);
        sphere.radius = art.radius * s * 1.6 + 3;
        const distance = sphere.center.distanceTo(eye);
        actor.distance = distance;
        actor.fade = 1 - smoothstep(reach - FADE, reach, distance);
        actor.visible = actor.fade > 0.001 && frustum.intersectsSphere(sphere);
        art.pose(actor, toyFrame);
        actor.tick(dt);
        if (actor.visible) order[visible++] = k;
        k += 1;
      }
    }

    // Nearest first get the near mesh, while the budget lasts.
    for (let i = 1; i < visible; i += 1) {
      const v = order[i]!;
      const d = actors[v]!.distance;
      let j = i - 1;
      while (j >= 0 && actors[order[j]!]!.distance > d) { order[j + 1] = order[j]!; j -= 1; }
      order[j + 1] = v;
    }
    let total = stats.effects;
    for (let i = 0; i < visible; i += 1) total += sets[setOf[order[i]!]!]!.far.triangles[current];
    near.fill(0);
    let nearCount = 0;
    for (let i = 0; i < visible; i += 1) {
      const actor = actors[order[i]!]!;
      if (actor.distance > NEAR[current]) break;
      const set = sets[setOf[order[i]!]!]!;
      const extra = set.near.triangles[current] - set.far.triangles[current];
      if (total + extra > TOY_BUDGET[current]) continue;
      total += extra;
      near[order[i]!] = 1;
      nearCount += 1;
    }
    let draws = 0;
    k = 0;
    for (const set of sets) {
      let n = 0;
      let f = 0;
      for (const actor of set.actors) {
        const index = k++;
        if (!actor.visible) continue;
        if (near[index]) write(set.near, n++, actor);
        else write(set.far, f++, actor);
      }
      flush(set.near, n);
      flush(set.far, f);
      draws += (n > 0 ? 1 : 0) + (f > 0 ? 1 : 0);
    }
    fx.end(camera, frame.realDt);
    stats.triangles = total - stats.effects;
    stats.near = nearCount;
    stats.drawn = visible;
    stats.draws = draws;
  };

  return { object, update, stats, actors, fx };
}

/** Until the island has toys: nothing to draw and no programs to compile. */
function emptyView(object: Group, tier: Tier): ToysView {
  let fx: ToyFx | null = null;
  return {
    object,
    update: () => undefined,
    stats: { triangles: 0, effects: 0, near: 0, drawn: 0, draws: 0 },
    actors: [],
    // Built only if asked for, so an empty island adds nothing to the scene.
    get fx(): ToyFx {
      fx ??= new ToyFx(tier, bitsGeometry(tier), createToyMaterials({ kind: 'bits' }).material);
      return fx;
    },
  };
}
