// 模拟批次生成：按口径与缺陷口径组合出带真值的透视片（含双视角）
import type { Caliber, GroundTruthImage } from '../types.ts';
import { generateDesign, type DesignOptions } from '../sim/design.ts';
import { simulateImage, type ShellDefectPlan, type SimulatedImage } from '../sim/simulator.ts';
import { hashSeed } from '../sim/rng.ts';

export interface BatchGenConfig {
  batchId: string;
  caliber: Caliber;
  shellCount: number;
  pxPerMm: number;
  /** 是否同时生成 90° 视角 */
  dualView: boolean;
  /** 噪点/平场强度覆盖 */
  noiseLevel?: number;
  flatFieldAmplitude?: number;
  designOptions?: DesignOptions;
}

const DEFECT_ROTATION: ((i: number) => ShellDefectPlan)[] = [
  (i) => ({ shellId: `S${i + 1}`, missing: 1 + (i % 3) }),
  (i) => ({ shellId: `S${i + 1}`, shift: 1 + (i % 2) }),
  (i) => ({ shellId: `S${i + 1}`, cluster: 1 }),
  (i) => ({ shellId: `S${i + 1}`, chargeVoid: 1 }),
  (i) => ({ shellId: `S${i + 1}`, chargeCake: 1 }),
  (i) => ({ shellId: `S${i + 1}`, fuseBreak: true }),
  (i) => ({ shellId: `S${i + 1}`, missing: 1, shift: 1 }),
  (i) => ({ shellId: `S${i + 1}`, cluster: 1, fuseBreak: true }),
  (i) => ({ shellId: `S${i + 1}`, chargeVoid: 1, chargeCake: 1 }),
  (i) => ({ shellId: `S${i + 1}`, missing: 2, fuseBreak: true }),
];

/** 约 30% 合格弹，其余轮转注入缺陷 */
export function buildDefectPlans(shellCount: number, round: number): ShellDefectPlan[] {
  const plans: ShellDefectPlan[] = [];
  for (let i = 0; i < shellCount; i++) {
    if ((i + round) % 10 < 3) {
      plans.push({ shellId: `S${i + 1}` });
    } else {
      plans.push(DEFECT_ROTATION[(i + round) % DEFECT_ROTATION.length](i));
    }
  }
  return plans;
}

export interface GeneratedBatch {
  design: ReturnType<typeof generateDesign>;
  view0: SimulatedImage;
  view90: SimulatedImage | null;
  plans: ShellDefectPlan[];
}

export function generateBatch(cfg: BatchGenConfig, round = 0): GeneratedBatch {
  const design = generateDesign(`design-${cfg.caliber}`, cfg.caliber, cfg.designOptions);
  const plans = buildDefectPlans(cfg.shellCount, round);
  const seed = hashSeed(`${cfg.batchId}-${cfg.caliber}-${round}`);

  const common = {
    design,
    shellCount: cfg.shellCount,
    plans,
    pxPerMm: cfg.pxPerMm,
    noiseLevel: cfg.noiseLevel,
    flatFieldAmplitude: cfg.flatFieldAmplitude,
  };

  const view0 = simulateImage({
    ...common,
    imageId: `${cfg.batchId}-v0`,
    viewAngleRad: 0,
    seed,
  });
  const view90 = cfg.dualView
    ? simulateImage({
        ...common,
        imageId: `${cfg.batchId}-v90`,
        viewAngleRad: Math.PI / 2,
        seed,
      })
    : null;

  return { design, view0, view90, plans };
}

/** 把批次真值里的弹壳几何转成 pipeline 可用的 knownShells */
export function truthToKnownShells(truth: GroundTruthImage) {
  return truth.shells.map((s) => ({ center: s.centerPx, radiusPx: s.radiusPx }));
}
