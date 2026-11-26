// 弹型设计图生成：球壳分层布珠，三种口径，全部参数确定性可复现

import type { DesignBead, DesignRing, ShellDesign } from '../types';
import { TAU } from '../cv/geometry';

interface CaliberSpec {
  shellRadiusPx: number;
  beadRadiusPx: number;
  layerRadius: number; // 珠子球层半径 / 弹壳半径
  ringThetas: number[]; // 极角（度）
  chargeFraction: number;
  spacingFactor: number; // 相邻珠心距 = factor * 珠径
}

const CALIBERS: Record<'S' | 'M' | 'L', CaliberSpec> = {
  // 小口径：环少珠少；大口径：环多珠密
  S: {
    shellRadiusPx: 92,
    beadRadiusPx: 6.2,
    layerRadius: 0.8,
    ringThetas: [30, 62, 90, 118, 150],
    chargeFraction: 0.3,
    spacingFactor: 2.35,
  },
  M: {
    shellRadiusPx: 122,
    beadRadiusPx: 6.8,
    layerRadius: 0.81,
    ringThetas: [24, 50, 76, 104, 130, 156],
    chargeFraction: 0.29,
    spacingFactor: 2.3,
  },
  L: {
    shellRadiusPx: 150,
    beadRadiusPx: 7.4,
    layerRadius: 0.82,
    ringThetas: [20, 42, 64, 86, 108, 130, 152, 168],
    chargeFraction: 0.28,
    spacingFactor: 2.25,
  },
};

export function createDesign(caliber: 'S' | 'M' | 'L'): ShellDesign {
  const spec = CALIBERS[caliber];
  const rings: DesignRing[] = [];
  const beads: DesignBead[] = [];
  let beadId = 0;
  const layerR = spec.shellRadiusPx * spec.layerRadius;
  const spacing = spec.spacingFactor * spec.beadRadiusPx * 2;

  spec.ringThetas.forEach((thetaDeg, ringIdx) => {
    const theta = (thetaDeg * Math.PI) / 180;
    const ringCircumference = TAU * layerR * Math.sin(theta);
    // 极区小环至少 4 颗
    const count = Math.max(4, Math.round(ringCircumference / spacing));
    const phiOffset = (ringIdx % 2) * (Math.PI / count); // 错缝排布
    rings.push({ index: ringIdx, theta, count, phiOffset });
    for (let k = 0; k < count; k++) {
      beads.push({
        id: beadId++,
        ring: ringIdx,
        theta,
        phi: phiOffset + (k / count) * TAU,
        r: spec.layerRadius,
        radius: spec.beadRadiusPx,
      });
    }
  });

  return {
    caliber,
    shellRadiusPx: spec.shellRadiusPx,
    beadRadiusPx: spec.beadRadiusPx,
    rings,
    beads,
    chargeRadiusPx: spec.shellRadiusPx * spec.chargeFraction,
    fuseTubeWidth: Math.max(3, spec.beadRadiusPx * 0.55),
  };
}

export function designBeadCount(design: ShellDesign): number {
  return design.beads.length;
}
