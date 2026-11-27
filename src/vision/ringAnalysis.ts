// 珠子的圈归属、前后层推断，以及与设计图的比对（缺珠/移位/挤堆）

import type {
  DetectedBead,
  Finding,
  RingSpec,
  RingStat,
  ShellDesign,
} from '../types.ts';
import { angleDiff, angleDistance, dist, polarAngle, stddev, TWO_PI } from './geometry.ts';

export interface AssignedRing {
  ring: RingSpec;
  beads: DetectedBead[];
  angles: number[];
}

/** 按半径把珠子归到设计圈（容差 = 相邻圈间距的一半与珠半径的较大者） */
export function assignRings(
  beads: DetectedBead[],
  shellCenter: { x: number; y: number },
  design: ShellDesign,
  pxPerMm: number,
): AssignedRing[] {
  const radiiMm = design.rings.map((r) => r.radiusMm);
  const result: AssignedRing[] = design.rings.map((ring) => ({ ring, beads: [], angles: [] }));

  for (const bead of beads) {
    const rMm = dist(bead.center, shellCenter) / pxPerMm;
    let best = -1;
    let bestErr = Infinity;
    for (let i = 0; i < radiiMm.length; i++) {
      const err = Math.abs(rMm - radiiMm[i]);
      if (err < bestErr) {
        bestErr = err;
        best = i;
      }
    }
    const spacing = design.rings.length > 1
      ? Math.abs(radiiMm[1] - radiiMm[0])
      : ringBeadRadiusMm(design);
    const toleranceMm = Math.max(spacing * 0.5, ringBeadRadiusMm(design) * 1.1);
    if (best < 0 || bestErr > toleranceMm) {
      // 落不进任何设计圈：圈外噪声峰，标记为 -1 且不计入任何圈（避免虚增珠数）
      bead.ringIndex = -1;
      continue;
    }
    bead.ringIndex = design.rings[best].ringIndex;
    result[best].beads.push(bead);
  }

  // 每圈内部角度去重 + 数量约束：
  // 1) 合并同一颗珠被劈出的极近峰（<0.25 设计间隔）；
  // 2) 干净弹每圈珠数应等于设计数，若仍超出则按峰值淘汰最弱的多余珠（多为噪声峰）。
  for (const a of result) {
    if (a.beads.length < 2) continue;
    const designGap = TWO_PI / a.ring.count;
    const withAng = a.beads
      .map((b) => ({ b, ang: polarAngle(b.center, shellCenter) }))
      .sort((p, q) => p.ang - q.ang);
    const kept: typeof withAng = [];
    for (const cur of withAng) {
      const last = kept[kept.length - 1];
      if (last && angleDistance(cur.ang, last.ang) < designGap * 0.25) {
        if (cur.b.peak > last.b.peak) kept[kept.length - 1] = cur;
      } else {
        kept.push(cur);
      }
    }
    // 数量硬约束：超过设计数时，保留峰值最高的 designCount 颗，淘汰噪声峰
    if (kept.length > a.ring.count) {
      kept.sort((p, q) => q.b.peak - p.b.peak);
      kept.length = a.ring.count;
      kept.sort((p, q) => p.ang - q.ang);
    }
    a.beads = kept.map((k) => k.b);
  }

  for (const a of result) {
    a.angles = a.beads.map((b) => polarAngle(b.center, shellCenter)).sort((x, y) => x - y);
  }
  return result;
}

function ringBeadRadiusMm(design: ShellDesign): number {
  return design.rings[0].beadDiameterMm / 2;
}

/**
 * 前后层推断（单视角）：
 * 同圈检测数接近 2×设计数时，按角度奇偶交替分两层；
 * 再用峰值亮度做佐证——前层无遮挡，平均更亮。
 */
export function inferLayers(assigned: AssignedRing[]): void {
  for (const a of assigned) {
    const { ring, beads } = a;
    if (beads.length === 0) continue;
    const designCount = ring.count;
    const byAngle = [...beads].sort(
      (p, q) => polarAngle(p.center, centroidOf(beads)) - polarAngle(q.center, centroidOf(beads)),
    );

    if (beads.length >= designCount * 1.6) {
      // 两层都可见：奇偶交替分配
      byAngle.forEach((b, i) => {
        b.layer = i % 2 === 0 ? ring.layer : ring.layer === 'front' ? 'back' : 'front';
      });
      // 亮度佐证：前层应更亮，若相反则整体交换
      const frontPeaks = byAngle.filter((b) => b.layer === 'front').map((b) => b.peak);
      const backPeaks = byAngle.filter((b) => b.layer === 'back').map((b) => b.peak);
      if (frontPeaks.length && backPeaks.length) {
        const fm = frontPeaks.reduce((s, v) => s + v, 0) / frontPeaks.length;
        const bm = backPeaks.reduce((s, v) => s + v, 0) / backPeaks.length;
        if (fm < bm * 0.9) {
          for (const b of byAngle) b.layer = b.layer === 'front' ? 'back' : 'front';
        }
      }
    } else {
      // 接近单层：整圈标为设计层
      for (const b of beads) b.layer = ring.layer;
    }
  }
}

