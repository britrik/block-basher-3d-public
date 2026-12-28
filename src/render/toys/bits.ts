import { Vector3, type BufferGeometry } from 'three';
import { Builder, noise3 } from '../friends/kit';
import type { Tier } from '../view';
import { finish, paint, srgb, SURF } from './build';

/**
 * The bits the toys throw, in one geometry: a lumpy popped corn (code 0) and a cupped petal (code 1).
 * The instance picks one and the other collapses away in the vertex shader. Unit size.
 */
export function bitsGeometry(tier: Tier): BufferGeometry {
  const b = new Builder();
  const high = tier === 'high';
  const cream = srgb('#FFFFFF');
  const hull = srgb('#E8B04A');
  const c = new Vector3();
  const dir = new Vector3();
  b.ellipsoid(high ? 7 : 5, high ? 5 : 4, c, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(0.5, 0.42, 0.46),
    (_u, _v, p, _n, i) => {
      dir.copy(p).normalize();
      paint(i, cream, SURF.cloud, 1, 0.95, 0);
      // A fleck of golden hull on the underside of some puffs.
      if (dir.y < -0.55 && noise3(dir.x * 3, dir.z * 3, 1) > 0.45) i.color.copy(hull);
    }, (x, y, z) => 1 + 0.22 * Math.max(0, x * 0.7 + y * 0.7) ** 3 + 0.2 * Math.max(0, -x * 0.6 + z * 0.8) ** 3 + 0.18 * Math.max(0, y * 0.5 - z * 0.85) ** 3);
  const petal = srgb('#FFFFFF');
  b.grid(high ? 5 : 4, high ? 3 : 2, (u, v, out) => {
    // A closed, slightly cupped oval: v round the rim's two faces.
    const a = u * Math.PI * 2;
    const t = v * Math.PI;
    const r = Math.sin(t);
    out.set(Math.cos(a) * r * 0.36, Math.cos(t) * 0.05 + (Math.cos(a) ** 2 * 0.1 + (Math.sin(a) * r) ** 2 * 0.04) * r, Math.sin(a) * r * 0.62);
  }, (_u, _v, _p, _n, i) => paint(i, petal, SURF.petal, 1, 0.8, 1), (_v, out) => out.set(0, 0.02, 0));
  return finish(b);
}
