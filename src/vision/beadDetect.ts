// 效果珠检测与叠珠拆分（按圈 ROI 处理，复杂度与珠子数线性相关）
//
// 透视模型下，前后层珠子重叠表现为：一个连通域里含多个局部极大、积分质量成倍增加。
// 拆分依据（题目要求"按珠子的大小和亮度把叠着的拆开"）：
//   1) 单珠标称质量 m1 由孤立斑点中位数标定；
//   2) 每个连通域的实例数 n = round(mass / m1)，局部极大只作位置锚点、不作数量上限；
//   3) 以局部极大 + 环带几何补点确定各实例中心，高斯模板做受限邻域分配重算质心/质量；
//   4) 设计环带上做弱珠补漏。

import { FloatImage } from './image.ts';
import { connectedComponents, type Blob } from './morph.ts';
import { dist, type Point2 } from './geometry.ts';
import type { DetectedBead, RingSpec, ShellDesign } from '../types.ts';

export interface BeadDetectOptions {
  pxPerMm: number;
  design: ShellDesign;
  thresholdK?: number;
}

interface RawInstance {
  center: Point2;
  diameterPx: number;
  peak: number;
  mass: number;
  circularity: number;
  ringIndex: number;
}

function circularity(blob: Blob): number {
  const bboxW = blob.maxX - blob.minX + 1;
  const bboxH = blob.maxY - blob.minY + 1;
  const fill = blob.area / (bboxW * bboxH);
  return Math.min(1, fill / (Math.PI / 4));
}

/** 取以 (cx,cy) 为中心、半径 r 的 ROI 子图（全黑越界安全），返回局部坐标像素 */
function roiMask(
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
): { x0: number; y0: number; rw: number; rh: number; mask: Uint8Array } {
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  const mask = new Uint8Array(rw * rh);
  for (let ly = 0; ly < rh; ly++) {
    for (let lx = 0; lx < rw; lx++) {
      const gx = x0 + lx, gy = y0 + ly;
      const d2 = (gx - cx) ** 2 + (gy - cy) ** 2;
      if (d2 <= r * r) mask[ly * rw + lx] = 1;
    }
  }
  return { x0, y0, rw, rh, mask };
}

