// 平场校正 + 增强的 CPU 参考实现（与 WebGL2 着色器数学一致，Node 评测与无 GPU 回退使用）

import { FloatImage, gaussianBlur } from '../cv/image';

export interface CorrectionOptions {
  flatField?: Float32Array;
  darkField?: Float32Array;
  /** 归一化目标增益（flatField 会先除以此均值） */
  unsharpSigma?: number;
  unsharpAmount?: number;
  /** 输出对比度拉伸的百分位 */
  lowPct?: number;
  highPct?: number;
}

export interface CorrectionResult {
  image: FloatImage;
  ms: number;
}

/** 百分位（最近秩法，采样以控制大帧开销） */
function percentile(data: Float32Array, p: number): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 60000));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  const sorted = sample.sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

export function correctRadiograph(input: FloatImage, opts: CorrectionOptions = {}): CorrectionResult {
  const t0 = performance.now();
  const { width: w, height: h, data } = input;
  const out = new FloatImage(w, h);
  const flat = opts.flatField;
  const dark = opts.darkField;

  // 1) 暗场减除 + 平场增益归一化：out = (raw - dark) / gain * meanGain
  let gainMean = 1;
  if (flat) {
    let s = 0;
    for (let i = 0; i < flat.length; i++) s += flat[i];
    gainMean = s / flat.length;
  }
  for (let i = 0; i < data.length; i++) {
    const d = dark ? dark[i] : 0.028;
    const g = flat ? flat[i] : 1;
    let v = (data[i] - d) / Math.max(0.1, g) * gainMean;
    if (v < 0) v = 0;
    out.data[i] = v;
  }

  // 2) 百分位对比度拉伸
  const lo = percentile(out.data, opts.lowPct ?? 0.01);
  const hi = percentile(out.data, opts.highPct ?? 0.995);
  const span = Math.max(1e-4, hi - lo);
  for (let i = 0; i < out.data.length; i++) {
    out.data[i] = Math.min(1, Math.max(0, (out.data[i] - lo) / span));
  }

  // 3) 非锐化掩膜增强（珠子边缘/细小引信更清楚）
  const sigma = opts.unsharpSigma ?? 2.2;
  const amount = opts.unsharpAmount ?? 0.9;
  if (amount > 0) {
    const blur = gaussianBlur(out, sigma);
    for (let i = 0; i < out.data.length; i++) {
      let v = out.data[i] + amount * (out.data[i] - blur.data[i]);
      if (v < 0) v = 0;
      else if (v > 1) v = 1;
      out.data[i] = v;
    }
  }

  return { image: out, ms: performance.now() - t0 };
}

/** 没有上传平场图时，从片内大尺度模糊估计乘性场 */
export function estimateFlatField(img: FloatImage): Float32Array {
  const blur = gaussianBlur(img, Math.min(img.width, img.height) * 0.12);
  let s = 0;
  for (let i = 0; i < blur.data.length; i++) s += blur.data[i];
  const mean = s / blur.data.length || 1;
  const flat = new Float32Array(blur.data.length);
  for (let i = 0; i < flat.length; i++) flat[i] = blur.data[i] / mean;
  return flat;
}
