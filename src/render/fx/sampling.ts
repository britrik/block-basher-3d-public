export type PathSampleWriter = (x: number, y: number, z: number, age: number) => void;

/** Samples a rendered path at a fixed rate, independent of the display refresh rate. */
export class FixedRatePathSampler {
  private readonly step: number;
  private debt = 0;
  private x = 0;
  private y = 0;
  private z = 0;
  private active = false;

  constructor(rate = 60, private readonly maxSegment = 10) {
    this.step = 1 / rate;
  }

  reset(): void {
    this.active = false;
    this.debt = 0;
  }

  start(x: number, y: number, z: number, write: PathSampleWriter): void {
    this.x = x;
    this.y = y;
    this.z = z;
    this.active = true;
    this.debt = 0;
    write(x, y, z, 0);
  }

  /** Interpolates fixed-rate samples through this frame. A discontinuity starts a new path. */
  advance(
    x: number, y: number, z: number, dt: number, write: PathSampleWriter,
    discontinuity?: () => void,
  ): void {
    if (!this.active) {
      this.start(x, y, z, write);
      return;
    }
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const dx = x - this.x, dy = y - this.y, dz = z - this.z;
    if (dx * dx + dy * dy + dz * dz > this.maxSegment * this.maxSegment) {
      discontinuity?.();
      this.start(x, y, z, write);
      return;
    }

    const total = this.debt + dt;
    const count = Math.floor((total + 1e-10) / this.step);
    const first = this.step - this.debt;
    for (let i = 0; i < count; i += 1) {
      const offset = first + i * this.step;
      const t = Math.min(1, Math.max(0, offset / dt));
      write(this.x + dx * t, this.y + dy * t, this.z + dz * t, Math.max(0, dt - offset));
    }
    this.debt = total - count * this.step;
    if (this.debt < 1e-10) this.debt = 0;
    this.x = x;
    this.y = y;
    this.z = z;
  }
}
