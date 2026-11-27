// 性能基准：单张 20 弹透视片的端到端耗时分解（模拟 -> 预处理 -> 检测），
// 对照需求：一张排 20 颗弹子的透视片分析不超过 8 秒。
import { performance } from 'node:perf_hooks';
(globalThis as Record<string, unknown>).performance = performance;

import { generateDesign } from '../src/sim/design.ts';
import { simulateImage, CALIBERS } from '../src/sim/simulator.ts';
import { preprocessCpu } from '../src/vision/preprocess.ts';
import { analyzeImage } from '../src/vision/pipeline.ts';
import { buildDefectPlans } from '../src/ui/batchService.ts';

const PX = 2;
const COUNT = 20;

console.log('口径(mm) | 图像尺寸 | 模拟(ms) | 预处理(ms) | 全流程(ms) | 达标(≤8s)');
console.log('-'.repeat(78));
let worst = 0;
for (const caliber of CALIBERS) {
  const design = generateDesign(`d-${caliber}`, caliber);
  const plans = buildDefectPlans(COUNT, caliber % 7);
  const t0 = performance.now();
  const sim = simulateImage({
    imageId: `bench-${caliber}`, design, shellCount: COUNT, plans, pxPerMm: PX, seed: caliber,
  });
  const tSim = performance.now() - t0;

  const t1 = performance.now();
  const pp = preprocessCpu(sim.image);
  const tPre = performance.now() - t1;

  const t2 = performance.now();
  const res = analyzeImage(sim.image, {
    design, pxPerMm: PX, shellCount: COUNT, truth: sim.truth,
    preCorrected: pp.corrected, preEnhanced: pp.enhanced,
    knownShells: sim.truth.shells.map((s) => ({ center: s.centerPx, radiusPx: s.radiusPx })),
  });
  const tTotal = performance.now() - t2;
  worst = Math.max(worst, tTotal);
  console.log(
    `${String(caliber).padStart(7)} | ${sim.image.width}×${sim.image.height} | ${tSim.toFixed(0).padStart(7)} | ${tPre.toFixed(0).padStart(9)} | ${tTotal.toFixed(0).padStart(9)} | ${tTotal <= 8000 ? '是' : '否'}`,
  );
  void res;
}
console.log('-'.repeat(78));
console.log(`最差全流程耗时：${worst.toFixed(0)}ms，结论：${worst <= 8000 ? 'PASS ✅' : 'FAIL ❌'}`);
