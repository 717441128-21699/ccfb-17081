// 开爆药密度分析（空洞/结块）与引信连通性分析

import { FloatImage, gaussianBlur } from './image';
import { dist } from './geometry';
import type { ChargeAnalysis, DetectedShell, FuseAnalysis } from '../types';

export function analyzeCharge(img: FloatImage, shell: DetectedShell, chargeRadius: number): ChargeAnalysis {
  const cx0 = Math.round(shell.cx);
  const cy0 = Math.round(shell.cy);
  const r = chargeRadius;

  // ROI 裁剪：留足一个药半径的边距，保证平滑后的采样圆完整落在 ROI 内
  const pad = Math.ceil(r * 1.2);
  const x0 = Math.max(0, Math.floor(cx0 - r - pad));
  const y0 = Math.max(0, Math.floor(cy0 - r - pad));
  const x1 = Math.min(img.width - 1, Math.ceil(cx0 + r + pad));
  const y1 = Math.min(img.height - 1, Math.ceil(cy0 + r + pad));
  const rw = Math.round(x1 - x0);
  const rh = Math.round(y1 - y0);
  const roiData = new Float32Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const sx = x0 + x;
      const sy = y0 + y;
      if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
      roiData[y * rw + x] = img.data[sy * img.width + sx];
    }
  }
  const roi = new FloatImage(rw, rh, roiData);
  const rcx = cx0 - x0;
  const rcy = cy0 - y0;
  const smooth = gaussianBlur(roi, r * 0.18);

  // 稳健背景统计：药团圆内所有像素的中位数与 MAD（不受空洞/结块拉偏）
  const samples: number[] = [];
  const statR2 = (r * 0.92) ** 2;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const dx = x - rcx;
      const dy = y - rcy;
      if (dx * dx + dy * dy <= statR2) samples.push(smooth.data[y * rw + x]);
    }
  }
  samples.sort((a, b) => a - b);
  const med = samples[Math.floor(samples.length / 2)] ?? 0;
  const mad = (samples[Math.floor(samples.length * 0.75)] ?? med) - med;
  const sigma = mad * 1.4826 || 0.02;

  const voids: ChargeAnalysis['voids'] = [];
  const cakes: ChargeAnalysis['cakes'] = [];

  // 网格扫描找异常区，z 分数阈值 ±1.6（合成缺陷幅度约 2~4σ）
  const step = Math.max(2, Math.floor(r * 0.1));
  const r2 = (r * 0.82) ** 2;
  const seenV = new Set<number>();
  const seenC = new Set<number>();
  for (let y = rcy - r * 0.82; y <= rcy + r * 0.82; y += step) {
    for (let x = rcx - r * 0.82; x <= rcx + r * 0.82; x += step) {
      const dx = x - rcx;
      const dy = y - rcy;
      if (dx * dx + dy * dy > r2) continue;
      const ix = Math.round(x);
      const iy = Math.round(y);
      if (ix < 0 || iy < 0 || ix >= rw || iy >= rh) continue;
      const v = smooth.data[iy * rw + ix];
      const z = (v - med) / sigma;
      const key = Math.round(x / step) * 10000 + Math.round(y / step);
      if (z < -1.6 && !seenV.has(key)) {
        const blobR = Math.max(r * 0.13, Math.min(r * 0.32, r * 0.15 * Math.abs(z) / 2));
        voids.push({ x: x + x0, y: y + y0, r: blobR, severity: Math.min(1, Math.abs(z) / 4) });
        seenV.add(key);
      } else if (z > 1.6 && !seenC.has(key)) {
        const blobR = Math.max(r * 0.12, Math.min(r * 0.28, r * 0.13 * z / 2));
        cakes.push({ x: x + x0, y: y + y0, r: blobR, severity: Math.min(1, z / 4) });
        seenC.add(key);
      }
    }
  }

  // 合并过近的同类异常
  const merge = <T extends { x: number; y: number; r: number; severity: number }>(arr: T[]): T[] => {
    const out: T[] = [];
    for (const b of arr) {
      const near = out.find((o) => dist(o.x, o.y, b.x, b.y) < (o.r + b.r) * 0.8);
      if (near) {
        near.x = (near.x + b.x) / 2;
        near.y = (near.y + b.y) / 2;
        near.r = Math.max(near.r, b.r);
        near.severity = Math.max(near.severity, b.severity);
      } else {
        out.push({ ...b });
      }
    }
    return out;
  };

  return {
    cx: shell.cx,
    cy: shell.cy,
    radius: r,
    densityMean: med,
    voids: merge(voids),
    cakes: merge(cakes),
  };
}

