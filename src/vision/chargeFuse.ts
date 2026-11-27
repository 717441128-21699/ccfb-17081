// 开爆药区域分析：密度统计 + 空洞（低密度连通区）/结块（高密度团块）分割
// 引线分析：从壳壁入口到装药区的亮脊路径追踪，断裂判定

import { FloatImage } from './image.ts';
import { connectedComponents } from './morph.ts';
import { gaussianBlur } from './preprocess.ts';
import { dist, type Point2 } from './geometry.ts';
import type { ChargeAnalysis, FuseAnalysis, ShellDesign } from '../types.ts';

export function analyzeCharge(
  enhanced: FloatImage,
  shellCenter: Point2,
  design: ShellDesign,
  pxPerMm: number,
): ChargeAnalysis {
  const { width: w, height: h, data } = enhanced;
  const rPx = design.charge.radiusMm * pxPerMm;

  // 全部运算限定在装药 ROI 子图内（边长约 2r），避免在整图（可能上千万像素）上分配/扫描
  const x0 = Math.max(0, Math.floor(shellCenter.x - rPx));
  const y0 = Math.max(0, Math.floor(shellCenter.y - rPx));
  const x1 = Math.min(w - 1, Math.ceil(shellCenter.x + rPx));
  const y1 = Math.min(h - 1, Math.ceil(shellCenter.y + rPx));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  const localCenter = { x: shellCenter.x - x0, y: shellCenter.y - y0 };

  // 引线路廊（局部坐标），用于排除引线叠加
  const fusePathLocal = design.fuse.pathMm.map((p) => ({
    x: shellCenter.x + p.x * pxPerMm - x0,
    y: shellCenter.y + p.y * pxPerMm - y0,
  }));
  // 引线路廊加宽排除（引线边缘阴影是干净弹假空洞的主要来源）
  const fuseExcludeR = design.fuse.diameterMm * pxPerMm * 2.2;

  const roi = new FloatImage(rw, rh);
  const mask = new Uint8Array(rw * rh);
  const vals: number[] = [];
  // 核心区收缩到装药半径 0.86，避开软高斯边缘（边缘零值会造成假暗区），同时保留大部分真实缺陷
  const coreR2 = (rPx * 0.86) ** 2;
  for (let ly = 0; ly < rh; ly++) {
    for (let lx = 0; lx < rw; lx++) {
      const v = data[(y0 + ly) * w + (x0 + lx)];
      roi.data[ly * rw + lx] = v;
      const d2 = (lx - localCenter.x) ** 2 + (ly - localCenter.y) ** 2;
      if (d2 > coreR2) continue;
      if (distToPolyline({ x: lx, y: ly }, fusePathLocal) < fuseExcludeR) continue;
      mask[ly * rw + lx] = 1;
      vals.push(v);
    }
  }
  const mean = vals.reduce((s, v) => s + v, 0) / Math.max(1, vals.length);
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, vals.length));
  const sorted = [...vals].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];

  // top-hat 背景（高斯），只在小 ROI 上做
  // 背景核取装药半径的 0.28：小于结块/空洞（占装药 15~32%）的典型尺度，保留缺陷残差
  const kernelR = Math.max(2, Math.round(rPx * 0.28));
  const bg = gaussianBlur(roi, kernelR);
  const blackHat = new FloatImage(rw, rh);
  const topHat = new FloatImage(rw, rh);
  const bhVals: number[] = [];
  const thVals: number[] = [];
  for (let i = 0; i < roi.data.length; i++) {
    if (!mask[i]) continue;
    blackHat.data[i] = Math.max(0, bg.data[i] - roi.data[i]);
    topHat.data[i] = Math.max(0, roi.data[i] - bg.data[i]);
    bhVals.push(blackHat.data[i]);
    thVals.push(topHat.data[i]);
  }

  const bhSorted = [...bhVals].sort((a, b) => a - b);
  const bhMed = bhSorted[Math.floor(bhSorted.length / 2)];
  const bhMad = bhSorted.map((v) => Math.abs(v - bhMed)).sort((a, b) => a - b)[Math.floor(bhSorted.length / 2)] || 1e-6;
  // 空洞门槛：暗残差需同时超过 5×MAD 与装药亮度尺度的 30%
  const voidThr = Math.max(bhMed + 5.0 * 1.4826 * bhMad, med * 0.3);
  const voidMask = new Uint8Array(rw * rh);
  for (let i = 0; i < mask.length; i++) if (mask[i] && blackHat.data[i] > voidThr) voidMask[i] = 1;

  const thSorted = [...thVals].sort((a, b) => a - b);
  const thMed = thSorted[Math.floor(thSorted.length / 2)];
  const thMad = thSorted.map((v) => Math.abs(v - thMed)).sort((a, b) => a - b)[Math.floor(thSorted.length / 2)] || 1e-6;
  const cakeThr = Math.max(thMed + 5.0 * 1.4826 * thMad, med * 0.35);
  const cakeMask = new Uint8Array(rw * rh);
  for (let i = 0; i < mask.length; i++) if (mask[i] && topHat.data[i] > cakeThr) cakeMask[i] = 1;

  // 最小缺陷面积：对应装药半径 14% 的圆。噪声假洞半径约装药的 12%，真实缺陷 ≥15%，
  // 取 14% 分界，既滤假阳性又保留真实空洞/结块。
  const minDefectPx = Math.max(9, Math.PI * (rPx * 0.14) ** 2);
  // 连通域在子图上做，质心再加回全局偏移
  const toGlobal = (b: { cx: number; cy: number; area: number; peak: number }) => ({
    center: { x: b.cx + x0, y: b.cy + y0 },
    radiusPx: Math.sqrt(b.area / Math.PI),
    severity: clamp01(b.peak / Math.max(1e-6, med)),
  });
  const voids = connectedComponents(voidMask, rw, rh, blackHat.data)
    .filter((b) => b.area >= minDefectPx)
    .map(toGlobal);
  const cakes = connectedComponents(cakeMask, rw, rh, topHat.data)
    .filter((b) => b.area >= minDefectPx)
    .map(toGlobal);

  return {
    centerPx: shellCenter,
    radiusPx: rPx,
    meanDensity: mean,
    densityStd: sd,
    voids,
    cakes,
  };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** 点到折线段的最短距离 */
