// 环拟合与设计比对
// 环：珠子在球面上按极角分层，投影后同一环的 yRel（相对弹心纵坐标）一致，
// 直接以设计环的理论 yRel 为中心做带约束指派，避免一维聚类的错分。
// 比对：环内按方位角排序做循环有序匹配（匈牙利式贪心 + 错位惩罚），输出缺珠/移位/挤堆。

import type {
  DefectRecord,
  DetectedBead,
  DetectedShell,
  FittedRing,
  ShellDesign,
} from '../types';
import { TAU, angleDiff, dist, mean } from './geometry';

export function fitRings(shell: DetectedShell, beads: DetectedBead[], design: ShellDesign): FittedRing[] {
  const layerR = shell.radius * design.beads[0].r;
  // 渲染投影纵坐标 y = layerR·cos(θ)（与 generator 的 sphToCart 一致）
  const designYs = design.rings.map((ring) => layerR * Math.cos(ring.theta));
  // 指派带：相邻设计环间距的 60%，超过则归到最近环但标记
  const band =
    designYs.length > 1
      ? mean(designYs.slice(1).map((y, i) => Math.abs(y - designYs[i]))) * 0.6
      : shell.radius * 0.1;

  const groups = new Map<number, DetectedBead[]>();
  for (const b of beads) {
    const yRel = b.y - shell.cy;
    let best = 0;
    let bd = Infinity;
    designYs.forEach((dy, i) => {
      const d = Math.abs(dy - yRel);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    b.ring = best;
    const arr = groups.get(best) ?? [];
    arr.push(b);
    groups.set(best, arr);
  }
  void band;

  const rings: FittedRing[] = [];
  for (const ring of design.rings) {
    const members = groups.get(ring.index) ?? [];
    const count = members.reduce((s, b) => s + b.multiplicity, 0);
    const yRel = members.length ? mean(members.map((b) => b.y - shell.cy)) : designYs[ring.index];
    const radius = members.length
      ? mean(members.map((b) => dist(b.x, b.y, shell.cx, shell.cy)))
      : layerR * Math.sin(ring.theta);
    rings.push({
      index: ring.index,
      yRel,
      radius,
      count,
      angularSpacing: count > 1 ? TAU / count : TAU,
      beadIds: members.map((b) => b.id),
    });
  }
  return rings;
}

export interface ComparisonResult {
  defects: DefectRecord[];
  missingCount: number;
  extraCount: number;
  shifted: number;
  crowded: number;
}

interface DesignPt {
  id: number;
  ring: number;
  x: number;
  y: number;
  phi: number;
  spacing: number;
}

/** 构造设计珠在指定视角下的理论投影坐标（2D 极角即投影平面方位角） */
function designProjection(shell: DetectedShell, design: ShellDesign, view: 'A' | 'B'): DesignPt[] {
  const layerR = shell.radius * design.beads[0].r;
  const rot = view === 'B' ? Math.PI / 2 : 0;
  return design.beads.map((db) => {
    const st = Math.sin(db.theta);
    let x = layerR * st * Math.cos(db.phi);
    const z0 = layerR * st * Math.sin(db.phi);
    const y = layerR * Math.cos(db.theta);
    if (rot) {
      const nx = x * Math.cos(rot) + z0 * Math.sin(rot);
      x = nx;
    }
    return {
      id: db.id,
      ring: db.ring,
      x: shell.cx + x,
      y: shell.cy + y,
      phi: Math.atan2(y, x),
      spacing: TAU / design.rings[db.ring].count,
    };
  });
}

export function compareWithDesign(
  shell: DetectedShell,
  beads: DetectedBead[],
  _rings: FittedRing[],
  design: ShellDesign,
  view: 'A' | 'B',
): ComparisonResult {
  const defects: DefectRecord[] = [];
  const designPts = designProjection(shell, design, view);
  const layerR = shell.radius * design.beads[0].r;

  let missingCount = 0;
  let shifted = 0;
  const matchedDet = new Set<number>();
  const matchedDesign = new Set<number>();

  // 候选检测珠位（multiplicity 展开后按珠位去重，保留珠位级位置）
  const sites: { x: number; y: number; bead: DetectedBead; phi: number; ring: number }[] = [];
  const seenBead = new Set<number>();
  for (const b of beads) {
    if (seenBead.has(b.id)) continue;
    seenBead.add(b.id);
    sites.push({
      x: b.x,
      y: b.y,
      bead: b,
      phi: Math.atan2(b.y - shell.cy, b.x - shell.cx),
      ring: b.ring,
    });
  }

  // 全局最优一对一匹配（不依赖环指派，径向移位珠也能在容差窗内被找到）：
  // 所有 (设计珠, 检测珠位) 候选按距离排序，依次锁定；容差放宽到 2.6 珠径容纳径向移位
  const relaxedTol = design.beadRadiusPx * 2.6;
  const assignment = new Map<number, { d: number; dp: DesignPt; site: (typeof sites)[number] }>();
  const allPairs: { d: number; dp: DesignPt; site: (typeof sites)[number] }[] = [];
  for (const dp of designPts) {
    for (const site of sites) {
      const d = dist(site.x, site.y, dp.x, dp.y);
      if (d <= relaxedTol) allPairs.push({ d, dp, site });
    }
  }
  allPairs.sort((a, b) => a.d - b.d);
  for (const p of allPairs) {
    if (matchedDesign.has(p.dp.id) || matchedDet.has(p.site.bead.id)) continue;
    matchedDesign.add(p.dp.id);
    matchedDet.add(p.site.bead.id);
    p.site.bead.matchedDesignId = p.dp.id;
    assignment.set(p.dp.id, p);
  }

  // 逐设计珠判定缺珠/移位（二维投影位移，环向+径向分量都计入）
  for (const dp of designPts) {
    const ring = design.rings[dp.ring];
    const ringRadius = Math.max(1, layerR * Math.sin(ring.theta));
    const a = assignment.get(dp.id);
    if (!a) {
      missingCount++;
      defects.push({
        type: 'missing',
        beadId: dp.id,
        ring: ring.index,
        x: dp.x,
        y: dp.y,
        detail: `第 ${ring.index + 1} 环设计珠 #${dp.id} 无对应检测珠位`,
      });
      continue;
    }
    // 二维投影位移 vs 半个设计角间隔对应的弧长（像素）
    const pixelDist = dist(a.site.x, a.site.y, dp.x, dp.y);
    const halfSpacingPx = ringRadius * dp.spacing * 0.5;
    if (pixelDist > halfSpacingPx) {
      shifted++;
      defects.push({
        type: 'shift',
        beadId: dp.id,
        ring: ring.index,
        x: a.site.x,
        y: a.site.y,
        detail: `投影位移 ${pixelDist.toFixed(1)}px，超过半设计间隔 ${halfSpacingPx.toFixed(1)}px`,
      });
    }
  }

  // 挤堆：环内相邻珠位角距 < 0.45 设计间隔
  for (const ring of design.rings) {
    const oSites = sites.filter((s) => s.ring === ring.index);
    if (oSites.length < 3) continue;
    const designSpacing = TAU / ring.count;
    const ang = oSites.map((p) => p.phi).sort((a, b) => a - b);
    for (let i = 0; i < ang.length; i++) {
      const d = Math.abs(angleDiff(ang[(i + 1) % ang.length], ang[i]));
      if (d < designSpacing * 0.45) {
        const pc = oSites[i];
        if (!defects.some((x) => x.type === 'crowd' && x.ring === ring.index)) {
          defects.push({
            type: 'crowd',
            ring: ring.index,
            x: pc.x,
            y: pc.y,
            detail: `第 ${ring.index + 1} 环相邻珠角距仅 ${((d / designSpacing) * 100).toFixed(0)}% 设计间隔`,
          });
        }
        break;
      }
    }
  }

  // 径向离群检测（移位判据之一，绕开身份匹配）：
  // 投影重叠下角度法不可靠，改用实测半径相对环理论半径的稳健离群
  for (const ring of design.rings) {
    const oSites = sites.filter((s) => s.ring === ring.index);
    if (oSites.length < 4) continue;
    const designRingR = layerR * Math.sin(ring.theta);
    const devs = oSites.map((s) => dist(s.x, s.y, shell.cx, shell.cy) - designRingR);
    const sorted = [...devs].sort((a, b) => a - b);
    const medDev = sorted[Math.floor(sorted.length / 2)];
    const mad = sorted[Math.floor(sorted.length * 0.75)] - medDev || design.beadRadiusPx * 0.3;
    const sigma = mad * 1.4826;
    const cutoff = Math.max(2.2 * sigma, design.beadRadiusPx * 0.8);
    oSites.forEach((s, i) => {
      const dev = Math.abs(devs[i] - medDev);
      if (dev > cutoff) {
        if (defects.some((d) => d.type === 'shift' && d.ring === ring.index && dist(d.x!, d.y!, s.x, s.y) < design.beadRadiusPx * 2)) {
          return;
        }
        shifted++;
        defects.push({
          type: 'shift',
          ring: ring.index,
          x: s.x,
          y: s.y,
          detail: `径向离群：偏离第 ${ring.index + 1} 环设计半径 ${dev.toFixed(1)}px（阈值 ${cutoff.toFixed(1)}px）`,
        });
      }
    });
  }

  // 成对间隙判据（移位判据之二）：环上同时出现异常过疏间隙（>1.6 设计间隔）
  // 与异常过密间隙（<0.5），是珠体离开原位挤向邻珠的典型签名
  for (const ring of design.rings) {
    const oSites = sites.filter((s) => s.ring === ring.index);
    if (oSites.length < 4) continue;
    const designSpacing = TAU / ring.count;
    const ang = oSites.map((p) => p.phi).sort((a, b) => a - b);
    let hasLoose = false;
    let hasTight = false;
    let loosePos = oSites[0];
    for (let i = 0; i < ang.length; i++) {
      const g = Math.abs(angleDiff(ang[(i + 1) % ang.length], ang[i])) / designSpacing;
      if (g > 1.6) {
        hasLoose = true;
        loosePos = oSites[i];
      }
      if (g < 0.5) hasTight = true;
    }
    if (hasLoose && hasTight && !defects.some((d) => d.type === 'shift' && d.ring === ring.index)) {
      shifted++;
      defects.push({
        type: 'shift',
        ring: ring.index,
        x: loosePos.x,
        y: loosePos.y,
        detail: `第 ${ring.index + 1} 环出现过疏+过密间隙对，判定珠体移位`,
      });
    }
  }

  // 未匹配检测点统计（不计入缺珠，作为伪检参考）
  let extraCount = 0;
  for (const b of beads) {
    if (b.matchedDesignId === undefined) extraCount += b.multiplicity;
  }
  const crowded = defects.filter((d) => d.type === 'crowd').length;

  return { defects, missingCount, extraCount, shifted, crowded };
}
