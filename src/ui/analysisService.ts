// 分析编排：预处理（GPU/CPU）→ Worker 检测 → 双角度融合 → 批次报告
import type {
  BatchReport,
  FusionResult,
  GroundTruthImage,
  ImageAnalysisResult,
  ShellDesign,
} from '../types.ts';
import { FloatImage } from '../vision/image.ts';
import { runPreprocess } from './preprocessService.ts';
import { analyzeInWorker, supportsWorker } from './workerClient.ts';
import { analyzeImage } from '../vision/pipeline.ts';
import { fuseTwoViews } from '../vision/fusion.ts';
import type { LoadedImage } from './store.ts';

export interface AnalyzeImageArgs {
  imageId: string;
  raw: FloatImage;
  design: ShellDesign;
  pxPerMm: number;
  shellCount: number;
  knownShells?: { center: { x: number; y: number }; radiusPx: number }[];
  truth: GroundTruthImage | null;
  useGpu: boolean;
}

export async function analyzeOneImage(args: AnalyzeImageArgs): Promise<{
  result: ImageAnalysisResult;
  corrected: FloatImage;
  enhanced: FloatImage;
  backend: 'webgl2' | 'cpu';
  preprocessMs: number;
}> {
  const pp = runPreprocess(args.raw);
  const backend = args.useGpu ? pp.backend : 'cpu';

  let result: ImageAnalysisResult;
  if (supportsWorker()) {
    result = await analyzeInWorker({
      rawPixels: args.raw.data,
      width: args.raw.width,
      height: args.raw.height,
      design: args.design,
      pxPerMm: args.pxPerMm,
      shellCount: args.shellCount,
      knownShells: args.knownShells,
      correctedPixels: pp.corrected.data,
      enhancedPixels: pp.enhanced.data,
      preprocessMs: pp.elapsedMs,
      truth: args.truth,
    });
  } else {
    result = analyzeImage(args.raw, {
      design: args.design,
      pxPerMm: args.pxPerMm,
      shellCount: args.shellCount,
      knownShells: args.knownShells,
      preCorrected: pp.corrected,
      preEnhanced: pp.enhanced,
      preprocessMs: pp.elapsedMs,
      truth: args.truth,
    });
  }
  return { result, corrected: pp.corrected, enhanced: pp.enhanced, backend, preprocessMs: pp.elapsedMs };
}

/** 对两张配对视角做逐弹融合 */
export function fuseImagePair(
  view0: LoadedImage,
  view90: LoadedImage,
  design: ShellDesign,
  pxPerMm: number,
): FusionResult[] {
  const a0 = view0.analysis;
  const a90 = view90.analysis;
  if (!a0 || !a90) return [];
  const out: FusionResult[] = [];
  const n = Math.min(a0.shells.length, a90.shells.length);
  for (let i = 0; i < n; i++) {
    const s0 = a0.shells[i];
    const s90 = a90.shells[i];
    out.push(
      fuseTwoViews({
        shellId: s0.shellId,
        view0: s0.beads,
        view90: s90.beads,
        design,
        pxPerMm,
        shellCenter0: s0.centerPx,
        shellCenter90: s90.centerPx,
      }),
    );
  }
  return out;
}

export function buildBatchReport(
  batchId: string,
  imageIds: string[],
  results: ImageAnalysisResult[],
): BatchReport {
  const records = results.flatMap((r) =>
    r.shells.map((s) => ({
      shellId: s.shellId,
      caliberMm: s.caliberMm,
      verdict: s.verdict,
      findings: s.findings,
      beadCountDesign: s.ringStats.reduce((sum, rs) => sum + rs.designCount, 0),
      beadCountDetected: s.beads.length,
      elapsedMs: s.elapsedMs,
    })),
  );

  const defectCounts: Record<string, number> = {};
  for (const rec of records) {
    for (const f of rec.findings) {
      defectCounts[f.type] = (defectCounts[f.type] ?? 0) + 1;
    }
  }

  const passCount = records.filter((r) => r.verdict === 'pass').length;
  const rejectCount = records.filter((r) => r.verdict === 'reject').length;
  const reviewCount = records.filter((r) => r.verdict === 'review').length;
  const totalElapsedMs = results.reduce((s, r) => s + r.elapsedMs, 0);

  return {
    batchId,
    createdAt: new Date().toISOString(),
    imageIds,
    totalShells: records.length,
    passCount,
    rejectCount,
    reviewCount,
    records,
    defectCounts,
    totalElapsedMs,
  };
}