export function detectBeads(
  enhanced: FloatImage,
  shellCenter: Point2,
  shellRadiusPx: number,
  opts: BeadDetectOptions,
): DetectedBead[] {
  const { width: w, height: h } = enhanced;
  const k = opts.thresholdK ?? 2.0;
  const beadRadiusPx = (opts.design.rings[0].beadDiameterMm / 2) * opts.pxPerMm;

  const allInstances: RawInstance[] = [];

  // —— 整弹 ROI 只建一次子图；先求各圈环带阈值的最小值，在最低阈值上做一次连通域，
  //    既保证弱珠不被高阈值漏掉，又避免逐圈重复连通域（关键性能优化）。——
  const shellInteriorR = shellRadiusPx * 0.95;
  const shellRoi = roiMask(w, h, shellCenter.x, shellCenter.y, shellInteriorR);
  const shellThr = madThresholdRoi(enhanced, shellRoi, k);
  const nominalArea = Math.PI * beadRadiusPx * beadRadiusPx;

  // 各圈环带掩膜与独立阈值
  const bandR = beadRadiusPx * 2.6;
  const ringInfo = opts.design.rings.map((ring) => {
    const rPx = ring.radiusMm * opts.pxPerMm;
    const bandMask = new Uint8Array(shellRoi.rw * shellRoi.rh);
    for (let ly = 0; ly < shellRoi.rh; ly++) {
      for (let lx = 0; lx < shellRoi.rw; lx++) {
        if (!shellRoi.mask[ly * shellRoi.rw + lx]) continue;
        const gx = shellRoi.x0 + lx, gy = shellRoi.y0 + ly;
        const d = Math.hypot(gx - shellCenter.x, gy - shellCenter.y);
        if (Math.abs(d - rPx) <= bandR) bandMask[ly * shellRoi.rw + lx] = 1;
      }
    }
    // 环带阈值直接复用整弹自适应阈值，避免每圈对整个 ROI 重复扫描求分位数（性能热点）
    const ringThr = shellThr;
    return { ring, rPx, bandMask, ringThr };
  });
  // 连通域在整弹阈值上做一次；该阈值与各圈阈值接近，既保留弱珠又避免低阈值跨珠粘连
  const blobThr = shellThr;
  const allBlobs: Blob[] = [];
  collectBlobsAt(enhanced, shellRoi, blobThr, (b) => allBlobs.push(b));

  // 整弹局部极大（一次扫描，供各圈 blob 取中心锚点与 m1 标定）。
  // 间距 NMS 用完整珠半径，保证同一颗珠只留一个峰。
  const allPeaks = findPeaksInRoi(
    enhanced, shellRoi, shellRoi.mask, blobThr,
    Math.max(1, Math.round(beadRadiusPx)),
  );

  // 标定单珠质量 m1。
  // 大口径下珠子普遍粘连、没有孤立连通域，因此优先用高斯斑理论模型：
  // 单珠质量 = 峰值 × 2πσ²（σ=珠半径/2，与渲染器一致）。峰值取环带局部峰的中位数，鲁棒抗粘连。
  const sigma = beadRadiusPx / 2;
  let m1: number;
  if (allPeaks.length >= 3) {
    const peakVals = allPeaks.map((p) => p.v).sort((a, b) => a - b);
    const medianPeak = peakVals[Math.floor(peakVals.length / 2)];
    m1 = medianPeak * 2 * Math.PI * sigma * sigma;
  } else {
    // 回退：孤立斑质量中位数，再回退到理论估计
    const unitBlobs = allBlobs
      .filter((b) => b.area > nominalArea * 0.3 && b.area < nominalArea * 1.5 && circularity(b) > 0.6)
      .map((b) => b.mass)
      .sort((a, b) => a - b);
    m1 = unitBlobs.length
      ? unitBlobs[Math.floor(unitBlobs.length / 2)]
      : expectedUnitMass(enhanced, shellRoi, shellThr, beadRadiusPx);
  }

  // —— 逐圈检测 ——
  // 主路径（峰驱动）：环带内每个局部极大即一颗珠的中心，亚像素质心用小邻域加权求。
  // 这对大口径珠斑大面积粘连的情形稳健——粘连 blob 里仍有多个可分的峰。
  // 辅路径（blob 拆分）：仅处理没有明显峰、靠质量倍数才能发现的重叠珠。
  for (const info of ringInfo) {
    const { ring, rPx, ringThr, bandMask } = info;
    const ringPeaks = allPeaks.filter(
      (p) => Math.abs(Math.hypot(p.x - shellCenter.x, p.y - shellCenter.y) - rPx) <= bandR,
    );

    // 主路径：峰 -> 珠实例
    for (const peak of ringPeaks) {
      if (peak.v < ringThr * 0.9) continue;
      const inst = peakToInstance(enhanced, peak, shellRoi, bandMask, beadRadiusPx, m1, ring.ringIndex);
      if (inst) allInstances.push(inst);
    }

    // 辅路径：blob 质量倍数补漏（峰被完全淹没的重叠），但跳过已被峰覆盖的 blob
    const ringBlobs = allBlobs.filter(
      (b) =>
        Math.abs(Math.hypot(b.cx - shellCenter.x, b.cy - shellCenter.y) - rPx) <= bandR * 1.4 &&
        b.peak >= ringThr * 0.92,
    );
    for (const blob of ringBlobs) {
      const blobPeaks = ringPeaks.filter(
        (p) =>
          p.x >= shellRoi.x0 + blob.minX && p.x <= shellRoi.x0 + blob.maxX &&
          p.y >= shellRoi.y0 + blob.minY && p.y <= shellRoi.y0 + blob.maxY,
      );
      const nMass = Math.max(1, Math.round(blob.mass / m1));
      // 该 blob 内峰已覆盖的珠数足够，则不再靠质量补，避免重复
      if (blobPeaks.length >= nMass) continue;
      const n = Math.max(1, Math.min(nMass - blobPeaks.length, 40));
      const centers = resolveCenters(blob, shellRoi, blobPeaks, n + blobPeaks.length, shellCenter, rPx, beadRadiusPx)
        .slice(blobPeaks.length);
      splitBlob(enhanced, blob, shellRoi, centers, beadRadiusPx, m1, ring.ringIndex, allInstances, bandMask);
    }

    // 弱珠补漏：环带设计角度附近找未覆盖的峰
    recoverRing(enhanced, shellCenter, ring, opts.pxPerMm, ringThr, allInstances, beadRadiusPx);
  }

  // 重复抑制 + 编号（同一颗珠的多个峰/补漏实例按珠半径合并，保留质量最大者）
  const merged = suppressDuplicates(allInstances, beadRadiusPx * 1.15);
  return merged.map((m, i) => ({
    id: i,
    center: m.center,
    diameterPx: m.diameterPx,
    peak: m.peak,
    mass: m.mass,
    circularity: m.circularity,
    ringIndex: m.ringIndex,
    layer: 'unknown',
  }));
}

