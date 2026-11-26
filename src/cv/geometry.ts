// 二维/三维几何小工具

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const TAU = Math.PI * 2;

export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.sqrt(dist2(ax, ay, bx, by));
}

/** 角度差归一化到 [-PI, PI] */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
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

export function sd(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (xs.length - 1));
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 代数圆拟合（Kasa 法），返回圆心半径；点数不足返回 null */
export function fitCircle(pts: Vec2[]): { cx: number; cy: number; r: number; residual: number } | null {
  const n = pts.length;
  if (n < 6) return null;
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  const mx = sx / n;
  const my = sy / n;
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suz = 0;
  let svz = 0;
  for (const p of pts) {
    const u = p.x - mx;
    const v = p.y - my;
    const z = u * u + v * v;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    suz += u * z;
    svz += v * z;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const cu = (suz * svv - suv * svz) / det / 2;
  const cv = (suu * svz - suv * suz) / det / 2;
  const cx = mx + cu;
  const cy = my + cv;
  const r = Math.sqrt(cu * cu + cv * cv + (suu + svv) / n);
  let resid = 0;
  for (const p of pts) resid += Math.abs(dist(p.x, p.y, cx, cy) - r);
  return { cx, cy, r, residual: resid / n };
}

/** 球坐标 -> 笛卡尔（弹体坐标系，z 轴向上） */
export function sphToCart(r: number, theta: number, phi: number): Vec3 {
  const st = Math.sin(theta);
  return {
    x: r * st * Math.cos(phi),
    y: r * Math.cos(theta),
    z: r * st * Math.sin(phi),
  };
}

/** 绕 y 轴旋转（双视角 B 的 90° 转动） */
export function rotateY(v: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: c * v.x + s * v.z, y: v.y, z: -s * v.x + c * v.z };
}
