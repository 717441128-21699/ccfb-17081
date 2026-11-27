// 小规模冒烟测试：单口径、单张，快速暴露算法问题
import { performance } from 'node:perf_hooks';
(globalThis as Record<string, unknown>).performance = performance;

import { generateDesign, totalDesignBeadCount } from '../src/sim/design.ts';
import { simulateImage, type ShellDefectPlan } from '../src/sim/simulator.ts';
import { analyzeImage } from '../src/vision/pipeline.ts';

const caliber = 127;
const design = generateDesign('d', caliber as 127);
const pxPerMm = 2;
const shellCount = 20;
const plans: ShellDefectPlan[] = [];
for (let i = 0; i < shellCount; i++) {
  if (i % 5 === 0) plans.push({ shellId: `S${i}`, missing: 2 });
  else if (i % 5 === 1) plans.push({ shellId: `S${i}`, shift: 2 });
  else if (i % 5 === 2) plans.push({ shellId: `S${i}`, cluster: 1 });
  else if (i % 5 === 3) plans.push({ shellId: `S${i}`, fuseBreak: true });
  else plans.push({ shellId: `S${i}` });
}

const t0 = performance.now();
const sim = simulateImage({
  imageId: 'smoke', design, shellCount, plans, pxPerMm, seed: 42,
});
console.log(`simulate: ${(performance.now() - t0).toFixed(0)}ms, image ${sim.image.width}x${sim.image.height}`);

const t1 = performance.now();
void t1;
const res = analyzeImage(sim.image, {
  design, pxPerMm, shellCount, truth: sim.truth,
  knownShells: sim.truth.shells.map((s) => ({ center: s.centerPx, radiusPx: s.radiusPx })),
});
console.log(`analyze: ${res.elapsedMs.toFixed(0)}ms (preprocess ${res.preprocessMs.toFixed(0)}ms)`);

let totalTruth = 0, totalDet = 0;
for (let i = 0; i < shellCount; i++) {
  const ts = sim.truth.shells[i];
  const sa = res.shells[i];
  totalTruth += ts.beads.length;
  totalDet += sa.beads.length;
  const designCount = totalDesignBeadCount(design);
  const status = ts.injectedDefects.join(',') || 'clean';
  console.log(
    `${ts.shellId} [${status.padEnd(10)}] truth=${String(ts.beads.length).padStart(3)} det=${String(sa.beads.length).padStart(3)} ` +
    `design=${designCount} verdict=${sa.verdict} findings=[${sa.findings.map((f) => f.type).join(',')}] ` +
    `fuseConnected=${sa.fuse.connected} chargeVoids=${sa.charge.voids.length} cakes=${sa.charge.cakes.length}`,
  );
}
console.log(`TOTAL truth=${totalTruth} det=${totalDet} absErr=${Math.abs(totalTruth - totalDet)}`);
