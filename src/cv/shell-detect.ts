// 球形弹壳检测：阈值连通域提供候选中心 + 径向剖面最外亮边精确定位 + 圆拟合
// 透视片内部有珠环/引信等亮结构，径向扫描只取每条线上“最外侧”的显著亮边，
// 避免圆心被内层亮环吸走。

import { FloatImage, connectedComponents, otsuThreshold } from './image';
import { fitCircle, dist, type Vec2 } from './geometry';
import type { DetectedShell } from '../types';

export function detectShells(img: FloatImage, expectedCount = 20, radiusHint?: number): DetectedShell[] {
  const { width: w, height: h } = img;
  const cell = Math.sqrt((w * h) / expectedCount);
  const rGuess = radiusHint ?? cell * 0.4;
  const t = otsuThreshold(img);

  // 1) 亮区连通域：弹壳（壳壁+珠层+引信）在投影上形成近似圆盘的大连通域
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < img.data.length; i++) mask[i] = img.data[i] > t * 0.92 ? 1 : 0;
  const comps = connectedComponents(mask, w, h);
  // 透视投影的圆盘内部大部分为空背景，连通域像素远小于 πr²，故按包围盒尺寸筛选
  const seeds = comps
    .filter((c) => {
      const bw = c.maxX - c.minX;
      const bh = c.maxY - c.minY;
      const aspect = bw / Math.max(1, bh);
      return (
        aspect > 0.6 &&
        aspect < 1.65 &&
        bw > rGuess * 1.1 &&
        bw < rGuess * 2.3 &&
        bh > rGuess * 1.1 &&
        bh < rGuess * 2.3 &&
        c.pixels > rGuess * rGuess * 0.12
      );
    })
    .slice(0, expectedCount * 2);

  const edgeThresh = Math.max(0.05, t * 0.2);
  const results: DetectedShell[] = [];

  // 2) 每个种子沿径向找最外亮边并拟合圆
  for (const seed of seeds) {
    const edgePts = radialEdgePoints(img, seed.cx, seed.cy, rGuess, edgeThresh);
    if (edgePts.length < 28) continue;
    let fit = fitCircle(edgePts);
    if (!fit) continue;
    for (let iter = 0; iter < 2; iter++) {
      const resid = edgePts.map((p) => Math.abs(dist(p.x, p.y, fit!.cx, fit!.cy) - fit!.r));
      resid.sort((a, b) => a - b);
      const cutoff = Math.max(2.5, resid[Math.floor(resid.length * 0.8)] * 1.5);
      const pts = edgePts.filter((p) => Math.abs(dist(p.x, p.y, fit!.cx, fit!.cy) - fit!.r) <= cutoff);
      if (pts.length < 24) break;
      const f2 = fitCircle(pts);
      if (f2) fit = f2;
    }
    if (fit.r < rGuess * 0.72 || fit.r > rGuess * 1.32) continue;
    const score = ringScore(img, fit.cx, fit.cy, fit.r);
    if (score < 0.4) continue;
    results.push({
      shellId: -1,
      cx: fit.cx,
      cy: fit.cy,
      radius: fit.r,
      confidence: Math.min(0.99, 0.55 + score * 0.4 + Math.max(0, 0.1 - fit.residual / fit.r)),
    });
  }

  // 3) 去重 + 顺序编号
  results.sort((a, b) => b.confidence - a.confidence);
  const kept: DetectedShell[] = [];
  for (const s of results) {
    if (kept.some((q) => dist(q.cx, q.cy, s.cx, s.cy) < s.radius * 0.65)) continue;
    kept.push(s);
    if (kept.length >= expectedCount) break;
  }
  kept.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  kept.forEach((s, i) => (s.shellId = i));
  return kept;
}

/** 从种子中心向各方向扫描，取最外侧显著正梯度位置作为壳壁边缘 */
function radialEdgePoints(img: FloatImage, cx0: number, cy0: number, rGuess: number, thresh: number): Vec2[] {
  const spokes = 96;
  const pts: Vec2[] = [];
  for (let k = 0; k < spokes; k++) {
    const a = (k / spokes) * Math.PI * 2;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    let outerEdge: number | null = null;
    let prev = img.sample(cx0 + ux * rGuess * 0.3, cy0 + uy * rGuess * 0.3);
    for (let r = rGuess * 0.35; r <= rGuess * 1.25; r += 1.5) {
      const v = img.sample(cx0 + ux * r, cy0 + uy * r);
      const grad = v - prev;
      if (grad > thresh) outerEdge = r;
      prev = v;
    }
    if (outerEdge !== null) {
      pts.push({ x: cx0 + ux * outerEdge, y: cy0 + uy * outerEdge });
    }
  }
  return pts;
}

function ringScore(img: FloatImage, cx: number, cy: number, r: number): number {
  const steps = Math.max(64, Math.round(r * 1.4));
  let hit = 0;
  for (let k = 0; k < steps; k++) {
    const a = (k / steps) * Math.PI * 2;
    const vOn = img.sample(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    const vOut = img.sample(cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5));
    if (vOn > vOut + 0.03) hit++;
  }
  return hit / steps;
}
