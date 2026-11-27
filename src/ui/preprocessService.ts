// 预处理编排：优先 WebGL2（平场校正+unsharp 增强），不可用时回退 CPU。
// 平场/暗电平的估计在 Worker 或 CPU 端做一次，逐像素运算交给 GPU。

import { FloatImage } from '../vision/image.ts';
import { createGpuPreprocessor, isWebGL2Supported, type GpuPreprocessHandle } from '../vision/glPreprocess.ts';
import { preprocessCpu, gaussianBlur } from '../vision/preprocess.ts';

export interface PreprocessOutput {
  corrected: FloatImage;
  enhanced: FloatImage;
  backend: 'webgl2' | 'cpu';
  dark: number;
  flat: FloatImage;
  elapsedMs: number;
}

let gpu: GpuPreprocessHandle | null = null;
let gpuTried = false;

function getGpu(): GpuPreprocessHandle | null {
  if (gpuTried) return gpu;
  gpuTried = true;
  if (typeof document === 'undefined' || !isWebGL2Supported()) return null;
  try {
    const canvas = document.createElement('canvas');
    gpu = createGpuPreprocessor(canvas);
  } catch (e) {
    console.warn('WebGL2 初始化失败，使用 CPU：', e);
    gpu = null;
  }
  return gpu;
}

export function gpuAvailable(): boolean {
  return getGpu() !== null;
}

function estimateFlatDark(raw: FloatImage): { flat: FloatImage; dark: number } {
  const radius = Math.round(Math.min(raw.width, raw.height) * 0.12);
  const bg = gaussianBlur(raw, radius);
  let sum = 0;
  for (let i = 0; i < bg.data.length; i++) sum += bg.data[i];
  const mean = sum / bg.data.length;
  const flat = new FloatImage(raw.width, raw.height);
  for (let i = 0; i < flat.data.length; i++) {
    flat.data[i] = Math.max(0.35, bg.data[i] / Math.max(1e-4, mean));
  }
  const sorted = [...raw.data].sort((a, b) => a - b);
  const dark = sorted[Math.floor(sorted.length * 0.01)];
  return { flat, dark };
}

export function runPreprocess(raw: FloatImage, unsharpAmount = 0.9): PreprocessOutput {
  const t0 = performance.now();
  const { flat, dark } = estimateFlatDark(raw);
  const blurRadius = Math.max(2, Math.round(Math.min(raw.width, raw.height) * 0.008));

  const handle = getGpu();
  if (handle) {
    try {
      const { corrected, enhanced } = handle.run(raw, flat, dark, unsharpAmount, blurRadius);
      return { corrected, enhanced, backend: 'webgl2', dark, flat, elapsedMs: performance.now() - t0 };
    } catch (e) {
      console.warn('WebGL2 执行失败，回退 CPU：', e);
    }
  }
  const cpu = preprocessCpu(raw, {
    darkRef: dark,
    flatRef: flat,
    unsharpAmount,
    unsharpRadiusPx: blurRadius,
  });
  return { corrected: cpu.corrected, enhanced: cpu.enhanced, backend: 'cpu', dark, flat, elapsedMs: performance.now() - t0 };
}
