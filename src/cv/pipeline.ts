// 单帧分析流水线：球壳检测 -> 逐壳珠子检测/拆叠 -> 环拟合 -> 设计比对 -> 开爆药/引信
// 纯函数、无 DOM 依赖，浏览器 Worker 与 Node 评测共用同一份代码

import { FloatImage } from './image';
import { detectShells } from './shell-detect';
import { detectBeads } from './bead-detect';
import { compareWithDesign, fitRings } from './ring-fit';
import { analyzeCharge, analyzeFuse } from './charge-fuse';
import type { FrameAnalysis, RadiographFrame, ShellAnalysis, ShellDesign } from '../types';

export interface PipelineConfig {
  design: ShellDesign;
  expectedShells?: number;
  view?: 'A' | 'B';
}

export function analyzeFrame(frame: RadiographFrame, corrected: FloatImage, cfg: PipelineConfig): FrameAnalysis {
  const tTotal0 = performance.now();
  const { design } = cfg;
  const view = cfg.view ?? frame.view;

  const shells = detectShells(corrected, cfg.expectedShells ?? frame.truth.length);
  const shellResults: ShellAnalysis[] = [];

  for (const shell of shells) {
    const t0 = performance.now();
    const beads = detectBeads(corrected, shell, { beadRadius: design.beadRadiusPx, design });
    const rings = fitRings(shell, beads, design);
    const comparison = compareWithDesign(shell, beads, rings, design, view);
    const charge = analyzeCharge(corrected, shell, design.chargeRadiusPx * (shell.radius / design.shellRadiusPx));
    const fuse = analyzeFuse(corrected, shell, charge.radius, design.fuseTubeWidth);

    const defects = [...comparison.defects];
    for (const v of charge.voids) {
      defects.push({ type: 'void', x: v.x, y: v.y, detail: `密度空洞 显著度 ${v.severity.toFixed(2)}` });
    }
    for (const c of charge.cakes) {
      defects.push({ type: 'cake', x: c.x, y: c.y, detail: `密度结块 显著度 ${c.severity.toFixed(2)}` });
    }
    if (!fuse.connected) {
      defects.push({
        type: 'fuse_break',
        x: fuse.gapAt?.x ?? shell.cx,
        y: fuse.gapAt?.y ?? shell.cy,
        detail: `引信通道中断（置信度 ${fuse.confidence.toFixed(2)}）`,
      });
    }

    shellResults.push({
      shell,
      beads,
      rings,
      charge,
      fuse,
      defects,
      timingMs: performance.now() - t0,
    });
  }

  return {
    shells: shellResults,
    totalMs: performance.now() - tTotal0,
    correctionMs: 0,
  };
}
