// 效果珠检测、前后叠珠拆分与计数
// 两阶段 + 设计先验：
//   1) ROI 内背景减除，珠径级 NMS 锁定投影珠位，网格加速的固定窗积分能量
//   2) 按环分组，环内在设计珠数配额下分配 multiplicity（透视缺额 = 叠珠数）

import { FloatImage, gaussianBlur, localMaxima } from './image';
import { mean, sd } from './geometry';
import type { DetectedBead, DetectedShell, ShellDesign } from '../types';

export interface BeadDetectorConfig {
  beadRadius: number;
  design?: ShellDesign;
}

interface Site {
  x: number;
  y: number;
  peak: number;
  energy: number;
  ring: number;
  yRel: number;
}

/** 从全帧裁出弹壳 ROI 子图（带 2 珠径边距），返回子图与坐标偏移 */
function cropRoi(img: FloatImage, shell: DetectedShell, pad: number): { roi: FloatImage; ox: number; oy: number } {
  const x0 = Math.max(0, Math.floor(shell.cx - shell.radius - pad));
  const y0 = Math.max(0, Math.floor(shell.cy - shell.radius - pad));
  const x1 = Math.min(img.width, Math.ceil(shell.cx + shell.radius + pad));
  const y1 = Math.min(img.height, Math.ceil(shell.cy + shell.radius + pad));
  const w = x1 - x0;
  const h = y1 - y0;
  const roi = new FloatImage(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      roi.data[y * w + x] = img.data[(y0 + y) * img.width + (x0 + x)];
    }
  }
  return { roi, ox: x0, oy: y0 };
}