/** 局部峰 -> 珠实例：在珠半径邻域内（限本圈环带）做灰度加权质心与质量 */
function peakToInstance(
  img: FloatImage,
  peak: { x: number; y: number; v: number },
  roi: { x0: number; y0: number; rw: number; rh: number },
  bandMask: Uint8Array,
  beadRadiusPx: number,
  m1: number,
  ringIndex: number,
): RawInstance | null {
  const { width: w, data } = img;
  const R = Math.ceil(beadRadiusPx);
  let sx = 0, sy = 0, mass = 0, peakV = 0;
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > R * R) continue;
      const gx = peak.x + dx, gy = peak.y + dy;
      const lx = gx - roi.x0, ly = gy - roi.y0;
      if (lx < 0 || ly < 0 || lx >= roi.rw || ly >= roi.rh) continue;
      if (!bandMask[ly * roi.rw + lx]) continue;
      const v = data[gy * w + gx];
      mass += v; sx += gx * v; sy += gy * v;
      if (v > peakV) peakV = v;
    }
  }
  if (mass < m1 * 0.25) return null;
  return {
    center: { x: mass ? sx / mass : peak.x, y: mass ? sy / mass : peak.y },
    diameterPx: beadRadiusPx * 2,
    peak: peakV,
    mass,
    circularity: 0.9,
    ringIndex,
  };
}

function expectedUnitMass(img: FloatImage, roi: { x0: number; y0: number; rw: number; rh: number; mask: Uint8Array }, thr: number, beadRadiusPx: number): number {
  let sum = 0, n = 0;
  for (let ly = 0; ly < roi.rh; ly++) {
    for (let lx = 0; lx < roi.rw; lx++) {
      if (!roi.mask[ly * roi.rw + lx]) continue;
      const v = img.data[(roi.y0 + ly) * img.width + (roi.x0 + lx)] - thr;
      if (v > 0) { sum += v; n++; }
    }
  }
  const sigma = beadRadiusPx / 2;
  const theoretical = 0.5 * 2 * Math.PI * sigma * sigma;
  return n > 0 ? Math.max(theoretical, sum / Math.max(1, n / 20)) : theoretical;
}

function madThresholdRoi(
  img: FloatImage,
  roi: { x0: number; y0: number; rw: number; rh: number; mask: Uint8Array },
  k: number,
): number {
  // 抽样分位数，避免对整个 ROI（大口径数十万元素）做全排序
  const vals: number[] = [];
  let total = 0;
  for (let ly = 0; ly < roi.rh; ly++) {
    for (let lx = 0; lx < roi.rw; lx++) {
      if (roi.mask[ly * roi.rw + lx]) total++;
    }
  }
  const step = Math.max(1, Math.floor(total / 4000));
  let seen = 0;
  for (let ly = 0; ly < roi.rh; ly++) {
    for (let lx = 0; lx < roi.rw; lx++) {
      if (!roi.mask[ly * roi.rw + lx]) continue;
      if (seen % step === 0) vals.push(img.data[(roi.y0 + ly) * img.width + (roi.x0 + lx)]);
      seen++;
    }
  }
  if (vals.length === 0) return Infinity;
  vals.sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)];
  const devs = vals.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = devs[Math.floor(devs.length / 2)] || 1e-6;
  return med + k * 1.4826 * mad;
}