function distToPolyline(p: Point2, path: Point2[]): number {
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1e-9;
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = a.x + t * dx, py = a.y + t * dy;
    const d = Math.hypot(p.x - px, p.y - py);
    if (d < best) best = d;
  }
  return best;
}

/**
 * 引线连通性分析。
 * 思路：在设计入口 -> 装药中心的走廊内做亮脊采样，
 * 沿路径逐段检查亮度是否跌到背景水平；出现足够宽的深谷即判断裂。
 * 不依赖真值，仅用设计几何定义走廊。
 */
export function analyzeFuse(
  enhanced: FloatImage,
  shellCenter: Point2,
  _shellRadiusPx: number,
  design: ShellDesign,
  pxPerMm: number,
): FuseAnalysis {
  void _shellRadiusPx;
  const { width: w, height: h, data } = enhanced;
  // 设计路径投影到 2D（主视角，z 忽略）
  const pathPx = design.fuse.pathMm.map((p) => ({
    x: shellCenter.x + p.x * pxPerMm,
    y: shellCenter.y + p.y * pxPerMm,
  }));
  // 走廊宽度贴合引线自身：过宽会把附近效果珠的亮光采进来，填平断裂谷。
  // 取引线半径的 1.1 倍，横截面用均值（max 会被邻近亮点主导）。
  const corridorR = Math.max(1.5, (design.fuse.diameterMm / 2) * pxPerMm * 1.1);

  // 沿路径采样：每 1px 一步，取走廊横截面均值亮度
  const samples: { p: Point2; v: number }[] = [];
  for (let i = 0; i < pathPx.length - 1; i++) {
    const a = pathPx[i], b = pathPx[i + 1];
    const len = dist(a, b);
    const steps = Math.max(2, Math.ceil(len));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      let sum = 0, cnt = 0;
      const R = Math.ceil(corridorR);
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy > R * R) continue;
          const ix = Math.round(p.x + dx), iy = Math.round(p.y + dy);
          if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
          sum += data[iy * w + ix];
          cnt++;
        }
      }
      samples.push({ p, v: cnt ? sum / cnt : 0 });
    }
  }

  if (samples.length < 4) {
    return { pathPx, connected: false, reachConfidence: 0 };
  }

  // 双峰阈值（Otsu）：沿走廊采样的亮度天然分成"引线亮脊"与"背景"两群，
  // 不能用低百分位做基线——断裂谷本身会把基线拉低，导致合格引线全误报。
  // 相对落差判据：对每个采样点，取其前后窗口内的最高亮脊作参考，
  // 断裂谷是相对两侧亮脊的深 V（落差 > 55%），正常起伏落差小且不持续。
  // 不依赖全局百分位——多弹场景背景被装药/珠子抬高时依然成立。
  const vals = samples.map((s) => s.v);
  const win = Math.max(4, Math.round(design.fuse.diameterMm * pxPerMm * 1.5));
  const localRidge: number[] = new Array(vals.length);
  for (let i = 0; i < vals.length; i++) {
    let m = 0;
    for (let j = Math.max(0, i - win); j <= Math.min(vals.length - 1, i + win); j++) {
      if (vals[j] > m) m = vals[j];
    }
    localRidge[i] = m;
  }

  // 深谷：低于局部亮脊的 45%（即落差 > 55%）
  const gapLimitPx = design.fuse.diameterMm * pxPerMm * 1.1;
  let maxGap = 0;
  let gapStart: Point2 | undefined;
  let breakPoint: Point2 | undefined;
  let curGap = 0;
  for (let i = 0; i < samples.length; i++) {
    const isDeep = vals[i] < localRidge[i] * 0.45;
    if (isDeep) {
      if (curGap === 0) gapStart = samples[i].p;
      curGap++;
      if (curGap > maxGap) {
        maxGap = curGap;
        breakPoint = gapStart;
      }
    } else {
      curGap = 0;
    }
  }

  // 亮脊占比：采样点达到局部脊 80% 以上的比例
  const onRatio = vals.reduce((s, v, i) => s + (v >= localRidge[i] * 0.8 ? 1 : 0), 0) / vals.length;

  // 末端是否进入装药区
  const end = pathPx[pathPx.length - 1];
  const chargeR = design.charge.radiusMm * pxPerMm;
  const reaches = dist(end, shellCenter) <= chargeR * 1.1;
  const reachConfidence = reaches ? clamp01(onRatio * 1.2) : clamp01(onRatio * 0.3);
  const connected = maxGap < gapLimitPx && reaches && onRatio > 0.5;

  return {
    pathPx,
    connected,
    breakPoint: connected ? undefined : breakPoint,
    reachConfidence,
  };
}
