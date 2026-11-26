// Web Worker：接收透视片数据，执行校正（CPU 回退路径）与全部视觉分析，不阻塞 UI

import { FloatImage } from '../cv/image';
import { correctRadiograph, estimateFlatField, type CorrectionOptions } from '../imaging/correction';
import { analyzeFrame } from '../cv/pipeline';
import type { RadiographFrame, ShellDesign } from '../types';

export interface WorkerRequest {
  frame: RadiographFrame;
  design: ShellDesign;
  correction?: CorrectionOptions & { useEstimatedFlat?: boolean };
  expectedShells?: number;
}

export interface WorkerResponse {
  ok: boolean;
  error?: string;
  correctedData?: Float32Array;
  width?: number;
  height?: number;
  analysis?: ReturnType<typeof analyzeFrame>;
  correctionMs?: number;
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    const raw = new FloatImage(req.frame.width, req.frame.height, new Float32Array(req.frame.data));
    const corrOpts = req.correction ?? {};
    const flatField = corrOpts.useEstimatedFlat && !corrOpts.flatField
      ? estimateFlatField(raw)
      : corrOpts.flatField ?? req.frame.flatField;
    const { image: corrected, ms: correctionMs } = correctRadiograph(raw, {
      ...corrOpts,
      flatField,
      darkField: corrOpts.darkField ?? req.frame.darkField,
    });

    const analysis = analyzeFrame(
      { ...req.frame, data: corrected.data },
      corrected,
      { design: req.design, expectedShells: req.expectedShells ?? req.frame.truth.length, view: req.frame.view },
    );
    analysis.correctionMs = correctionMs;

    const res: WorkerResponse = {
      ok: true,
      correctedData: corrected.data,
      width: corrected.width,
      height: corrected.height,
      analysis,
      correctionMs,
    };
    self.postMessage(res);
  } catch (err) {
    const res: WorkerResponse = { ok: false, error: err instanceof Error ? err.message : String(err) };
    self.postMessage(res);
  }
};