function findPeaksInRoi(
  img: FloatImage,
  roi: { x0: number; y0: number; rw: number; rh: number; mask: Uint8Array },
  bandMask: Uint8Array,
  minVal: number,
  r: number,
): { x: number; y: number; v: number }[] {
  // 3×3 非极大抑制找候选峰，再按珠半径做间距 NMS：
  // 粘连亮区里噪声会产生大量紧邻的局部极大，同一珠半径内只保留最强的一个。
  const { width: w, data } = img;
  const candidates: { x: number; y: number; v: number }[] = [];
  for (let ly = 1; ly < roi.rh - 1; ly++) {
    for (let lx = 1; lx < roi.rw - 1; lx++) {
      if (!bandMask[ly * roi.rw + lx]) continue;
      const gx = roi.x0 + lx, gy = roi.y0 + ly;
      const i = gy * w + gx;
      const v = data[i];
      if (v < minVal) continue;
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (data[(gy + dy) * w + (gx + dx)] > v + 1e-9) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) candidates.push({ x: gx, y: gy, v });
    }
  }
  // 间距 NMS：强度降序，用空间网格做近邻查询（O(n)），避免对 kept 线性扫描的 O(n²)
  const minSep = Math.max(2.5, r * 1.35);
  const minSep2 = minSep * minSep;
  candidates.sort((a, b) => b.v - a.v);
  const cell = minSep;
  const grid = new Map<number, { x: number; y: number }[]>();
  const keyOf = (cx: number, cy: number) => cx * 73856093 ^ cy * 19349663;
  const kept: { x: number; y: number; v: number }[] = [];
  for (const c of candidates) {
    const ccx = Math.floor(c.x / cell), ccy = Math.floor(c.y / cell);
    let tooClose = false;
    for (let dy = -1; dy <= 1 && !tooClose; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = grid.get(keyOf(ccx + dx, ccy + dy));
        if (!bucket) continue;
        for (const k of bucket) {
          const ddx = c.x - k.x, ddy = c.y - k.y;
          if (ddx * ddx + ddy * ddy < minSep2) { tooClose = true; break; }
        }
      }
    }
    if (!tooClose) {
      kept.push(c);
      const key = keyOf(ccx, ccy);
      const bucket = grid.get(key);
      if (bucket) bucket.push(c);
      else grid.set(key, [c]);
    }
  }
  return kept;
}

function collectBlobsAt(
  img: FloatImage,
  roi: { x0: number; y0: number; rw: number; rh: number; mask: Uint8Array },
  thr: number,
  cb: (blob: Blob) => void,
): void {
  const sub = new FloatImage(roi.rw, roi.rh);
  const mask = new Uint8Array(roi.rw * roi.rh);
  for (let ly = 0; ly < roi.rh; ly++) {
    for (let lx = 0; lx < roi.rw; lx++) {
      const gi = (roi.y0 + ly) * img.width + (roi.x0 + lx);
      const v = img.data[gi];
      sub.data[ly * roi.rw + lx] = v;
      mask[ly * roi.rw + lx] = roi.mask[ly * roi.rw + lx] && v >= thr ? 1 : 0;
    }
  }
  const blobs = connectedComponents(mask, roi.rw, roi.rh, sub.data);
  for (const b of blobs) {
    // 平移到全局坐标
    const global: Blob = {
      ...b,
      cx: b.cx + roi.x0,
      cy: b.cy + roi.y0,
      minX: b.minX + roi.x0,
      maxX: b.maxX + roi.x0,
      minY: b.minY + roi.y0,
      maxY: b.maxY + roi.y0,
      pixels: b.pixels, // 局部索引，splitBlob 内配合 roi 使用
    };
    cb(global);
  }
}

/** 质量倍数 > 峰数时，沿环向在峰之间补中心 */
function resolveCenters(
  blob: Blob,
  roi: { x0: number; y0: number; rw: number; rh: number },
  peaks: { x: number; y: number; v: number }[],
  n: number,
  shellCenter: Point2,
  rPx: number,
  beadRadiusPx: number,
): Point2[] {
  void roi;
  if (n === 1) return [{ x: blob.cx, y: blob.cy }];
  const centers = peaks.slice(0, n).map((p) => ({ x: p.x, y: p.y }));
  const baseAng = Math.atan2(blob.cy - shellCenter.y, blob.cx - shellCenter.x);
  let guard = 0;
  while (centers.length < n && guard++ < n + 2) {
    const a = baseAng + (centers.length * Math.PI * 2) / n;
    centers.push({
      x: shellCenter.x + rPx * Math.cos(a) + Math.cos(a) * beadRadiusPx * 0.5,
      y: shellCenter.y + rPx * Math.sin(a) + Math.sin(a) * beadRadiusPx * 0.5,
    });
  }
  return centers;
}

