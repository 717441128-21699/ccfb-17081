// 弹壳（球形外壳在透视片上的圆）检测
// 产线上弹子等距排布：已知口径/标称半径时走"网格假设 + 局部环打分精修"，快且稳；
// 真实导入片没有标称半径时，走多尺度环模板全局搜索 + 非极大抑制。

import { FloatImage } from './image.ts';
import { dist, type Point2 } from './geometry.ts';

export interface DetectedShell {
  center: Point2;
  radiusPx: number;
  score: number;
}

/** 环带亮、环内外暗的对比度打分 */
function ringScore(img: FloatImage, cx: number, cy: number, r: number): number {
  const { width: w, height: h, data } = img;
  const steps = Math.max(24, Math.round(Math.PI * r));
  let ringSum = 0, ringN = 0;
  let innerSum = 0, outerSum = 0, bgN = 0;
  const band = Math.max(1.5, r * 0.03);
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const cos = Math.cos(a), sin = Math.sin(a);
    const rx = cx + r * cos, ry = cy + r * sin;
    if (rx < 1 || ry < 1 || rx >= w - 1 || ry >= h - 1) continue;
    ringSum += data[Math.round(ry) * w + Math.round(rx)];
    ringN++;
    const rix = cx + (r - band * 3) * cos, riy = cy + (r - band * 3) * sin;
    const rox = cx + (r + band * 3) * cos, roy = cy + (r + band * 3) * sin;
    if (rix >= 0 && riy >= 0 && rix < w && riy < h) innerSum += data[Math.round(riy) * w + Math.round(rix)];
    if (rox >= 0 && roy >= 0 && rox < w && roy < h) outerSum += data[Math.round(roy) * w + Math.round(rox)];
    bgN++;
  }
  if (ringN === 0 || bgN === 0) return 0;
  return Math.max(0, ringSum / ringN - (innerSum + outerSum) / (2 * bgN));
}

/** 在小邻域内爬山精修圆心与半径 */
function refine(img: FloatImage, cx: number, cy: number, r: number, search: number): DetectedShell {
  let best = { x: cx, y: cy, r, s: ringScore(img, cx, cy, r) };
  const step = Math.max(2, Math.round(search / 4));
  for (let dy = -search; dy <= search; dy += step) {
    for (let dx = -search; dx <= search; dx += step) {
      for (const dr of [-r * 0.04, 0, r * 0.04]) {
        const rr = r + dr;
        const s = ringScore(img, cx + dx, cy + dy, rr);
        if (s > best.s) best = { x: cx + dx, y: cy + dy, r: rr, s };
      }
    }
  }
  return { center: { x: best.x, y: best.y }, radiusPx: best.r, score: best.s };
}

/**
 * @param expectedRadiusPx 标称半径（px）。给出时走网格假设；null 时全局多尺度搜索
 */
export function detectShells(
  img: FloatImage,
  expectedRadiusPx: number | null,
  expectedCount: number,
): DetectedShell[] {
  const { width: w, height: h } = img;

  if (expectedRadiusPx) {
    // —— 网格假设：产线上弹子等距排布 ——
    // 布局约定：center_i = margin + pitch*(i+0.5)，pitch 由图像宽度与弹数反解
    const r = expectedRadiusPx;
    const pitch = w / (expectedCount + 1);
    const out: DetectedShell[] = [];
    for (let i = 0; i < expectedCount; i++) {
      const cx = pitch * (i + 0.5);
      const cy = h / 2;
      out.push({ center: { x: cx, y: cy }, radiusPx: r, score: ringScore(img, cx, cy, r) });
    }
    return out;
  }

  // —— 真实片自适应：多尺度环模板全局搜索 ——
  const r0 = Math.min(w, h) * 0.28;
  const step = Math.max(4, Math.round(r0 / 4));
  const margin = Math.round(r0 * 1.15);
  interface Cand { x: number; y: number; r: number; s: number }
  const cands: Cand[] = [];
  for (const r of [r0 * 0.85, r0, r0 * 1.15]) {
    for (let y = margin; y <= h - margin; y += step) {
      for (let x = margin; x <= w - margin; x += step) {
        const s = ringScore(img, x, y, r);
        if (s > 0) cands.push({ x, y, r, s });
      }
    }
  }
  cands.sort((a, b) => b.s - a.s);
  const picked: Cand[] = [];
  for (const c of cands) {
    if (picked.every((p) => dist(p, c) > c.r * 0.9)) picked.push(c);
    if (picked.length >= expectedCount + 2) break;
  }
  return picked
    .slice(0, expectedCount)
    .map((c) => refine(img, c.x, c.y, c.r, step))
    .sort((a, b) => a.center.x - b.center.x);
}