/**
 * 引信连通性：沿弹心竖直通道（下缘 -> 开爆药）做亮通路追踪。
 * 断裂处通道灰度掉到局部背景水平，用逐行剖面最小亮度 + 间隙长度判定。
 */
export function analyzeFuse(
  img: FloatImage,
  shell: DetectedShell,
  chargeRadius: number,
  tubeWidth: number,
): FuseAnalysis {
  const cx = Math.round(shell.cx);
  const cy = Math.round(shell.cy);
  const yStart = cy + Math.round(chargeRadius * 0.9);
  const yEnd = Math.min(img.height - 1, cy + Math.round(shell.radius * 0.97));
  const halfW = Math.max(2, Math.round(tubeWidth * 0.9));

  // 通道外两侧背景参考（每行采样）
  const profile: { y: number; v: number; bg: number }[] = [];
  for (let y = yStart; y <= yEnd; y++) {
    let s = 0;
    let n = 0;
    for (let x = cx - halfW; x <= cx + halfW; x++) {
      if (x < 0 || x >= img.width) continue;
      s += img.get(x, y);
      n++;
    }
    let bg = 0;
    let bn = 0;
    const sampleSide = (x0: number, x1: number) => {
      for (let x = Math.max(0, x0); x <= Math.min(img.width - 1, x1); x++) {
        bg += img.get(x, y);
        bn++;
      }
    };
    sampleSide(cx - halfW * 4, cx - halfW * 2);
    sampleSide(cx + halfW * 2, cx + halfW * 4);
    profile.push({ y, v: n ? s / n : 0, bg: bn ? bg / bn : 0 });
  }

  if (profile.length < 4) {
    return { connected: false, path: [], confidence: 0.3 };
  }

  // 亮通道裕度 = 通道亮度 - 背景；完整引信应为持续高裕度，断口处跌向 0
  const margins = profile.map((p) => p.v - p.bg);
  const goodSorted = margins.filter((m) => m > 0.02).sort((a, b) => a - b);
  // 用上四分位作为“正常引信段”裕度，抗断口拉低
  const normalMargin = goodSorted.length
    ? goodSorted[Math.floor(goodSorted.length * 0.75)]
    : Math.max(0.05, Math.max(...margins) * 0.6);
  const gapThreshold = normalMargin * 0.4;

  // 断口 = 裕度显著低于正常段的连续行；记录最长一段
  // 两层判据：宽断口（持续多行）或窄而深的断口（1~2 行内跌到 30% 以下，常见于细引信）
  const deepThresh = normalMargin * 0.45;
  let maxGap = 0;
  let gapRun = 0;
  let deepDip = false;
  let gapAt: { x: number; y: number } | undefined;
  for (let i = 0; i < profile.length; i++) {
    if (margins[i] < gapThreshold) {
      gapRun++;
      if (gapRun > maxGap) {
        maxGap = gapRun;
        gapAt = { x: cx, y: profile[i].y };
      }
    } else {
      gapRun = 0;
    }
    if (margins[i] < deepThresh && margins[i] < normalMargin - 0.08) {
      // 排除引信两端天然变暗：要求断口上下都存在正常亮段
      const hasAbove = margins.slice(0, i).some((m) => m > normalMargin * 0.6);
      const hasBelow = margins.slice(i + 1).some((m) => m > normalMargin * 0.6);
      if (hasAbove && hasBelow) {
        deepDip = true;
        gapAt = gapAt ?? { x: cx, y: profile[i].y };
      }
    }
  }

  // 正常引信的上下两段都应足够亮；若整根偏暗说明引信缺失，同样判断
  const upperThird = margins.slice(0, Math.max(1, Math.floor(margins.length / 3)));
  const lowerThird = margins.slice(Math.floor((margins.length * 2) / 3));
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  const dimFuse = Math.min(avg(upperThird), avg(lowerThird)) < normalMargin * 0.45;

  // 宽断口超 0.9 管宽，或出现夹在两亮段之间的深跌，均判定断裂
  const gapLimitPx = Math.max(3, tubeWidth * 0.9);
  const connected = maxGap < gapLimitPx && !deepDip && !dimFuse;
  const path = profile.map((p) => ({ x: cx, y: p.y }));
  const confidence = Math.max(
    0.5,
    Math.min(
      0.99,
      connected ? 0.92 - maxGap / (gapLimitPx * 2) : 0.62 + Math.min(0.36, maxGap / (gapLimitPx * 3)),
    ),
  );

  return { connected, path, gapAt: connected ? undefined : gapAt, confidence };
}