function splitBlob(
  img: FloatImage,
  blob: Blob,
  roi: { x0: number; y0: number; rw: number; rh: number },
  centers: Point2[],
  beadRadiusPx: number,
  m1: number,
  ringIndex: number,
  out: RawInstance[],
  bandMask?: Uint8Array,
): void {
  const { width: w, data } = img;
  const sigma = beadRadiusPx / 2;
  const acc = centers.map(() => ({ sx: 0, sy: 0, mass: 0, peak: 0 }));
  for (const pi of blob.pixels) {
    const lx = pi % roi.rw;
    const ly = (pi / roi.rw) | 0;
    // 跨圈 blob：只统计落在本圈环带内的像素
    if (bandMask && !bandMask[ly * roi.rw + lx]) continue;
    const gx = roi.x0 + lx, gy = roi.y0 + ly;
    const v = data[gy * w + gx];
    let ws = 0;
    const weights = centers.map((c) => {
      const d2 = (gx - c.x) ** 2 + (gy - c.y) ** 2;
      const wgt = Math.exp(-d2 / (2 * sigma * sigma));
      ws += wgt;
      return wgt;
    });
    for (let j = 0; j < centers.length; j++) {
      const share = v * (weights[j] / Math.max(1e-9, ws));
      acc[j].sx += gx * share;
      acc[j].sy += gy * share;
      acc[j].mass += share;
      if (v > acc[j].peak) acc[j].peak = v;
    }
  }
  for (let j = 0; j < centers.length; j++) {
    const a = acc[j];
    if (a.mass < m1 * 0.3) continue;
    out.push({
      center: { x: a.mass > 0 ? a.sx / a.mass : centers[j].x, y: a.mass > 0 ? a.sy / a.mass : centers[j].y },
      diameterPx: beadRadiusPx * 2,
      peak: a.peak,
      mass: a.mass,
      circularity: circularity(blob),
      ringIndex,
    });
  }
}

function recoverRing(
  img: FloatImage,
  shellCenter: Point2,
  ring: RingSpec,
  pxPerMm: number,
  thr: number,
  found: RawInstance[],
  beadRadiusPx: number,
): void {
  const { width: w, data } = img;
  const rPx = ring.radiusMm * pxPerMm;
  const steps = ring.count * 2; // 2 倍过采样即可覆盖每个设计槽位，控制大口径下的采样开销
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const x = Math.round(shellCenter.x + rPx * Math.cos(a));
    const y = Math.round(shellCenter.y + rPx * Math.sin(a));
    if (x < 1 || y < 1 || x >= w - 1 || y >= img.height - 1) continue;
    const v = data[y * w + x];
    if (v < thr * 0.9) continue;
    let isPeak = true;
    for (let dy = -1; dy <= 1 && isPeak; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (data[(y + dy) * w + (x + dx)] > v + 1e-9) {
          isPeak = false;
          break;
        }
      }
    }
    if (!isPeak) continue;
    if (found.some((f) => f.ringIndex === ring.ringIndex && dist(f.center, { x, y }) < beadRadiusPx * 1.4)) continue;
    let mass = 0, peak = 0, sx = 0, sy = 0;
    const R = Math.ceil(beadRadiusPx * 1.5);
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        if (dx * dx + dy * dy > R * R) continue;
        const vv = data[(y + dy) * w + (x + dx)];
        if (vv < thr * 0.7) continue;
        mass += vv; sx += (x + dx) * vv; sy += (y + dy) * vv;
        if (vv > peak) peak = vv;
      }
    }
    found.push({
      center: { x: mass ? sx / mass : x, y: mass ? sy / mass : y },
      diameterPx: beadRadiusPx * 2,
      peak,
      mass,
      circularity: 0.8,
      ringIndex: ring.ringIndex,
    });
  }
}

function suppressDuplicates(instances: RawInstance[], minSep: number): RawInstance[] {
  const sorted = [...instances].sort((a, b) => b.mass - a.mass);
  const out: RawInstance[] = [];
  for (const inst of sorted) {
    if (out.every((m) => dist(m.center, inst.center) >= minSep)) out.push(inst);
  }
  return out;
}
