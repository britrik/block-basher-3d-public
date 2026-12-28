import {
  BufferAttribute, Color, ConeGeometry, DynamicDrawUsage, InstancedMesh, Matrix4, MeshStandardMaterial,
  OctahedronGeometry, Quaternion, SphereGeometry, Vector3, Euler, Group, type BufferGeometry, type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, damp, smoothstep } from '../../core/math';
import type { SlothView } from '../sloth';
import type { FrameContext, Tier, View } from '../view';

/**
 * Little yellow ducks that fly rings round his head after he has run into a tree. They pop out one
 * after another, keep level while he sways beneath them, and scatter upwards as his head clears.
 * Two instanced draws (bodies and wings), none at all when he is not dizzy.
 */

const YELLOW = new Color('#FFD23F');
const DEEP = new Color('#F5B21E');
const BEAK = new Color('#FF7A2E');
const EYE = new Color('#2B1D1A');

/** How long the ducks take to leave, at the end of the daze. */
const LEAVE = 0.55;
const RADIUS = 0.72;
/** Above the head bone: clear of his crown and its sprigs. */
const HEIGHT = 0.62;

function painted(geometry: BufferGeometry, top: Color, bottom = top): BufferGeometry {
  geometry.deleteAttribute('uv');
  const position = geometry.getAttribute('position');
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const colours = new Float32Array(position.count * 3);
  const c = new Color();
  for (let i = 0; i < position.count; i += 1) {
    c.copy(bottom).lerp(top, clamp((position.getY(i) - min.y) / Math.max(1e-6, max.y - min.y), 0, 1)).toArray(colours, i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(colours, 3));
  return geometry.index ? geometry.toNonIndexed() : geometry;
}

/** Facing +Z, about 0.3 m long, centred on its body. */
function bodyGeometry(): BufferGeometry {
  const parts = [
    painted(new SphereGeometry(0.1, 9, 6).scale(1, 0.86, 1.35), YELLOW, DEEP),
    painted(new ConeGeometry(0.055, 0.12, 5).rotateX(-1.05).translate(0, 0.045, -0.15), YELLOW, DEEP),
    painted(new SphereGeometry(0.078, 9, 6).translate(0, 0.115, 0.095), YELLOW),
    painted(new ConeGeometry(0.036, 0.09, 6).rotateX(Math.PI / 2).scale(1.25, 0.6, 1).translate(0, 0.1, 0.2), BEAK),
    painted(new OctahedronGeometry(0.017).translate(0.05, 0.135, 0.15), EYE),
    painted(new OctahedronGeometry(0.017).translate(-0.05, 0.135, 0.15), EYE),
  ];
  return mergeGeometries(parts)!;
}

/** Hinged at the origin, reaching out along +X. */
function wingGeometry(): BufferGeometry {
  return painted(new SphereGeometry(0.075, 7, 4).scale(1.15, 0.24, 0.8).translate(0.08, 0, -0.015), YELLOW, DEEP);
}

export function createDucks(sloth: SlothView, tier: Tier): View {
  const count = tier === 'high' ? 4 : 3;
  const object = new Group();
  object.name = 'ducks';
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, emissive: DEEP, emissiveIntensity: 0.22 });
  const bodies = new InstancedMesh(bodyGeometry(), material, count);
  const wings = new InstancedMesh(wingGeometry(), material, count * 2);
  for (const mesh of [bodies, wings]) {
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.frustumCulled = false;
    object.add(mesh);
  }
  object.visible = false;

  const head: Object3D | null = sloth.object.getObjectByName('head') ?? null;
  const centre = new Vector3();
  const wanted = new Vector3();
  const at = new Vector3();
  const size = new Vector3();
  const euler = new Euler(0, 0, 0, 'YXZ');
  const turn = new Quaternion();
  const matrix = new Matrix4();
  const wing = new Matrix4();
  const hinge = new Matrix4();
  let age = 0;

  const update = (f: FrameContext): void => {
    const left = f.player.dizzy;
    if (left <= 0) {
      object.visible = false;
      age = 0;
      return;
    }
    if (head) head.getWorldPosition(wanted);
    else wanted.set(f.pose.pos.x, f.pose.pos.y + 1.1, f.pose.pos.z);
    wanted.y += HEIGHT;
    if (!object.visible) centre.copy(wanted);
    object.visible = true;
    age += f.dt;
    // A lazier centre than his head, so he sways about underneath them.
    centre.set(damp(centre.x, wanted.x, 11, f.dt), damp(centre.y, wanted.y, 7, f.dt), damp(centre.z, wanted.z, 11, f.dt));
    const leaving = 1 - clamp(left / LEAVE, 0, 1);

    for (let i = 0; i < count; i += 1) {
      const born = clamp((age - 0.12 - i * 0.09) / 0.28, 0, 1);
      // Pops a little too big, then settles.
      const pop = born <= 0 ? 0 : 1 + 0.45 * Math.sin(born * Math.PI) * (1 - born) - (1 - born) ** 3;
      const scale = Math.max(1e-4, pop * (1 - smoothstep(0.35, 1, leaving))) * 1.15;
      const angle = age * 3.3 + (i / count) * Math.PI * 2;
      const radius = RADIUS * (0.45 + 0.55 * born) + leaving * leaving * 1.3;
      at.set(
        centre.x + Math.sin(angle) * radius,
        centre.y + 0.09 * Math.sin(angle * 2 + i) + leaving * leaving * 1.1,
        centre.z + Math.cos(angle) * radius,
      );
      // Tangent to the ring, leaning into it, nodding as it paddles along.
      euler.set(-0.12 + 0.16 * Math.sin(age * 9 + i * 2) - 0.5 * leaving, angle + Math.PI / 2, 0.28);
      matrix.compose(at, turn.setFromEuler(euler), size.setScalar(scale));
      bodies.setMatrixAt(i, matrix);
      const flap = 0.25 + 0.85 * Math.sin(age * 26 + i * 1.7);
      for (let s = 0; s < 2; s += 1) {
        // The left wing is the right one turned about, so neither is inside out.
        wing.makeRotationZ(flap);
        if (s === 1) wing.premultiply(hinge.makeRotationY(Math.PI));
        hinge.makeTranslation(s === 0 ? 0.07 : -0.07, 0.03, 0);
        wing.premultiply(hinge).premultiply(matrix);
        wings.setMatrixAt(i * 2 + s, wing);
      }
    }
    bodies.instanceMatrix.needsUpdate = true;
    wings.instanceMatrix.needsUpdate = true;
  };

  return { object, update };
}
