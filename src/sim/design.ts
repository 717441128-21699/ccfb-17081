import type { Caliber, RingSpec, ShellDesign, Point3 } from '../types.ts';

/**
 * 设计图生成：按口径生成同心圈效果珠布局（前/后两层）。
 *
 * 真实礼花弹结构简化模型：
 * - 弹壳为球体，中心是球形开爆药；
 * - 效果珠沿若干同心圈排布，分前后两层（z 向各偏一点），
 *   透视时后层珠子与前层错开半个角度间隔、半径略小，形成部分重叠；
 * - 引线从弹壳外沿沿一条近似直线进入中心装药。
 */

export interface DesignOptions {
  /** 每圈珠子的大致角间距（度），默认 30°，口径越大圈越多 */
  targetGapDeg?: number;
  /** 珠子标称直径相对弹壳直径的比例 */
  beadRatio?: number;
}

export function ringCountForCaliber(caliber: Caliber): number {
  if (caliber <= 102) return 3;
  if (caliber <= 152) return 4;
  if (caliber <= 254) return 5;
  return 6;
}

export function generateDesign(
  id: string,
  caliber: Caliber,
  opts: DesignOptions = {},
): ShellDesign {
  const targetGapDeg = opts.targetGapDeg ?? 30;
  const beadRatio = opts.beadRatio ?? 0.075;
  let beadDiameterMm = caliber * beadRatio;

  const chargeRadiusMm = caliber * 0.16;
  const shellInnerRadius = caliber * 0.5 - beadDiameterMm * 0.9;
  const ringCount = ringCountForCaliber(caliber);

  // 保证相邻圈径向间距至少容纳一颗珠（物理可分辨），否则按可用空间收缩珠径
  const availableSpan = shellInnerRadius - chargeRadiusMm - beadDiameterMm;
  const minSpacing = beadDiameterMm * 1.05;
  if (ringCount > 1 && availableSpan < minSpacing * (ringCount - 1)) {
    const maxBead = (shellInnerRadius - chargeRadiusMm) / (1 + 1.05 * (ringCount - 1));
    beadDiameterMm = Math.min(beadDiameterMm, maxBead);
  }

  const rings: RingSpec[] = [];
  // 圈半径按"珠径 1.05 倍"等距排布，确保环间不重叠
  const ringSpacing = beadDiameterMm * 1.05;
  const firstRadius = chargeRadiusMm + beadDiameterMm;
  for (let i = 0; i < ringCount; i++) {
    const radiusMm = firstRadius + ringSpacing * i;
    const circumference = 2 * Math.PI * radiusMm;
    let count = Math.max(6, Math.round(circumference / (beadDiameterMm * 1.25)));
    // 对齐到目标角间距的整数分划，保证设计间隔规整
    count = Math.max(6, Math.round(360 / targetGapDeg) * Math.round(count / Math.round(360 / targetGapDeg)) || count);
    const layer: 'front' | 'back' = i % 2 === 0 ? 'front' : 'back';
    // 后层相对前层错开半个间隔，透视下形成"叠而不全叠"
    const phaseRad = layer === 'front' ? 0 : Math.PI / count;
    rings.push({
      ringIndex: i,
      radiusMm,
      count,
      phaseRad,
      beadDiameterMm,
      layer,
      plane: 'xy',
    });
  }

  // 引线：从 +x 方向壳壁进入，折线到装药中心
  const fuse: ShellDesign['fuse'] = {
    diameterMm: Math.max(2.5, caliber * 0.022),
    pathMm: [
      { x: caliber * 0.5 - 1, y: 0, z: 0 },
      { x: chargeRadiusMm * 1.6, y: 0, z: 0 },
      { x: chargeRadiusMm * 0.4, y: 0, z: 0 },
    ],
  };

  return {
    id,
    caliberMm: caliber,
    rings,
    charge: { radiusMm: chargeRadiusMm, density: 0.55 },
    fuse,
  };
}

/** 设计图在主视角下的理论珠子三维位置（无缺陷基准） */
export function designBeadPositions(design: ShellDesign): { ringIndex: number; pos: Point3; layer: 'front' | 'back' }[] {
  const out: { ringIndex: number; pos: Point3; layer: 'front' | 'back' }[] = [];
  for (const ring of design.rings) {
    const zOffset = ring.layer === 'front' ? ring.beadDiameterMm * 0.9 : -ring.beadDiameterMm * 0.9;
    for (let k = 0; k < ring.count; k++) {
      const a = ring.phaseRad + (k * 2 * Math.PI) / ring.count;
      out.push({
        ringIndex: ring.ringIndex,
        layer: ring.layer,
        pos: {
          x: ring.radiusMm * Math.cos(a),
          y: ring.radiusMm * Math.sin(a),
          z: zOffset,
        },
      });
    }
  }
  return out;
}

export function totalDesignBeadCount(design: ShellDesign): number {
  return design.rings.reduce((s, r) => s + r.count, 0);
}

export function caliberLabel(caliber: Caliber): string {
  return `${caliber}mm`;
}
