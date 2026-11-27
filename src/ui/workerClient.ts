// Web Worker 客户端：单例 Worker + Promise 请求配对
import type { GroundTruthImage, ImageAnalysisResult, ShellDesign } from '../types.ts';
import type { AnalyzeRequest, AnalyzeResponse } from '../workers/analysis.worker.ts';

let worker: Worker | null = null;
let nextReq = 1;
const pending = new Map<number, (res: AnalyzeResponse) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<AnalyzeResponse>) => {
      const resolve = pending.get(ev.data.reqId);
      if (resolve) {
        pending.delete(ev.data.reqId);
        resolve(ev.data);
      }
    };
    worker.onerror = (e) => {
      for (const [id, resolve] of pending) {
        pending.delete(id);
        resolve({ reqId: id, ok: false, error: e.message });
      }
    };
  }
  return worker;
}

export function supportsWorker(): boolean {
  return typeof Worker !== 'undefined';
}

export interface AnalyzeClientArgs {
  rawPixels: Float32Array;
  width: number;
  height: number;
  design: ShellDesign;
  pxPerMm: number;
  shellCount: number;
  knownShells?: { center: { x: number; y: number }; radiusPx: number }[];
  correctedPixels?: Float32Array;
  enhancedPixels?: Float32Array;
  preprocessMs?: number;
  truth?: GroundTruthImage | null;
}

export function analyzeInWorker(args: AnalyzeClientArgs): Promise<ImageAnalysisResult> {
  const w = getWorker();
  const reqId = nextReq++;
  const req: AnalyzeRequest = { type: 'analyze', reqId, ...args };
  return new Promise((resolve, reject) => {
    pending.set(reqId, (res) => {
      if (res.ok && res.result) resolve(res.result);
      else reject(new Error(res.error ?? 'Worker 分析失败'));
    });
    // 像素缓冲转移（副本），避免断开调用方持有的 TypedArray
    const transfer: Transferable[] = [args.rawPixels.slice().buffer];
    if (args.correctedPixels) transfer.push(args.correctedPixels.slice().buffer);
    if (args.enhancedPixels) transfer.push(args.enhancedPixels.slice().buffer);
    w.postMessage(req, transfer);
  });
}