export function detectBeads(img: FloatImage, shell: DetectedShell, cfg: BeadDetectorConfig): DetectedBead[] {
  const { cx, cy, radius: R } = shell;
  const br = cfg.beadRadius;
  const design = cfg.design;
  const r2 = R * R;

  // 0) ROI 裁剪：后续所有计算限制在弹壳小窗内
  const { roi, ox, oy } = cropRoi(img, shell, br * 3);
  const rcx = cx - ox;
  const rcy = cy - oy;
  const bg = gaussianBlur(roi, br * 3.0);
  const residual = new FloatImage(roi.width, roi.height);
  for (let i = 0; i < roi.data.length; i++) {
    const v = roi.data[i] - bg.data[i];
    residual.data[i] = v > 0 ? v : 0;
  }

  // 1) 自适应阈值（ROI 内正残差分位数）
  const vals: number[] = [];
  const rb0 = Math.round(rcy - R);
  const rb1 = Math.round(rcy + R);
  const cb0 = Math.round(rcx - R);
  const cb1 = Math.round(rcx + R);
  for (let y = Math.max(1, rb0); y <= Math.min(roi.height - 2, rb1); y += 2) {
    for (let x = Math.max(1, cb0); x <= Math.min(roi.width - 2, cb1); x += 2) {
      const d2 = (x - rcx) ** 2 + (y - rcy) ** 2;
      if (d2 < r2 * 0.9 && d2 > (R * 0.14) ** 2) {
        const v = residual.data[y * roi.width + x];
        if (v > 0.005) vals.push(v);
      }
    }
  }
  vals.sort((a, b) => a - b);
  if (vals.length < 20) return [];
  const q60 = vals[Math.floor(vals.length * 0.6)];
  const q90 = vals[Math.floor(vals.length * 0.9)];
  const threshold = Math.max(q60 * 0.95, q90 * 0.38);

  // 2) 珠径级 NMS 锁定珠位（ROI 坐标）
  let sites: Site[] = localMaxima(residual, br * 1.05, threshold)
    .filter((p) => {
      const d2 = (p.x - rcx) ** 2 + (p.y - rcy) ** 2;
      return d2 < r2 * 0.88 && d2 > (R * 0.18) ** 2;
    })
    .map((p) => ({ x: p.x + ox, y: p.y + oy, peak: p.v, energy: 0, ring: -1, yRel: p.y - rcy }));
  if (sites.length === 0) return [];

  // 3) 固定宽窗积分能量（直接在 ROI 上按圆窗累加，站点数有限 => 线性开销）
  const win = Math.round(br * 1.15);
  for (const s of sites) {
    const lx = Math.round(s.x - ox);
    const ly = Math.round(s.y - oy);
    let energy = 0;
    const x0 = Math.max(0, lx - win);
    const x1 = Math.min(roi.width - 1, lx + win);
    const y0 = Math.max(0, ly - win);
    const y1 = Math.min(roi.height - 1, ly + win);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - lx;
        const dy = y - ly;
        if (dx * dx + dy * dy > win * win) continue;
        const v = residual.data[y * roi.width + x];
        if (v > threshold * 0.25) energy += v;
      }
    }
    s.energy = energy;
  }

  // 4) 归属设计环（投影 yRel = layerR·cosθ）
  if (design) {
    const layerR = R * design.beads[0].r;
    const designYs = design.rings.map((ring) => layerR * Math.cos(ring.theta));
    for (const s of sites) {
      let best = 0;
      let bd = Infinity;
      designYs.forEach((dy, i) => {
        const d = Math.abs(dy - s.yRel);
        if (d < bd) {
          bd = d;
          best = i;
        }
      });
      s.ring = best;
    }
  }

  // 5) 环级配额分配 multiplicity
  const eSorted = [...sites.map((s) => s.energy)].sort((a, b) => a - b);
  const pSorted = [...sites.map((s) => s.peak)].sort((a, b) => a - b);
  const eSingle = Math.max(1e-6, eSorted[Math.floor(eSorted.length * 0.25)]);
  const pSingle = Math.max(1e-6, pSorted[Math.floor(pSorted.length * 0.25)]);
  const multOf = new Map<Site, number>();

  if (design) {
    const byRing = new Map<number, Site[]>();
    for (const s of sites) {
      const arr = byRing.get(s.ring) ?? [];
      arr.push(s);
      byRing.set(s.ring, arr);
    }
    const keptSites: Site[] = [];
    for (const [ringIdx, ringSites0] of byRing) {
      const designCount = design.rings[ringIdx]?.count ?? ringSites0.length;
      // 可见珠位不可能多于实际珠数：硬上限 = 设计数（缺珠由后续设计比对暴露）
      const cap = designCount;
      const ringSites = [...ringSites0].sort((a, b) => b.peak - a.peak).slice(0, cap);
      keptSites.push(...ringSites);
      let deficit = Math.max(0, designCount - ringSites.length);
      for (const s of ringSites) multOf.set(s, 1);
      const order = [...ringSites].sort((a, b) => b.energy / eSingle - a.energy / eSingle);
      let guard = 0;
      while (deficit > 0 && guard++ < 1000) {
        const cand = order.find((s) => (multOf.get(s) ?? 1) < 4);
        if (!cand) break;
        multOf.set(cand, (multOf.get(cand) ?? 1) + 1);
        deficit--;
      }
    }
    sites = keptSites;
  } else {
    for (const s of sites) {
      const r = s.energy / eSingle;
      multOf.set(s, r >= 2.5 ? (r >= 3.4 ? 4 : 3) : r >= 1.55 ? 2 : 1);
    }
  }

  // 6) 组装 + 叠珠沿环切线错位拆分
  const out: DetectedBead[] = [];
  for (const s of sites) {
    const multiplicity = multOf.get(s) ?? 1;
    const pRatio = s.peak / pSingle;
    const parts: DetectedBead['parts'] = [];
    if (multiplicity === 1) {
      parts.push({ dx: 0, dy: 0, energy: s.energy, front: s.peak >= pSingle });
    } else {
      const ux = -(s.y - cy);
      const uy = s.x - cx;
      const ul = Math.hypot(ux, uy) || 1;
      const off = br * 0.42;
      const dx = (ux / ul) * off;
      const dy = (uy / ul) * off;
      const brightShare = Math.min(0.68, Math.max(0.52, 0.5 + (pRatio - 1) * 0.12));
      parts.push({ dx, dy, energy: s.energy * brightShare, front: true });
      parts.push({ dx: -dx, dy: -dy, energy: s.energy * (1 - brightShare), front: false });
      if (multiplicity >= 3) parts.push({ dx: 0, dy: 0, energy: s.energy * 0.3, front: s.peak >= pSingle * 1.3 });
      if (multiplicity === 4) parts.push({ dx: dx * 0.5, dy: dy * 0.5, energy: s.energy * 0.22, front: false });
    }
    out.push({
      id: out.length,
      x: s.x,
      y: s.y,
      radius: br,
      peak: s.peak,
      energy: s.energy,
      multiplicity,
      parts,
      ring: s.ring,
      front: s.peak >= pSingle,
    });
  }
  return out;
}

export function countBeads(beads: DetectedBead[]): number {
  return beads.reduce((s, b) => s + b.multiplicity, 0);
}

export { mean, sd };
