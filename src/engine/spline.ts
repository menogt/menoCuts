/** Monotone cubic through keys of [when, ...values]: continuous speed, and it never overshoots a key */
export function spline(keys: number[][], at: number): number[] {
  const last = keys.length - 1;
  if (at <= keys[0][0]) return keys[0].slice(1);
  if (at >= keys[last][0]) return keys[last].slice(1);
  const slope = (n: number, c: number) => (keys[n + 1][c] - keys[n][c]) / (keys[n + 1][0] - keys[n][0] || 1);
  const tangent = (n: number, c: number) => {
    if (n === 0) return slope(0, c);
    if (n === last) return slope(n - 1, c);
    const a = slope(n - 1, c);
    const b = slope(n, c);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  const i = keys.findIndex((_, n) => at <= keys[n + 1][0]);
  const h = keys[i + 1][0] - keys[i][0] || 1;
  const t = (at - keys[i][0]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return keys[i].slice(1).map((_, k) => {
    const c = k + 1;
    return (2 * t3 - 3 * t2 + 1) * keys[i][c] + (t3 - 2 * t2 + t) * h * tangent(i, c) + (3 * t2 - 2 * t3) * keys[i + 1][c] + (t3 - t2) * h * tangent(i + 1, c);
  });
}
