export interface ClockAdvance {
  steps: number;
  alpha: number;
}

export class FixedClock {
  private accumulator = 0;
  private frozen = 0;
  private readonly result: ClockAdvance = { steps: 0, alpha: 0 };

  constructor(
    readonly step = 1 / 60,
    readonly maxSteps = 5,
  ) {}

  freeze(seconds: number): void {
    if (Number.isFinite(seconds) && seconds > 0) {
      this.frozen = Math.max(this.frozen, seconds);
    }
  }

  advance(realDt: number): ClockAdvance {
    let remaining = Number.isFinite(realDt) && realDt > 0 ? realDt : 0;
    if (this.frozen > 0) {
      const consumed = Math.min(this.frozen, remaining);
      this.frozen -= consumed;
      remaining -= consumed;
      if (this.frozen > 1e-12) {
        this.result.steps = 0;
        this.result.alpha = this.accumulator / this.step;
        return this.result;
      }
      this.frozen = 0;
    }

    this.accumulator += remaining;
    const availableSteps = Math.floor(this.accumulator / this.step);
    const steps = Math.min(availableSteps, this.maxSteps);
    if (availableSteps > this.maxSteps) {
      this.accumulator = 0;
    } else {
      this.accumulator -= steps * this.step;
    }
    this.result.steps = steps;
    this.result.alpha = this.accumulator / this.step;
    return this.result;
  }

  reset(): void {
    this.accumulator = 0;
    this.frozen = 0;
    this.result.steps = 0;
    this.result.alpha = 0;
  }
}