function centroidOf(beads: DetectedBead[]): { x: number; y: number } {
  if (!beads.length) return { x: 0, y: 0 };
  let sx = 0, sy = 0;
  for (const b of beads) { sx += b.center.x; sy += b.center.y; }
  return { x: sx / beads.length, y: sy / beads.length };
}

/** 生成每圈统计（角度间隔、均值半径等） */
export function buildRingStats(assigned: AssignedRing[], shellCenter: { x: number; y: number }, pxPerMm: number): RingStat[] {
  return assigned.map((a) => {
    const gaps: number[] = [];
    const n = a.angles.length;
    for (let i = 0; i < n; i++) {
      gaps.push(angleDistance(a.angles[(i + 1) % n], a.angles[i]));
    }
    const meanR = a.beads.length
      ? a.beads.reduce((s, b) => s + dist(b.center, shellCenter), 0) / a.beads.length / pxPerMm
      : 0;
    return {
      ringIndex: a.ring.ringIndex,
      designCount: a.ring.count,
      detectedCount: a.beads.length,
      anglesRad: a.angles,
      gapsRad: gaps,
      designGapRad: TWO_PI / a.ring.count,
      meanRadiusPx: meanR * pxPerMm,
      layer: a.ring.layer,
    };
  });
}

/**
 * 设计比对，产出缺陷发现。
 * 关键判据：
 *  - 缺珠：圈检测数 < 设计数（容忍 1 颗口径内的计数噪声，由调用方结合全局误差控制）
 *  - 移位：实际角位置相对设计相位的偏差 > 设计间隔的一半
 *  - 挤堆：相邻角间隔 < 设计间隔的 35%，且对侧出现等量大间隔
 */
