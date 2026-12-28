export interface TouchState {
  stick: { active: boolean; ox: number; oy: number; x: number; y: number };
  jump: boolean;
  whack: boolean;
}

export function createTouchState(): TouchState {
  return { stick: { active: false, ox: 0, oy: 0, x: 0, y: 0 }, jump: false, whack: false };
}

export function updateStick(state: TouchState, x: number, y: number): void {
  const stick = state.stick;
  const dx = x - stick.ox;
  const dy = y - stick.oy;
  const distance = Math.hypot(dx, dy);
  const limited = Math.min(distance, 56);
  const magnitude = Math.max(0, (limited / 56 - 0.18) / 0.82);
  if (distance === 0 || magnitude === 0) {
    stick.x = 0;
    stick.y = 0;
    return;
  }
  stick.x = (dx / distance) * magnitude;
  stick.y = (-dy / distance) * magnitude;
}
