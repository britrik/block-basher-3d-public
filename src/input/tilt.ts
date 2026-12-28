import { tiltToSteer, type TiltNeutral } from './tiltMath';

interface OrientationEventWithPermission extends DeviceOrientationEvent { }
interface DeviceOrientationConstructor {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

export class TiltInput {
  private enabled = false;
  private beta = 0;
  private gamma = 0;
  private targetX = 0;
  private smoothX = 0;
  private neutral: TiltNeutral = { beta: 0, gamma: 0 };
  private calibratingUntil = 0;
  private betaSum = 0;
  private gammaSum = 0;
  private samples = 0;

  constructor(private readonly windowLike: Window) {
    windowLike.addEventListener('deviceorientation', this.orientation as EventListener);
    windowLike.addEventListener('orientationchange', this.rotation);
    windowLike.screen.orientation?.addEventListener?.('change', this.rotation);
  }

  async set(on: boolean): Promise<boolean> {
    this.enabled = false;
    this.smoothX = 0;
    if (!on) return false;
    const constructor = (this.windowLike as unknown as { DeviceOrientationEvent?: DeviceOrientationConstructor }).DeviceOrientationEvent;
    if (constructor?.requestPermission) {
      try { if (await constructor.requestPermission() !== 'granted') return false; } catch { return false; }
    }
    this.enabled = true;
    this.recalibrate();
    return true;
  }

  recalibrate(): void {
    this.calibratingUntil = performance.now() + 300;
    this.betaSum = 0;
    this.gammaSum = 0;
    this.samples = 0;
  }

  sample(dt: number): number {
    if (!this.enabled) return 0;
    this.smoothX += (this.targetX - this.smoothX) * (1 - Math.exp(-dt / 0.1));
    return this.smoothX;
  }

  clear(): void { this.smoothX = 0; this.targetX = 0; }
  dispose(): void {
    this.windowLike.removeEventListener('deviceorientation', this.orientation as EventListener);
    this.windowLike.removeEventListener('orientationchange', this.rotation);
    this.windowLike.screen.orientation?.removeEventListener?.('change', this.rotation);
  }

  private rotation = (): void => {
    if (!this.enabled) return;
    this.clear();
    this.recalibrate();
  };

  private orientation = (event: DeviceOrientationEvent): void => {
    if (!this.enabled || event.beta === null || event.gamma === null) return;
    this.beta = event.beta;
    this.gamma = event.gamma;
    const now = performance.now();
    if (now < this.calibratingUntil) {
      this.betaSum += this.beta;
      this.gammaSum += this.gamma;
      this.samples += 1;
      return;
    }
    if (this.samples > 0) {
      this.neutral = { beta: this.betaSum / this.samples, gamma: this.gammaSum / this.samples };
      this.samples = 0;
    }
    const angle = this.windowLike.screen.orientation?.angle ?? (this.windowLike as unknown as { orientation?: number }).orientation ?? 0;
    const raw = tiltToSteer(this.beta, this.gamma, angle, this.neutral).x;
    const magnitude = Math.abs(raw);
    this.targetX = magnitude <= 3 ? 0 : Math.sign(raw) * Math.min(1, (magnitude - 3) / 15);
  };
}