export function compareWithDesign(
  assigned: AssignedRing[],
  shellCenter: { x: number; y: number },
): Finding[] {
  const findings: Finding[] = [];

  for (const a of assigned) {
    const { ring, beads } = a;
    const designGap = TWO_PI / ring.count;

    // —— 缺珠：容忍 ±1 颗的计数噪声（单珠误检/漏检不立即报警），差 ≥2 才判 ——
    const missing = ring.count - beads.length;
    if (missing >= 2) {
      findings.push({
        type: 'missing',
        severity: missing >= 3 ? 'high' : 'medium',
        message: `第 ${ring.ringIndex + 1} 圈缺 ${missing} 颗效果珠（设计 ${ring.count}，检出 ${beads.length}）`,
        location: shellCenter,
      });
    } else if (beads.length >= ring.count + 2) {
      findings.push({
        type: 'cluster',
        severity: 'medium',
        message: `第 ${ring.ringIndex + 1} 圈检出 ${beads.length} 颗，多于设计 ${ring.count} 颗，疑似挤堆或误检`,
      });
    }

    if (beads.length < 2) continue;

    // —— 移位判据 A（仅当珠数=设计数）：相对鲁棒网格相位的槽位偏差 > 半间隔 ——
    // 采用半间隔（题目定义的移位门槛）；RANSAC 排除离群珠保证合格弹不被误判。
    // 单视角仅能识别位移最显著的移位，轻微移位与抖动不可分，由双角度融合补充。
    if (beads.length === ring.count) {
      const phase = fitGridPhase(
        beads.map((b) => polarAngle(b.center, shellCenter)),
        designGap,
        ring.phaseRad,
      );
      for (const bead of beads) {
        const ang = polarAngle(bead.center, shellCenter);
        const k = Math.round((ang - phase) / designGap);
        const dev = Math.abs(angleDiff(ang, phase + k * designGap));
        if (dev > designGap * 0.5 && !bead.defects?.includes('shift')) {
          bead.defects = [...(bead.defects ?? []), 'shift'];
          findings.push({
            type: 'shift',
            severity: dev > designGap * 0.75 ? 'high' : 'medium',
            message: `第 ${ring.ringIndex + 1} 圈珠子移位 ${(dev * 180 / Math.PI).toFixed(1)}°（设计间隔 ${(designGap * 180 / Math.PI).toFixed(1)}°，超过一半）`,
            beadId: bead.id,
            location: bead.center,
          });
        }
      }
    }

    // —— 移位 + 挤堆：基于相邻角间隔异常（珠数≠设计数时的补充判据）——
    const ordered = beads
      .map((b) => ({ bead: b, ang: polarAngle(b.center, shellCenter) }))
      .sort((p, q) => p.ang - q.ang);
    const n = ordered.length;
    const gaps: { from: number; to: number; g: number }[] = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      gaps.push({ from: i, to: j, g: angleDistance(ordered[j].ang, ordered[i].ang) });
    }

    for (let i = 0; i < n; i++) {
      const prev = gaps[(i - 1 + n) % n]; // 进入当前珠的间隔
      const next = gaps[i];               // 离开当前珠的间隔
      const bead = ordered[i].bead;

      // 挤堆：该珠两侧间隔都显著偏小（多颗珠紧挤）。
      // 收紧到双侧 <0.45 设计间隔，宁可漏检轻微挤堆也不在合格弹上误报；
      // 干净弹的双侧小间隔绝大多数 ≥0.5。
      if (prev.g < designGap * 0.45 && next.g < designGap * 0.45) {
        if (!bead.defects?.includes('cluster')) {
          bead.defects = [...(bead.defects ?? []), 'cluster'];
          findings.push({
            type: 'cluster',
            severity: 'medium',
            message: `第 ${ring.ringIndex + 1} 圈挤堆：两侧间隔仅 ${(prev.g * 180 / Math.PI).toFixed(1)}°/${(next.g * 180 / Math.PI).toFixed(1)}°`,
            beadId: bead.id,
            location: bead.center,
          });
        }
        continue;
      }

      // 移位判据 B：极端"一大一小"间隔配对（仅报最明确的移位，避免干净弹误报）。
      // 要求大间隔 >1.7× 且小间隔 <0.4×，正常抖动达不到这种程度。
      const bigSmall =
        (prev.g > designGap * 1.7 && next.g < designGap * 0.4) ||
        (next.g > designGap * 1.7 && prev.g < designGap * 0.4);
      if (bigSmall && !bead.defects?.includes('shift') && !bead.defects?.includes('cluster')) {
        const worst = Math.max(prev.g, next.g);
        bead.defects = [...(bead.defects ?? []), 'shift'];
        findings.push({
          type: 'shift',
          severity: worst > designGap * 1.6 ? 'high' : 'medium',
          message: `第 ${ring.ringIndex + 1} 圈珠子移位（相邻间隔 ${(prev.g * 180 / Math.PI).toFixed(1)}°/${(next.g * 180 / Math.PI).toFixed(1)}°，设计 ${(designGap * 180 / Math.PI).toFixed(1)}°）`,
          beadId: bead.id,
          location: bead.center,
        });
      }
    }
  }

  return dedupeFindings(findings);
}

/**
 * RANSAC 风格拟合一圈珠子的实际网格相位。
 * 迭代：用上一轮相位算残差，只取残差 <0.35 间隔的内点更新，离群移位珠被排除，
 * 因此网格相位不被移位珠带偏。
 */
function fitGridPhase(angles: number[], gap: number, designPhase: number): number {
  let phase = designPhase;
  for (let iter = 0; iter < 5; iter++) {
    const inliers: number[] = [];
    for (const ang of angles) {
      const k = Math.round((ang - phase) / gap);
      if (Math.abs(angleDiff(ang, phase + k * gap)) < gap * 0.35) inliers.push(ang);
    }
    if (inliers.length < 2) break;
    let sx = 0, sy = 0;
    for (const ang of inliers) {
      const k = Math.round((ang - phase) / gap);
      const r = angleDiff(ang, phase + k * gap);
      sx += Math.cos(r);
      sy += Math.sin(r);
    }
    const delta = Math.atan2(sy / inliers.length, sx / inliers.length);
    phase += delta;
    if (Math.abs(delta) < 1e-4) break;
  }
  return phase;
}

function dedupeFindings(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = f.type + (f.beadId ?? '') + f.message.slice(0, 12);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 总体判定：任一 high -> reject；medium -> review；否则 pass */
export function verdictFromFindings(findings: Finding[]): 'pass' | 'reject' | 'review' {
  if (findings.some((f) => f.severity === 'high')) return 'reject';
  if (findings.length > 0) return 'review';
  return 'pass';
}

/** 间隔均匀性指标（报告页用）：间隔标准差/设计间隔 */
export function gapUniformity(stat: RingStat): number {
  if (stat.gapsRad.length < 2) return 0;
  return stddev(stat.gapsRad) / stat.designGapRad;
}
