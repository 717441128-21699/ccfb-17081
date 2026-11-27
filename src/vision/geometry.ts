import type { Point2, Point3 } from '../types.ts';

export type { Point2, Point3 };

export const TWO_PI = Math.PI * 2;

/** 绕 y 轴旋转（视角 0 -> 90°） */
export function rotateY(p: Point3, angleRad: number): Point3 {
  if (angleRad === 0) return { ...p };
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: p.x * c + p.z * s,
    y: p.y,
    z: -p.x * s + p.z * c,
  };
}

/** 透视投影（沿 z 轴），mm -> 像素 */
export function project(p: Point3, centerMm: Point3, pxPerMm: number, imageCenter: Point2): Point2 {
  return {
    x: imageCenter.x + (p.x - centerMm.x) * pxPerMm,
    y: imageCenter.y + (p.y - centerMm.y) * pxPerMm,
  };
}

export function dist2(a: Point2, b: Point2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function dist(a: Point2, b: Point2): number {
  return Math.sqrt(dist2(a, b));
}

/** 相对中心的极角（弧度，0..2π，数学方向） */
export function polarAngle(p: Point2, center: Point2): number {
  let a = Math.atan2(p.y - center.y, p.x - center.x);
  if (a < 0) a += TWO_PI;
  return a;
}

/** 两个角度的最小有符号差（-π..π） */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

/** 环向上两个角的最短距离（0..π） */
export function angleDistance(a: number, b: number): number {
  return Math.abs(angleDiff(a, b));
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

export function stddev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (xs.length - 1));
}

/** 中位数 */
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** 线性插值 */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
