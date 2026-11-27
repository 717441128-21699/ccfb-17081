// 双角度（0° 与绕 y 轴 90°）融合：
// 投影关系（mm，弹壳中心为原点）：
//   视角 0 ：(x0, y0) = (x, y)
//   视角90 ：(x1, y1) = (z, y)
// 因此同一颗珠满足 y0 ≈ y1，配对后可重建 (x, y, z) = (x0, y0, x1)，
// 从而把单视角下前后层（z 不同、xy 相同）叠在一起的珠子拆开。

import type { DetectedBead, FusedBead, FusionResult, ShellDesign, DefectType } from '../types.ts';

export interface FusionInput {
  shellId: string;
  view0: DetectedBead[];
  view90: DetectedBead[];
  design: ShellDesign;
  pxPerMm: number;
  shellCenter0: { x: number; y: number };
  shellCenter90: { x: number; y: number };
}

/**
 * 贪心二分匹配：列出所有候选配对，按代价升序依次占用（每侧最多用一次）。
 * 珠子配对规模小（每圈 ≤ 数十），贪心结果与最优分配接近，且无矩阵维度假设、不会死循环。
 * 返回行（view0 索引）-> 列（view90 索引），未匹配为 -1。
 */
function greedyMatch(cost: number[][], maxAcceptable: number): number[] {
  const n = cost.length;
  const m = cost[0]?.length ?? 0;
  const match = new Array(n).fill(-1);
  if (n === 0 || m === 0) return match;
  interface Pair { i: number; j: number; c: number }
  const pairs: Pair[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      if (cost[i][j] <= maxAcceptable) pairs.push({ i, j, c: cost[i][j] });
    }
  }
  pairs.sort((a, b) => a.c - b.c);
  const usedJ = new Set<number>();
  const usedI = new Set<number>();
  for (const p of pairs) {
    if (usedI.has(p.i) || usedJ.has(p.j)) continue;
    match[p.i] = p.j;
    usedI.add(p.i);
    usedJ.add(p.j);
  }
  return match;
}

