// 应用服务层：合成数据生成、校正（GPU/CPU 回退）、Worker 分析调度、批次报告

import { store } from './store';
import { createDesign } from './imaging/design';
import { generateBatch, type GenerateOptions } from './imaging/generator';
import { FloatImage, toImageData } from './cv/image';
import { correctRadiograph, estimateFlatField } from './imaging/correction';
import { analyzeFrame } from './cv/pipeline';
import { GpuCorrector, isWebGL2Available } from './imaging/gl-correction';
import type { BatchReport, DefectRecord, FrameAnalysis, RadiographFrame, ShellDesign } from './types';

let gpu: GpuCorrector | null = null;
let worker: Worker | null = null;

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./workers/analysis.worker.ts', import.meta.url), { type: 'module' });
  }
  return worker;
}

function percentile(data: Float32Array, p: number): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 50000));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor(p * sample.length))];
}

/** GPU 校正（不可用时回退 CPU） */
function correctOnGpu(frame: RadiographFrame): { data: Float32Array; ms: number } | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    if (!gpu || gpu.width !== frame.width || gpu.height !== frame.height) {
      gpu?.dispose();
      gpu = new GpuCorrector(canvas, frame.width, frame.height);
    }
    let gainSum = 0;
    for (const g of frame.flatField) gainSum += g;
    const gainMean = gainSum / frame.flatField.length;
    const lo = percentile(frame.data, 0.01);
    const hi = percentile(frame.data, 0.995);
    return gpu.process(frame.data, {
      flatField: frame.flatField,
      darkField: frame.darkField,
      gainMean,
      lo,
      hi,
      unsharpSigma: 2.2,
      unsharpAmount: 0.9,
    });
  } catch (err) {
    console.warn('GPU 校正失败，回退 CPU：', err);
    return null;
  }
}

async function correctFrame(frame: RadiographFrame, useGpu: boolean): Promise<{ data: Float32Array; ms: number }> {
  if (useGpu && isWebGL2Available()) {
    const r = correctOnGpu(frame);
    if (r) return r;
  }
  // CPU 路径（与 Worker 内一致）
  const raw = new FloatImage(frame.width, frame.height, new Float32Array(frame.data));
  const res = correctRadiograph(raw, { flatField: frame.flatField, darkField: frame.darkField });
  return { data: res.image.data, ms: res.ms };
}

/** 生成并分析一整批（双视角） */
export async function runBatch(seed: number, caliber: ShellDesign['caliber'], options: GenerateOptions = {}): Promise<void> {
  store.set({ processing: true });
  const t0 = performance.now();
  try {
    const design = createDesign(caliber);
    const pair = generateBatch(seed, design, options);

    const useGpu = store.get().useGpu;
    const [corrA, corrB] = await Promise.all([
      correctFrame(pair.frameA, useGpu),
      correctFrame(pair.frameB, useGpu),
    ]);

    // Worker 中跑视觉分析（避免阻塞 UI）；Worker 不可用时主线程回退
    const [analysisA, analysisB] = await Promise.all([
      runAnalysis(pair.frameA, corrA.data, design),
      runAnalysis(pair.frameB, corrB.data, design),
    ]);
    analysisA.correctionMs = corrA.ms;
    analysisB.correctionMs = corrB.ms;

    const report = buildReport(pair.seed, design, analysisA, analysisB);
    store.set({
      pair,
      design,
      analysisA,
      analysisB,
      correctedA: corrA.data,
      correctedB: corrB.data,
      width: pair.frameA.width,
      height: pair.frameA.height,
      selectedShell: 0,
      activeView: 'A',
      gpuAvailable: isWebGL2Available(),
      lastTimingMs: performance.now() - t0,
      report,
      processing: false,
    });
  } catch (err) {
    store.set({ processing: false });
    throw err;
  }
}

function runAnalysis(frame: RadiographFrame, corrected: Float32Array, design: ShellDesign): Promise<FrameAnalysis> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === 'undefined') {
      const img = new FloatImage(frame.width, frame.height, new Float32Array(corrected));
      resolve(analyzeFrame({ ...frame, data: corrected }, img, { design, expectedShells: frame.truth.length, view: frame.view }));
      return;
    }
    const w = getWorker();
    const timer = setTimeout(() => reject(new Error('Worker 分析超时')), 60000);
    const handler = (ev: MessageEvent) => {
      clearTimeout(timer);
      w.removeEventListener('message', handler);
      const res = ev.data;
      if (res.ok) resolve(res.analysis);
      else reject(new Error(res.error));
    };
    w.addEventListener('message', handler);
    w.postMessage({
      frame: { ...frame, data: corrected },
      design,
      expectedShells: frame.truth.length,
      correction: { flatField: frame.flatField, darkField: frame.darkField },
    });
  });
}

function buildReport(seed: number, design: ShellDesign, a: FrameAnalysis, b: FrameAnalysis): BatchReport {
  const shellReports = a.shells.map((sa): BatchReport['shellReports'][number] => {
    const beadCountDetected = sa.beads.reduce((s, x) => s + x.multiplicity, 0);
    const defects: DefectRecord[] = [...sa.defects];
    const sb = b.shells.find((x) => x.shell.shellId === sa.shell.shellId);
    if (sb) {
      // 合并 B 视角独有的缺陷类型（按类型+环去重）
      for (const d of sb.defects) {
        if (!defects.some((x) => x.type === d.type && x.ring === d.ring && (x.beadId === d.beadId || true))) {
          if (!defects.some((x) => x.type === d.type && x.ring === d.ring)) defects.push(d);
        }
      }
    }
    const hasFuseBreak = defects.some((d) => d.type === 'fuse_break');
    return {
      shellId: sa.shell.shellId,
      caliber: design.caliber,
      beadCountDetected,
      beadCountDesign: design.beads.length,
      countError: Math.abs(beadCountDetected - design.beads.length),
      defects,
      fuseConnected: !hasFuseBreak,
      pass: !hasFuseBreak && !defects.some((d) => d.type === 'void' || d.type === 'cake' || d.type === 'crowd'),
    };
  });
  const failed = shellReports.filter((r) => !r.pass).length;
  return {
    generatedAt: new Date().toISOString(),
    frameSeed: seed,
    totalShells: shellReports.length,
    passed: shellReports.length - failed,
    failed,
    shellReports,
    timingMs: a.totalMs + b.totalMs,
  };
}

/** 把校正后的浮点图渲染到 canvas */
export function paintToCanvas(canvas: HTMLCanvasElement, data: Float32Array, width: number, height: number, contrast = 1.15): void {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const img = new FloatImage(width, height, data);
  ctx.putImageData(toImageData(img, contrast, 0), 0, 0);
}

export { estimateFlatField };
