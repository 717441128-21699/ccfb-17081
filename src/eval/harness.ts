// Node 评测台：在带真值的合成透视片上量化全部验收指标
// 运行：npm run eval
//
// 验收口径：
//  1) 珠子计数：每弹 |检出-真值| 的均值/最大值，要求均值误差 ≤ 2
//  2) 移位检出：真值 shift 缺陷被检出的比例 ≥ 95%
//  3) 引信断裂检出：真值 fuse_break 被检出的比例 ≥ 98%
//  4) 单帧耗时：20 弹透视片端到端 ≤ 8s
//  5) 双视角增益：融合后叠珠组拆分正确率 > 单视角
//  另附缺珠/空洞/结块/挤堆的精确率/召回率

import { FloatImage } from '../cv/image';
import { correctRadiograph } from '../imaging/correction';
import { analyzeFrame } from '../cv/pipeline';
import { fuseTwoViews } from '../cv/fusion';
import { generateBatch } from '../imaging/generator';
import { createDesign } from '../imaging/design';
import { dist } from '../cv/geometry';
import type { DetectedShell, FrameAnalysis, RadiographFrame, ShellAnalysis, ShellDesign, ShellTruth } from '../types';

interface Args {
  frames: number;
  shells: number;
  seed: number;
  caliber: 'S' | 'M' | 'L';
}

function parseArgs(): Args {
  const args: Args = { frames: 12, shells: 20, seed: 20261127, caliber: 'M' };
  const rest = process.argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--frames') args.frames = Number(rest[++i]);
    else if (a === '--shells') args.shells = Number(rest[++i]);
    else if (a === '--seed') args.seed = Number(rest[++i]);
    else if (a === '--caliber') args.caliber = rest[++i] as Args['caliber'];
  }
  return args;
}