export function fuseTwoViews(input: FusionInput): FusionResult {
  const t0 = performance.now();
  const { view0, view90, design, pxPerMm, shellCenter0, shellCenter90 } = input;

  // 转到 mm 坐标（相对各自弹壳中心）
  const mm0 = view0.map((b) => ({
    bead: b,
    x: (b.center.x - shellCenter0.x) / pxPerMm,
    y: (b.center.y - shellCenter0.y) / pxPerMm,
  }));
  const mm1 = view90.map((b) => ({
    bead: b,
    z: (b.center.x - shellCenter90.x) / pxPerMm,
    y: (b.center.y - shellCenter90.y) / pxPerMm,
  }));

  // 按圈分组配对（圈归属在两视角下半径判据一致：视角0 半径=sqrt(x²+y²)，视角90=sqrt(z²+y²)）
  const fused: FusedBead[] = [];
  let nextId = 0;
  const matched90 = new Set<number>();

  for (const ring of design.rings) {
    const a = mm0.filter((m) => m.bead.ringIndex === ring.ringIndex);
    const b = mm1.filter((m) => m.bead.ringIndex === ring.ringIndex);
    if (a.length === 0) continue;

    if (b.length === 0) {
      for (const m of a) {
        fused.push({
          id: nextId++,
          view0Id: m.bead.id,
          view90Id: null,
          posMm: { x: m.x, y: m.y, z: 0 },
          ringIndex: ring.ringIndex,
          layer: m.bead.layer === 'unknown' ? ring.layer : m.bead.layer,
          defects: m.bead.defects,
        });
      }
      continue;
    }

    // 代价：y 一致性为主，半径一致性为辅；y 偏差超过 2.2 倍容差直接判不可配对
    const tolY = Math.max(ring.beadDiameterMm * 0.9, 2.5);
    const cost = a.map((ma) =>
      b.map((mb) => {
        const dy = Math.abs(ma.y - mb.y);
        const ra = Math.hypot(ma.x, ma.y);
        const rb = Math.hypot(mb.z, mb.y);
        const dr = Math.abs(ra - rb);
        if (dy > tolY * 2.2) return Infinity;
        return dy + dr * 0.5;
      }),
    );
    // 可接受代价上限：y 容差的 2.2 倍（与上面的硬门槛一致）
    const match = greedyMatch(cost, tolY * 2.2);
    const usedB = new Set<number>();

    a.forEach((ma, i) => {
      const j = match[i];
      const ok = j >= 0 && Number.isFinite(cost[i][j]);
      if (ok) {
        const mb = b[j];
        usedB.add(j);
        matched90.add(view90.indexOf(mb.bead));
        const z = mb.z;
        fused.push({
          id: nextId++,
          view0Id: ma.bead.id,
          view90Id: mb.bead.id,
          posMm: { x: ma.x, y: ma.y, z },
          ringIndex: ring.ringIndex,
          // z 符号即前后层：前层 z>0（设计前层偏移为正）
          layer: z >= 0 ? 'front' : 'back',
          defects: mergeDefects(ma.bead.defects, mb.bead.defects),
        });
      } else {
        fused.push({
          id: nextId++,
          view0Id: ma.bead.id,
          view90Id: null,
          posMm: { x: ma.x, y: ma.y, z: 0 },
          ringIndex: ring.ringIndex,
          layer: ma.bead.layer === 'unknown' ? ring.layer : ma.bead.layer,
          defects: ma.bead.defects,
        });
      }
    });
  }

  const unmatchedView90 = view90.filter((_, idx) => !matched90.has(idx)).length;

  return {
    shellId: input.shellId,
    beads: fused,
    unmatchedView0: fused.filter((f) => f.view90Id === null).length,
    unmatchedView90,
    elapsedMs: performance.now() - t0,
  };
}

function mergeDefects(a?: DefectType[], b?: DefectType[]): DefectType[] | undefined {
  const s = new Set<DefectType>([...(a ?? []), ...(b ?? [])]);
  return s.size ? [...s] : undefined;
}

/** 融合拆分正确率评估辅助：把融合珠与真值 3D 位置匹配 */
export function matchFusedToTruth(
  fused: FusedBead[],
  truth: { id: number; posMm: { x: number; y: number; z: number } }[],
  toleranceMm: number,
): { correct: number; total: number; pairs: { fusedId: number; truthId: number; err: number }[] } {
  const pairs: { fusedId: number; truthId: number; err: number }[] = [];
  const used = new Set<number>();
  let correct = 0;
  const sorted = [...fused].sort((a, b2) => dist3(a.posMm, nearestTruth(b2.posMm, truth, used)) - dist3(a.posMm, nearestTruth(a.posMm, truth, used)));
  void sorted;
  for (const f of fused) {
    let best = -1;
    let bestErr = Infinity;
    truth.forEach((t, idx) => {
      if (used.has(idx)) return;
      const e = dist3(f.posMm, t.posMm);
      if (e < bestErr) {
        bestErr = e;
        best = idx;
      }
    });
    if (best >= 0 && bestErr <= toleranceMm) {
      used.add(best);
      pairs.push({ fusedId: f.id, truthId: truth[best].id, err: bestErr });
      correct++;
    }
  }
  return { correct, total: truth.length, pairs };
}

function nearestTruth(pos: { x: number; y: number; z: number }, truth: { posMm: { x: number; y: number; z: number } }[], used: Set<number>): { x: number; y: number; z: number } {
  let best = truth[0]?.posMm ?? { x: 0, y: 0, z: 0 };
  let bd = Infinity;
  truth.forEach((t, i) => {
    if (used.has(i)) return;
    const d = dist3(pos, t.posMm);
    if (d < bd) { bd = d; best = t.posMm; }
  });
  return best;
}

function dist3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
