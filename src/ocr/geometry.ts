export type Point = [number, number];

/** A rotated rectangle. `angle` is the direction of the long side, in radians, within (-90°, 90°]. */
export interface TextBox {
  cx: number;
  cy: number;
  long: number;
  short: number;
  angle: number;
}

export function convexHull(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Point, a: Point, b: Point) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Smallest rotated rectangle around the points. */
export function minAreaBox(points: Point[]): TextBox {
  const hull = convexHull(points);
  let best: TextBox | undefined;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i]!;
    const [bx, by] = hull[(i + 1) % hull.length]!;
    const angle = Math.atan2(by - ay, bx - ax);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [x, y] of hull) {
      const u = x * cos + y * sin;
      const v = -x * sin + y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const w = maxU - minU + 1;
    const h = maxV - minV + 1;
    if (w * h < bestArea) {
      bestArea = w * h;
      const u = (minU + maxU) / 2;
      const v = (minV + maxV) / 2;
      best = {
        cx: u * cos - v * sin,
        cy: u * sin + v * cos,
        long: Math.max(w, h),
        short: Math.min(w, h),
        angle: normalizeAngle(w >= h ? angle : angle + Math.PI / 2),
      };
    }
  }
  return best ?? { cx: points[0]![0], cy: points[0]![1], long: 1, short: 1, angle: 0 };
}

export function normalizeAngle(a: number): number {
  while (a > Math.PI / 2) a -= Math.PI;
  while (a <= -Math.PI / 2) a += Math.PI;
  return a;
}

export const isUpright = (b: TextBox) => Math.abs(b.angle) > Math.PI / 4;

/**
 * Groups pieces of text that sit on the same spine: they run in the same
 * direction, line up along that direction, and are not far apart.
 * Returns groups of indices, each in reading order along the text.
 */
export function groupByLine(boxes: TextBox[]): number[][] {
  const parent = boxes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (isUpright(a) !== isUpright(b)) continue;
      const ref = a.long >= b.long ? a : b;
      const other = ref === a ? b : a;
      const turn = Math.abs(normalizeAngle(a.angle - b.angle));
      // A short piece of text has an unreliable angle, so only compare clear ones.
      if (turn > 0.2 && other.long > other.short * 3) continue;
      const cos = Math.cos(ref.angle);
      const sin = Math.sin(ref.angle);
      const dx = other.cx - ref.cx;
      const dy = other.cy - ref.cy;
      const along = Math.abs(dx * cos + dy * sin);
      const across = Math.abs(-dx * sin + dy * cos);
      const gap = along - (a.long + b.long) / 2;
      if (across < Math.min(a.short, b.short) * 0.5 + 2 && gap < Math.min(ref.long, ref.short * 5)) {
        parent[find(i)] = find(j);
      }
    }
  }
  const groups = new Map<number, number[]>();
  boxes.forEach((_, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), i]);
  });
  return [...groups.values()].map((g) =>
    g.sort((i, j) => {
      const a = boxes[i]!;
      const b = boxes[j]!;
      return isUpright(a) ? a.cy - b.cy : a.cx - b.cx;
    }),
  );
}