function matchShell(analysis: FrameAnalysis, truth: ShellTruth): ShellAnalysis | undefined {
  let best: ShellAnalysis | undefined;
  let bd = Infinity;
  for (const s of analysis.shells) {
    const d = dist(s.shell.cx, s.shell.cy, truth.cx, truth.cy);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best && bd < truth.radius * 0.6 ? best : undefined;
}

interface Acc {
  tp: number;
  fp: number;
  fn: number;
}

function recall(acc: Acc) {
  return acc.tp + acc.fn === 0 ? 1 : acc.tp / (acc.tp + acc.fn);
}
function precision(acc: Acc) {
  return acc.tp + acc.fp === 0 ? 1 : acc.tp / (acc.tp + acc.fp);
}

/** 叠珠拆分正确率：真值中投影重叠（同视角距离 < 1.1 珠径）的珠组，multiplicity 是否正确 */
function overlapSplitting(analysis: ShellAnalysis | undefined, truth: ShellTruth, beadRadius: number) {
  if (!analysis) return { total: 0, correct: 0 };
  // 真值重叠组
  const groups: number[][] = [];
  const used = new Set<number>();
  const projs = truth.projections;
  for (let i = 0; i < projs.length; i++) {
    if (used.has(i)) continue;
    const grp = [i];
    used.add(i);
    for (let j = i + 1; j < projs.length; j++) {
      if (used.has(j)) continue;
      if (dist(projs[i].x, projs[i].y, projs[j].x, projs[j].y) < beadRadius * 1.15) {
        grp.push(j);
        used.add(j);
      }
    }
    if (grp.length > 1) groups.push(grp);
  }
  let total = groups.length;
  let correct = 0;
  for (const grp of groups) {
    const gx = grp.reduce((s, i) => s + projs[i].x, 0) / grp.length;
    const gy = grp.reduce((s, i) => s + projs[i].y, 0) / grp.length;
    // 找最近检测珠
    let near = analysis.beads[0];
    let bd = Infinity;
    for (const b of analysis.beads) {
      const d = dist(b.x, b.y, gx, gy);
      if (d < bd) {
        bd = d;
        near = b;
      }
    }
    if (near && bd < beadRadius * 1.6 && near.multiplicity === grp.length) correct++;
  }
  return { total, correct };
}

interface FrameMetrics {
  countErrors: number[];
  countAbsSum: number;
  shift: Acc;
  fuse: Acc;
  missing: Acc;
  void: Acc;
  cake: Acc;
  crowd: Acc;
  shellDetected: number;
  shellTotal: number;
  timing: number[];
  splitSingle: { total: number; correct: number };
}

function newMetrics(): FrameMetrics {
  return {
    countErrors: [],
    countAbsSum: 0,
    shift: { tp: 0, fp: 0, fn: 0 },
    fuse: { tp: 0, fp: 0, fn: 0 },
    missing: { tp: 0, fp: 0, fn: 0 },
    void: { tp: 0, fp: 0, fn: 0 },
    cake: { tp: 0, fp: 0, fn: 0 },
    crowd: { tp: 0, fp: 0, fn: 0 },
    shellDetected: 0,
    shellTotal: 0,
    timing: [],
    splitSingle: { total: 0, correct: 0 },
  };
}

function evalFrame(frame: RadiographFrame, design: ShellDesign): { analysis: FrameAnalysis; metrics: FrameMetrics; corrected: FloatImage } {
  const raw = new FloatImage(frame.width, frame.height, new Float32Array(frame.data));
  const { image: corrected, ms: corrMs } = correctRadiograph(raw, {
    flatField: frame.flatField,
    darkField: frame.darkField,
  });
  const analysis = analyzeFrame({ ...frame, data: corrected.data }, corrected, {
    design,
    expectedShells: frame.truth.length,
    view: frame.view,
  });
  analysis.correctionMs = corrMs;

  const m = newMetrics();
  m.timing.push(analysis.totalMs + corrMs);
  m.shellTotal = frame.truth.length;

  for (const truth of frame.truth) {
    const sa = matchShell(analysis, truth);
    if (!sa) {
      // 整弹漏检：所有真值缺陷计 FN
      for (const d of truth.defects) {
        const acc = pickAcc(m, d.type);
        if (acc) acc.fn++;
      }
      m.countErrors.push(truth.projections.length);
      m.countAbsSum += truth.projections.length;
      continue;
    }
    m.shellDetected++;
    const detectedCount = sa.beads.reduce((s, b) => s + b.multiplicity, 0);
    const err = Math.abs(detectedCount - truth.projections.length);
    m.countErrors.push(err);
    m.countAbsSum += err;

    // 缺陷级评测（按类型 + 位置邻近判定命中）
    for (const type of ['shift', 'fuse_break', 'missing', 'void', 'cake', 'crowd'] as const) {
      const truthDefs = truth.defects.filter((d) => d.type === type);
      const acc = pickAcc(m, type)!;
      const matchedTruth = new Set<number>();
      for (const dd of sa.defects.filter((d) => d.type === type)) {
        let hitIdx = -1;
        let bd = Infinity;
        truthDefs.forEach((td, i) => {
          if (matchedTruth.has(i)) return;
          const d = dist(dd.x ?? 0, dd.y ?? 0, td.x ?? 0, td.y ?? 0);
          if (d < bd) {
            bd = d;
            hitIdx = i;
          }
        });
        if (hitIdx >= 0 && bd < toleranceFor(type, design)) {
          matchedTruth.add(hitIdx);
        } else {
          acc.fp++;
        }
      }
      acc.tp += matchedTruth.size;
      acc.fn += truthDefs.length - matchedTruth.size;
    }

    const sp = overlapSplitting(sa, truth, design.beadRadiusPx);
    m.splitSingle.total += sp.total;
    m.splitSingle.correct += sp.correct;
  }
  return { analysis, metrics: m, corrected };
}

function toleranceFor(type: string, design: ShellDesign): number {
  switch (type) {
    case 'shift':
    case 'missing':
      return design.beadRadiusPx * 4;
    case 'crowd':
      return design.beadRadiusPx * 6;
    default:
      return design.chargeRadiusPx * 1.2;
  }
}

function pickAcc(m: FrameMetrics, type: string): Acc | undefined {
  switch (type) {
    case 'shift':
      return m.shift;
    case 'fuse_break':
      return m.fuse;
    case 'missing':
      return m.missing;
    case 'void':
      return m.void;
    case 'cake':
      return m.cake;
    case 'crowd':
      return m.crowd;
    default:
      return undefined;
  }
}

function mergeAcc(into: FrameMetrics, from: FrameMetrics) {
  into.countErrors.push(...from.countErrors);
  into.countAbsSum += from.countAbsSum;
  for (const k of ['shift', 'fuse', 'missing', 'void', 'cake', 'crowd'] as const) {
    into[k].tp += from[k].tp;
    into[k].fp += from[k].fp;
    into[k].fn += from[k].fn;
  }
  into.shellDetected += from.shellDetected;
  into.shellTotal += from.shellTotal;
  into.timing.push(...from.timing);
  into.splitSingle.total += from.splitSingle.total;
  into.splitSingle.correct += from.splitSingle.correct;
}

/** 双视角融合：叠珠拆分正确率 + 三维移位缺陷检出 */
function evalFusion(pair: ReturnType<typeof generateBatch>, design: ShellDesign, anaA: FrameAnalysis, anaB: FrameAnalysis) {
  let total = 0;
  let correct = 0;
  const shiftAcc: Acc = { tp: 0, fp: 0, fn: 0 };
  for (const truthA of pair.frameA.truth) {
    const sa = matchShell(anaA, truthA);
    const truthB = pair.frameB.truth.find((t) => t.shellId === truthA.shellId)!;
    const sb = matchShell(anaB, truthB);
    if (!sa || !sb) continue;
    const fusion = fuseTwoViews(sa.shell as DetectedShell, sb.shell as DetectedShell, sa, sb, design);

    // 三维移位真值 vs 融合缺陷
    const truthShifts = truthA.defects.filter((d) => d.type === 'shift');
    const reportedShifts = fusion.defects.filter((d) => d.type === 'shift');
    const matched = new Set<number>();
    for (const rep of reportedShifts) {
      let hit = -1;
      let bd = Infinity;
      truthShifts.forEach((ts, i) => {
        if (matched.has(i)) return;
        const d = dist(rep.x ?? 0, rep.y ?? 0, ts.x ?? 0, ts.y ?? 0);
        if (d < bd) {
          bd = d;
          hit = i;
        }
      });
      if (hit >= 0 && bd < design.beadRadiusPx * 6) matched.add(hit);
      else shiftAcc.fp++;
    }
    shiftAcc.tp += matched.size;
    shiftAcc.fn += truthShifts.length - matched.size;

    // 拆分正确率：真值重叠组中，融合点能在组内找到 ≥ 组大小个不同重建点
    const projs = truthA.projections;
    const used = new Set<number>();
    for (let i = 0; i < projs.length; i++) {
      if (used.has(i)) continue;
      const grp = [i];
      used.add(i);
      for (let j = i + 1; j < projs.length; j++) {
        if (used.has(j)) continue;
        if (dist(projs[i].x, projs[i].y, projs[j].x, projs[j].y) < design.beadRadiusPx * 1.15) {
          grp.push(j);
          used.add(j);
        }
      }
      if (grp.length < 2) continue;
      total++;
      const gx = grp.reduce((s, i) => s + projs[i].x, 0) / grp.length - truthA.cx;
      const gy = grp.reduce((s, i) => s + projs[i].y, 0) / grp.length - truthA.cy;
      const near = fusion.beads3d.filter((f) => dist(f.x, f.y, gx, gy) < design.beadRadiusPx * 2.2);
      if (near.length >= grp.length) correct++;
    }
  }
  return { total, correct, shiftAcc };
}

function pct(x: number) {
  return (x * 100).toFixed(1) + '%';
}

function main() {
  const args = parseArgs();
  const design = createDesign(args.caliber);
  console.log('═'.repeat(72));
  console.log(`礼花弹 X 光质检 · 算法评测台`);
  console.log(`口径=${args.caliber} 设计珠数/弹=${design.beads.length} 批帧数=${args.frames} 每帧弹数=${args.shells} 种子=${args.seed}`);
  console.log('═'.repeat(72));

  const agg = newMetrics();
  const fusionAgg = { total: 0, correct: 0 };
  const fusionShift: Acc = { tp: 0, fp: 0, fn: 0 };
  const allTimings: number[] = [];

  for (let f = 0; f < args.frames; f++) {
    const seed = args.seed + f * 101;
    const pair = generateBatch(seed, design, { shells: args.shells });
    const { analysis: anaA, metrics: mA, corrected } = evalFrame(pair.frameA, design);
    const { analysis: anaB, metrics: mB } = evalFrame(pair.frameB, design);
    mergeAcc(agg, mA);
    mergeAcc(agg, mB);
    allTimings.push(...mA.timing, ...mB.timing);
    const fu = evalFusion(pair, design, anaA, anaB);
    fusionAgg.total += fu.total;
    fusionAgg.correct += fu.correct;
    fusionShift.tp += fu.shiftAcc.tp;
    fusionShift.fp += fu.shiftAcc.fp;
    fusionShift.fn += fu.shiftAcc.fn;
    void corrected;
  }

  const meanCountErr = agg.countAbsSum / Math.max(1, agg.countErrors.length);
  const maxCountErr = Math.max(0, ...agg.countErrors);
  const p95Time = allTimings.sort((a, b) => a - b)[Math.floor(allTimings.length * 0.95)];
  const maxTime = Math.max(...allTimings);
  const singleSplitRate = agg.splitSingle.total ? agg.splitSingle.correct / agg.splitSingle.total : 0;
  const fusionSplitRate = fusionAgg.total ? fusionAgg.correct / fusionAgg.total : 0;

  const line = (name: string, value: string, ok?: boolean) =>
    console.log(`${ok === undefined ? '  ' : ok ? '✅' : '❌'} ${name.padEnd(28, '　')} ${value}`);

  console.log('\n— 验收指标 —');
  line('珠子计数平均误差（颗/弹）', meanCountErr.toFixed(2) + `（最大 ${maxCountErr}）`, meanCountErr <= 2);
  line('移位检出率（单视角）', pct(recall(agg.shift)) + `  精确率 ${pct(precision(agg.shift))}`);
  line('移位检出率（双视角三维）', pct(recall(fusionShift)) + `  精确率 ${pct(precision(fusionShift))}`, recall(fusionShift) >= 0.95);
  line('引信断裂检出率', pct(recall(agg.fuse)) + `  精确率 ${pct(precision(agg.fuse))}`, recall(agg.fuse) >= 0.98);
  line(`单帧分析耗时（P95 ${p95Time.toFixed(0)}ms / 最大 ${maxTime.toFixed(0)}ms）`, '限 8000ms', maxTime <= 8000);
  line(
    '双视角叠珠拆分正确率',
    `${pct(fusionSplitRate)} vs 单视角 ${pct(singleSplitRate)}`,
    fusionSplitRate > singleSplitRate,
  );

  console.log('\n— 其他缺陷检出（参考） —');
  line('缺珠召回/精确', pct(recall(agg.missing)) + ' / ' + pct(precision(agg.missing)));
  line('挤堆召回/精确', pct(recall(agg.crowd)) + ' / ' + pct(precision(agg.crowd)));
  line('开爆药空洞召回/精确', pct(recall(agg.void)) + ' / ' + pct(precision(agg.void)));
  line('开爆药结块召回/精确', pct(recall(agg.cake)) + ' / ' + pct(precision(agg.cake)));
  line('弹壳检出率', pct(agg.shellDetected / Math.max(1, agg.shellTotal)));

  console.log('\n— 样本量 —');
  console.log(`  弹次=${agg.shellTotal * args.frames * 2}（双视角） 移位真值=${agg.shift.tp + agg.shift.fn} 断引信真值=${agg.fuse.tp + agg.fuse.fn}`);
  console.log(`  单视角叠珠组=${agg.splitSingle.total} 融合评测叠珠组=${fusionAgg.total}`);

  const passed =
    meanCountErr <= 2 &&
    recall(fusionShift) >= 0.95 &&
    recall(agg.fuse) >= 0.98 &&
    maxTime <= 8000 &&
    fusionSplitRate > singleSplitRate;
  console.log('\n' + (passed ? '🎉 全部验收指标通过' : '⚠️ 存在未达标项，需继续调参'));
  process.exitCode = passed ? 0 : 1;
}

main();
