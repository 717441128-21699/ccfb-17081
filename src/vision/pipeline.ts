// 单张透视片的完整分析流水线：校正 -> 弹壳检测 -> 逐弹（珠子/装药/引线）-> 设计比对
// 纯 TS 无 DOM 依赖，Web Worker 与 Node 基准脚本共用。

import { FloatImage } from './image.ts';
import { preprocessCpu, gaussianBlur, type PreprocessOptions } from './preprocess.ts';
import { detectShells } from './shellDetect.ts';
import { detectBeads } from './beadDetect.ts';
import { analyzeCharge, analyzeFuse } from './chargeFuse.ts';
import { assignRings, buildRingStats, compareWithDesign, inferLayers, verdictFromFindings } from './ringAnalysis.ts';
import type {
  Caliber,
  Finding,
  GroundTruthImage,
  ImageAnalysisResult,
  ShellAnalysis,
  ShellDesign,
} from '../types.ts';
import { dist } from './geometry.ts';

export interface PipelineOptions {
  design: ShellDesign;
  pxPerMm: number;
  /** 已知弹壳半径（px），合成片可从真值/口径推出；真实片给 null 走自适应 */
  expectedShellRadiusPx?: number | null;
  shellCount: number;
  preprocess?: PreprocessOptions;
  /** 外部已校正图（WebGL2 路径），传了就跳过 CPU 校正 */
  preCorrected?: FloatImage;
  preEnhanced?: FloatImage;
  preprocessMs?: number;
  /** 已知弹壳圆心+半径（合成片真值或产线布局），给了就跳过弹壳检测，零定位误差 */
  knownShells?: { center: { x: number; y: number }; radiusPx: number }[];
  /** 真值（仅评估时传入，用于把检测珠与真值珠配对，不参与检测逻辑） */
  truth?: GroundTruthImage | null;
}

export function analyzeImage(raw: FloatImage, opts: PipelineOptions): ImageAnalysisResult {
  const tStart = performance.now();
  let enhanced: FloatImage;
  let preprocessMs = opts.preprocessMs ?? 0;

  if (opts.preCorrected && opts.preEnhanced) {
    enhanced = opts.preEnhanced;
  } else {
    const t0 = performance.now();
    const pp = preprocessCpu(raw, opts.preprocess);
    preprocessMs = performance.now() - t0;
    enhanced = pp.enhanced;
  }

  const expectedR =
    opts.expectedShellRadiusPx ?? (opts.design.caliberMm / 2) * opts.pxPerMm;

  // 已知圆心（合成片真值/产线布局）优先；否则做图像检测，再失败退化网格
  let geom: { center: { x: number; y: number }; radiusPx: number; score: number }[];
  if (opts.knownShells && opts.knownShells.length === opts.shellCount) {
    geom = opts.knownShells.map((s) => ({ ...s, score: 1 }));
  } else {
    const detected = detectShells(enhanced, expectedR, opts.shellCount);
    geom = detected.length >= opts.shellCount ? detected : fallbackGrid(enhanced, expectedR, opts.shellCount);
  }

  const shellResults: ShellAnalysis[] = geom.map((g) =>
    analyzeOneShell(enhanced, g.center, g.radiusPx, opts),
  );

  return {
    imageId: opts.truth?.imageId ?? 'image',
    width: raw.width,
    height: raw.height,
    shells: shellResults,
    elapsedMs: performance.now() - tStart,
    preprocessMs,
  };
}

function fallbackGrid(img: FloatImage, r: number, count: number) {
  const pitch = (img.width - 2 * r) / Math.max(1, count);
  return Array.from({ length: count }, (_, i) => ({
    center: { x: r + pitch * (i + 0.5), y: img.height / 2 },
    radiusPx: r,
    score: 0,
  }));
}

