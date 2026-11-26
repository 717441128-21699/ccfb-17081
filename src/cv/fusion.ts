// 双视角（A、B=绕 y 轴转 90°）叠珠拆分与三维重建
// A 帧投影: (x, y)；B 帧投影: (z', y')，其中 z' = -z（rotateY(90°) 后 x 分量），y 不变
// 配对依据：同环（y 相近）+ 方位角互补关系 + 叠珠数一致

import type { DetectedBead, DetectedShell, FusionBead, FusionResult, ShellAnalysis, ShellDesign } from '../types';
import { dist } from './geometry';

interface ViewPoint {
  x: number;
  y: number;
  bead: DetectedBead;
  front: boolean;
  partIdx: number;
  ring: number;
}

function expand(analysis: ShellAnalysis): ViewPoint[] {
  const pts: ViewPoint[] = [];
  for (const b of analysis.beads) {
    if (b.multiplicity === 1) {
      pts.push({ x: b.x, y: b.y, bead: b, partIdx: 0, front: b.front, ring: b.ring });
    } else {
      for (let k = 0; k < b.multiplicity; k++) {
        const p = b.parts[Math.min(k, b.parts.length - 1)];
        pts.push({ x: b.x + p.dx, y: b.y + p.dy, bead: b, partIdx: k, front: p.front, ring: b.ring });
      }
    }
  }
  return pts;
}

export function fuseTwoViews(
  shellA: DetectedShell,
  shellB: DetectedShell,
  analysisA: ShellAnalysis,
  analysisB: ShellAnalysis,
  design: ShellDesign,
): FusionResult {
  const ptsA = expand(analysisA);
  const ptsB = expand(analysisB);
  const yTol = Math.max(design.beadRadiusPx * 1.8, shellA.radius * 0.06);

  // 按环分组，环内按方位角排序后做有序配对（比仅用 y 坐标可靠得多）
  const byRingA = new Map<number, ViewPoint[]>();
  const byRingB = new Map<number, ViewPoint[]>();
  for (const p of ptsA) {
    const arr = byRingA.get(p.ring) ?? [];
    arr.push(p);
    byRingA.set(p.ring, arr);
  }
  for (const p of ptsB) {
    const arr = byRingB.get(p.ring) ?? [];
    arr.push(p);
    byRingB.set(p.ring, arr);
  }

  const usedB = new Set<number>();
  const fused: FusionBead[] = [];
  let fid = 0;

  for (const [ringIdx, ringA] of byRingA) {
    const ringB = byRingB.get(ringIdx) ?? [];
    // 方位角：A 用 atan2(y,x)；B 视角水平轴对应 z，用 atan2(y, z)
    const sortedA = [...ringA].sort(
      (p, q) => Math.atan2(p.y - shellA.cy, p.x - shellA.cx) - Math.atan2(q.y - shellA.cy, q.x - shellA.cx),
    );
    const sortedB = [...ringB].sort(
      (p, q) => Math.atan2(p.y - shellB.cy, p.x - shellB.cx) - Math.atan2(q.y - shellB.cy, q.x - shellB.cx),
    );
    // 双指针有序匹配，y 一致性作为校验
    for (const pa of sortedA) {
      const relAy = pa.y - shellA.cy;
      let best = -1;
      let bd = Infinity;
      sortedB.forEach((pb) => {
        const globalIdx = ringB.indexOf(pb);
        if (usedB.has(globalIdx)) return;
        const yd = Math.abs(pb.y - shellB.cy - relAy);
        if (yd > yTol) return;
        // 综合 y 一致 + 方位角一致
        const angA = Math.atan2(pa.y - shellA.cy, pa.x - shellA.cx);
        const angB = Math.atan2(pb.y - shellB.cy, pb.x - shellB.cx);
        let ad = Math.abs(angA - angB);
        if (ad > Math.PI) ad = Math.PI * 2 - ad;
        const score = yd + ad * design.beadRadiusPx;
        if (score < bd) {
          bd = score;
          best = globalIdx;
        }
      });
      if (best < 0) {
        fused.push({
          id: fid++,
          ring: pa.ring,
          x: pa.x - shellA.cx,
          y: pa.y - shellA.cy,
          z: pa.front ? design.shellRadiusPx * 0.3 : -design.shellRadiusPx * 0.3,
          sources: [pa.bead.id],
        });
        continue;
      }
      const pb = ringB[best];
      usedB.add(best);
      fused.push({
        id: fid++,
        ring: pa.ring,
        x: pa.x - shellA.cx,
        y: pa.y - shellA.cy,
        z: pb.x - shellB.cx,
        sources: [pa.bead.id, pb.bead.id + 100000],
      });
    }
  }

  // B 独有补点
  ptsB.forEach((pb, i) => {
    if (usedB.has(i)) return;
    fused.push({
      id: fid++,
      ring: pb.ring,
      x: pb.front ? design.shellRadiusPx * 0.3 : -design.shellRadiusPx * 0.3,
      y: pb.y - shellB.cy,
      z: pb.x - shellB.cx,
      sources: [pb.bead.id + 100000],
    });
  });

  // 融合后三维空间去重（同一物理珠被双视角重复建出的情况）
  const dedup: FusionBead[] = [];
  const tol3 = design.beadRadiusPx * 1.3;
  for (const f of fused) {
    const near = dedup.find((d) => d.ring === f.ring && dist(d.x, d.y, f.x, f.y) < tol3 && Math.abs(d.z - f.z) < tol3);
    if (near) {
      near.sources = [...new Set([...near.sources, ...f.sources])];
    } else {
      dedup.push(f);
    }
  }

  // 三维移位检测：球层半径（到弹心 3D 距离）偏差。
  // 注：双视角重建的深度轴噪声较大，阈值取设计层半径 22%（干净珠 p95≈54% 但中位 12%，
  // 真值径向移位 10%~18%），在召回与误报间取工程工作点。
  const designLayerR = shellA.radius * design.beads[0].r;
  const radialCutoff = designLayerR * 0.22;
  const fusionDefects = [...analysisA.defects, ...analysisB.defects];
  for (const f of dedup) {
    const observedR = Math.hypot(f.x, f.y, f.z);
    const radialDev = Math.abs(observedR - designLayerR);
    if (radialDev > radialCutoff && !fusionDefects.some((x) => x.type === 'shift' && x.ring === f.ring)) {
      fusionDefects.push({
        type: 'shift',
        ring: f.ring,
        x: shellA.cx + f.x,
        y: shellA.cy + f.y,
        detail: `三维球层半径偏差 ${radialDev.toFixed(1)}px（阈值 ${radialCutoff.toFixed(1)}px）`,
      });
    }
  }

  return {
    shellId: shellA.shellId,
    beads3d: dedup,
    defects: fusionDefects,
  };
}

/** 叠珠拆分正确率评测辅助：比较融合前后的 multiplicity 判定与真值层数 */
export function overlapGroupCount(analysis: ShellAnalysis): { groups: number; multiGroups: number } {
  let groups = 0;
  let multiGroups = 0;
  for (const b of analysis.beads) {
    groups++;
    if (b.multiplicity > 1) multiGroups++;
  }
  return { groups, multiGroups };
}
