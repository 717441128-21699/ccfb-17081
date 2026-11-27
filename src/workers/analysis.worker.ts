// 分析 Worker：珠子分离计数与缺陷判断全部在后台线程，避免阻塞 UI。
// 校正/增强可由主线程 WebGL2 完成后传入，也可在 Worker 内走 CPU 回退。

import { FloatImage } from '../vision/image.ts';
import { analyzeImage, estimateFlat, type PipelineOptions } from '../vision/pipeline.ts';
import type { GroundTruthImage, ImageAnalysisResult, ShellDesign } from '../types.ts';

export interface AnalyzeRequest {
  type: 'analyze';
  reqId: number;
  /** 原始 Float32 像素（transferable） */
  rawPixels: Float32Array;
  width: number;
  height: number;
  design: ShellDesign;
  pxPerMm: number;
  shellCount: number;
  knownShells?: { center: { x: number; y: number }; radiusPx: number }[];
  /** 主线程 WebGL2 已产出的校正/增强图（可选） */
  correctedPixels?: Float32Array;
  enhancedPixels?: Float32Array;
  preprocessMs?: number;
  truth?: GroundTruthImage | null;
}

export type WorkerRequest = AnalyzeRequest | { type: 'estimateFlat'; reqId: number; rawPixels: Float32Array; width: number; height: number };

export interface AnalyzeResponse {
  reqId: number;
  ok: boolean;
  result?: ImageAnalysisResult;
  flat?: { pixels: Float32Array; dark: number; width: number; height: number };
  error?: string;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'estimateFlat') {
      const raw = new FloatImage(msg.width, msg.height, msg.rawPixels);
      const { flat, dark } = estimateFlat(raw);
      const res: AnalyzeResponse = {
        reqId: msg.reqId,
        ok: true,
        flat: { pixels: flat.data, dark, width: flat.width, height: flat.height },
      };
      ctx.postMessage(res, [flat.data.buffer]);
      return;
    }

    const raw = new FloatImage(msg.width, msg.height, msg.rawPixels);
    const opts: PipelineOptions = {
      design: msg.design,
      pxPerMm: msg.pxPerMm,
      shellCount: msg.shellCount,
      knownShells: msg.knownShells,
      truth: msg.truth ?? null,
    };
    if (msg.correctedPixels && msg.enhancedPixels) {
      opts.preCorrected = new FloatImage(msg.width, msg.height, msg.correctedPixels);
      opts.preEnhanced = new FloatImage(msg.width, msg.height, msg.enhancedPixels);
      opts.preprocessMs = msg.preprocessMs;
    }
    const result = analyzeImage(raw, opts);
    const res: AnalyzeResponse = { reqId: msg.reqId, ok: true, result };
    ctx.postMessage(res);
  } catch (e) {
    const res: AnalyzeResponse = {
      reqId: msg.reqId,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
    ctx.postMessage(res);
  }
};
