import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three';
import type { Vec3 } from '../sim/types';
import type { Tier } from './view';
import { SUN_DIRECTION } from './world/palette';

const SHADOW_BOX = 45;
const SUN_DISTANCE = 90;
const MAX_BUFFER_PIXELS = 2_000_000;
export const SKY_COLOUR = '#9CC8FF';

export interface Stage {
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly sun: DirectionalLight;
  readonly hemisphere: HemisphereLight;
  readonly fog: Fog;
  readonly tier: Tier;
  setTier(tier: Tier): void;
  /** CSS size of the canvas and the adaptive resolution scale (0.5..1). */
  resize(width: number, height: number, scale: number, devicePixelRatio?: number): void;
  /** Centres the shadow box on the player, snapped to whole shadow texels so edges do not crawl. */
  followShadow(centre: Vec3): void;
  render(): void;
  dispose(): void;
}

export interface StageOptions {
  tier: Tier;
  isTouch: boolean;
  devicePixelRatio: number;
}

/** Throws when WebGL is unavailable; the caller shows the friendly fallback. */
export function createStage(canvas: HTMLCanvasElement, options: StageOptions): Stage {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  // PCFSoftShadowMap was removed in three r188; PCF with a sampling radius is its soft successor.
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const fog = new Fog(new Color(SKY_COLOUR), 90, 420);
  scene.fog = fog;
  scene.background = new Color(SKY_COLOUR);

  const camera = new PerspectiveCamera(60, 1, 0.1, 900);

  const hemisphere = new HemisphereLight('#9CC8FF', '#8FB36A', 1.1);
  scene.add(hemisphere);

  const sun = new DirectionalLight('#FFE3B0', 3);
  sun.castShadow = true;
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -SHADOW_BOX / 2;
  shadowCamera.right = SHADOW_BOX / 2;
  shadowCamera.top = SHADOW_BOX / 2;
  shadowCamera.bottom = -SHADOW_BOX / 2;
  shadowCamera.near = 1;
  shadowCamera.far = SUN_DISTANCE * 2;
  shadowCamera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  scene.add(sun.target);

  // Light-space basis for texel snapping, fixed because the sun never moves. The world bakes its
  // terrain shadows and draws the sun along the same direction.
  const [sx, sy, sz] = SUN_DIRECTION;
  // right = sun x worldUp, normalised; up = right x sun.
  let rx = -sz;
  let rz = sx;
  const rightLength = Math.hypot(rx, rz);
  rx /= rightLength;
  rz /= rightLength;
  const ux = -rz * sy;
  const uy = rz * sx - rx * sz;
  const uz = rx * sy;

  let tier: Tier = options.tier;
  let cssWidth = 1;
  let cssHeight = 1;
  let scale = 1;
  let devicePixelRatio = options.devicePixelRatio || 1;

  const applyTier = (): void => {
    const size = tier === 'high' ? 2048 : 1024;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    sun.shadow.radius = tier === 'high' ? 2.5 : 1.5;
  };
  applyTier();

  const applySize = (): void => {
    const base = Math.min(devicePixelRatio, options.isTouch ? 1.5 : 2);
    let ratio = base * scale;
    const pixels = cssWidth * cssHeight * ratio * ratio;
    if (pixels > MAX_BUFFER_PIXELS) ratio = Math.sqrt(MAX_BUFFER_PIXELS / (cssWidth * cssHeight));
    renderer.setPixelRatio(ratio);
    renderer.setSize(cssWidth, cssHeight, false);
    camera.aspect = cssWidth / cssHeight;
    camera.updateProjectionMatrix();
  };

  return {
    renderer,
    scene,
    camera,
    sun,
    hemisphere,
    fog,
    get tier(): Tier { return tier; },
    setTier(next: Tier): void {
      if (next === tier) return;
      tier = next;
      applyTier();
    },
    resize(width: number, height: number, nextScale: number, nextDevicePixelRatio = devicePixelRatio): void {
      cssWidth = Math.max(1, Math.floor(width));
      cssHeight = Math.max(1, Math.floor(height));
      scale = Math.min(1, Math.max(0.5, nextScale));
      devicePixelRatio = Number.isFinite(nextDevicePixelRatio) && nextDevicePixelRatio > 0 ? nextDevicePixelRatio : 1;
      applySize();
    },
    followShadow(centre: Vec3): void {
      const texel = SHADOW_BOX / sun.shadow.mapSize.x;
      const alongRight = Math.round((centre.x * rx + centre.z * rz) / texel) * texel;
      const alongUp = Math.round((centre.x * ux + centre.y * uy + centre.z * uz) / texel) * texel;
      const alongSun = centre.x * sx + centre.y * sy + centre.z * sz;
      const cx = rx * alongRight + ux * alongUp + sx * alongSun;
      const cy = uy * alongUp + sy * alongSun;
      const cz = rz * alongRight + uz * alongUp + sz * alongSun;
      sun.target.position.set(cx, cy, cz);
      sun.position.set(cx + sx * SUN_DISTANCE, cy + sy * SUN_DISTANCE, cz + sz * SUN_DISTANCE);
      sun.target.updateMatrixWorld();
    },
    render(): void {
      renderer.render(scene, camera);
    },
    dispose(): void {
      renderer.dispose();
    },
  };
}