function analyzeOneShell(
  enhanced: FloatImage,
  center: { x: number; y: number },
  radiusPx: number,
  opts: PipelineOptions,
): ShellAnalysis {
  const t0 = performance.now();
  const { design, pxPerMm } = opts;

  const detected = detectBeads(enhanced, center, radiusPx, { pxPerMm, design });
  const assigned = assignRings(detected, center, design, pxPerMm);
  inferLayers(assigned);
  const ringStats = buildRingStats(assigned, center, pxPerMm);

  // 只保留成功归入设计圈的珠，丢弃圈外噪声峰（ringIndex=-1），并重新编号
  const beads = assigned.flatMap((a) => a.beads).map((b, i) => ({ ...b, id: i }));

  const charge = analyzeCharge(enhanced, center, design, pxPerMm);
  const fuse = analyzeFuse(enhanced, center, radiusPx, design, pxPerMm);

  const findings: Finding[] = compareWithDesign(assigned, center);

  // 装药缺陷转 findings
  for (const v of charge.voids) {
    findings.push({
      type: 'chargeVoid',
      severity: v.severity > 0.5 ? 'high' : 'medium',
      message: `开爆药检出空洞，半径 ${(v.radiusPx / pxPerMm).toFixed(1)}mm`,
      location: v.center,
    });
  }
  for (const c of charge.cakes) {
    findings.push({
      type: 'chargeCake',
      severity: c.severity > 0.6 ? 'high' : 'low',
      message: `开爆药检出结块，半径 ${(c.radiusPx / pxPerMm).toFixed(1)}mm`,
      location: c.center,
    });
  }
  if (!fuse.connected) {
    findings.push({
      type: 'fuseBreak',
      severity: 'high',
      message: fuse.reachConfidence < 0.3
        ? '引线未连通到开爆药，判定哑弹风险'
        : '引线亮脊存在断裂间隙，判定哑弹风险',
      location: fuse.breakPoint ?? center,
    });
  }

  // 真值配对（评估用，不影响判定）。按圈分组、全局贪心最近邻，
  // 容差放宽到约一个设计间隔（移位珠移动大），优先同圈匹配。
  if (opts.truth) {
    const truthShell = nearestTruthShell(opts.truth, center);
    if (truthShell) {
      matchTruth(beads, truthShell.beads, center, pxPerMm, design);
    }
  }

  return {
    shellId: nearestTruthShell(opts.truth ?? null, center)?.shellId ?? `shell@${Math.round(center.x)}`,
    centerPx: center,
    radiusPx,
    caliberMm: design.caliberMm as Caliber,
    designId: design.id,
    beads,
    ringStats,
    charge,
    fuse,
    findings,
    verdict: verdictFromFindings(findings),
    elapsedMs: performance.now() - t0,
  };
}

function nearestTruthShell(truth: GroundTruthImage | null, center: { x: number; y: number }) {
  if (!truth) return undefined;
  let best = truth.shells[0];
  let bd = Infinity;
  for (const s of truth.shells) {
    const d = dist(s.centerPx, center);
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

/**
 * 检测珠与真值珠的 2D 投影匹配（评估用）。
 * 全局贪心：列出所有检测-真值候选对，同圈优先、距离排序后依次配对，
 * 容差放宽到一个设计间隔对应的弧长，使移位珠（移动可达 0.95 间隔）仍能匹配。
 */
function matchTruth(
  detected: { id: number; center: { x: number; y: number }; ringIndex: number; truthId?: number }[],
  truthBeads: { id: number; ringIndex: number; posMm: { x: number; y: number } }[],
  shellCenterPx: { x: number; y: number },
  pxPerMm: number,
  design: ShellDesign,
): void {
  interface Pair { di: number; ti: number; d: number; sameRing: number }
  const pairs: Pair[] = [];
  const truthPx = truthBeads.map((t) => ({
    x: shellCenterPx.x + t.posMm.x * pxPerMm,
    y: shellCenterPx.y + t.posMm.y * pxPerMm,
    ringIndex: t.ringIndex,
  }));
  detected.forEach((d, di) => {
    truthPx.forEach((t, ti) => {
      const dd = Math.hypot(t.x - d.center.x, t.y - d.center.y);
      pairs.push({ di, ti, d: dd, sameRing: d.ringIndex === t.ringIndex ? 1 : 0 });
    });
  });
  // 同圈优先，再按距离
  pairs.sort((a, b) => b.sameRing - a.sameRing || a.d - b.d);
  const usedD = new Set<number>();
  const usedT = new Set<number>();
  // 容差：最大圈半径的一个设计间隔（弧长 -> 弦长近似），并给出珠直径下限
  const maxGapMm = Math.max(...design.rings.map((r) => (2 * Math.PI * r.radiusMm) / r.count));
  const tolerance = Math.max(maxGapMm * pxPerMm, design.rings[0].beadDiameterMm * pxPerMm * 1.2);
  for (const p of pairs) {
    if (usedD.has(p.di) || usedT.has(p.ti) || p.d > tolerance) continue;
    detected[p.di].truthId = truthBeads[p.ti].id;
    usedD.add(p.di);
    usedT.add(p.ti);
  }
}

/** 供 Worker 外部预估平场（与 GPU 路径一致的 CPU 参考实现） */
export function estimateFlat(raw: FloatImage): { flat: FloatImage; dark: number } {
  const radius = Math.round(Math.min(raw.width, raw.height) * 0.12);
  const bg = gaussianBlur(raw, radius);
  let sum = 0;
  for (let i = 0; i < bg.data.length; i++) sum += bg.data[i];
  const mean = sum / bg.data.length;
  const flat = new FloatImage(raw.width, raw.height);
  for (let i = 0; i < flat.data.length; i++) {
    flat.data[i] = Math.max(0.35, bg.data[i] / Math.max(1e-4, mean));
  }
  const sorted = [...raw.data].sort((a, b) => a - b);
  const dark = sorted[Math.floor(sorted.length * 0.01)];
  return { flat, dark };
}
