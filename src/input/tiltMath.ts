export interface TiltNeutral { beta: number; gamma: number }

/** Maps device orientation to screen-relative tilt. Positive x means steer right. */
export function tiltToSteer(
  beta: number,
  gamma: number,
  screenAngle: number,
  neutral: TiltNeutral,
): { x: number; y: number } {
  const angle = (screenAngle * Math.PI) / 180;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const x = gamma * cosine + beta * sine;
  const y = -gamma * sine + beta * cosine;
  const neutralX = neutral.gamma * cosine + neutral.beta * sine;
  const neutralY = -neutral.gamma * sine + neutral.beta * cosine;
  return { x: x - neutralX, y: y - neutralY };
}
