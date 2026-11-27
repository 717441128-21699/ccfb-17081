// 平场校正 + 增强的 CPU 实现（与 WebGL2 着色器同口径，供 Worker/Node 基准使用）
//
// 校正模型：corrected = (raw - dark) / (flat - dark) * meanFlat
// 没有参考片时，dark 取图中最暗 1% 分位，flat 用大尺度低通背景估计。

import { FloatImage } from './image.ts';

/** 可分离盒式模糊（三次盒式近似高斯），大核也能在线性时间完成 */
export function boxBlur(src: FloatImage, radius: number): FloatImage {
  if (radius < 1) return src.clone();
  const r = Math.round(radius);
  const tmp = new FloatImage(src.width, src.height);
  const out = new FloatImage(src.width, src.height);
  const { width: w, height: h, data: s } = src;

  // 水平
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) sum += s[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp.data[row + x] = sum / (2 * r + 1);
      const xOut = Math.min(w - 1, Math.max(0, x - r));
      const xIn = Math.min(w - 1, Math.max(0, x + r + 1));
      sum += s[row + xIn] - s[row + xOut];
    }
  }
  // 垂直
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp.data[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out.data[y * w + x] = sum / (2 * r + 1);
      const yOut = Math.min(h - 1, Math.max(0, y - r));
      const yIn = Math.min(h - 1, Math.max(0, y + r + 1));
      sum += tmp.data[yIn * w + x] - tmp.data[yOut * w + x];
    }
  }
  return out;
}

/** 三次盒式 ≈ 高斯（sigma ≈ radius）。大半径时先降采样再模糊，显著降低大图开销。 */
export function gaussianBlur(src: FloatImage, radius: number): FloatImage {
  // 大半径模糊对降采样不敏感：按半径选 2×/4× 降采样，模糊完再最近邻放大回原尺寸
  const ds = radius >= 20 ? 4 : radius >= 6 ? 2 : 1;
  if (ds > 1 && src.width >= 200 && src.height >= 200) {
    const sw = Math.max(1, Math.floor(src.width / ds));
    const sh = Math.max(1, Math.floor(src.height / ds));
    const small = new FloatImage(sw, sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        small.data[y * sw + x] = src.data[Math.min(src.height - 1, y * ds) * src.width + Math.min(src.width - 1, x * ds)];
      }
    }
    const blurredSmall = gaussianBlur(small, Math.max(1, Math.round(radius / ds)));
    const up = new FloatImage(src.width, src.height);
    for (let y = 0; y < src.height; y++) {
      const sy = Math.min(sh - 1, Math.floor(y / ds));
      for (let x = 0; x < src.width; x++) {
        const sx = Math.min(sw - 1, Math.floor(x / ds));
        up.data[y * src.width + x] = blurredSmall.data[sy * sw + sx];
      }
    }
    return up;
  }
  let img = src;
  for (let i = 0; i < 3; i++) {
    img = boxBlur(img, Math.max(1, Math.round(radius / 2)));
  }
  return img;
}

function percentile(data: Float32Array, p: number): number {
  // 抽样分位数（大图像不必全排序）
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 200_000));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor(sample.length * p))];
}

export interface PreprocessResult {
  corrected: FloatImage;
  enhanced: FloatImage;
  darkLevel: number;
  flatGain: FloatImage;
}

export interface PreprocessOptions {
  /** 外部暗电平参考（单值或同尺寸图） */
  darkRef?: FloatImage | number;
  /** 外部平场参考 */
  flatRef?: FloatImage;
  /** 平场背景估计半径（px），默认取短边的 12% */
  flatRadiusPx?: number;
  /** 增强：unsharp 强度 */
  unsharpAmount?: number;
  /** 增强：unsharp 半径（px） */
  unsharpRadiusPx?: number;
}

/** 平场校正 + unsharp 增强，全程 Float32 */
export function preprocessCpu(raw: FloatImage, opts: PreprocessOptions = {}): PreprocessResult {
  const { width: w, height: h } = raw;
  const darkLevel =
    opts.darkRef === undefined
      ? percentile(raw.data, 0.01)
      : typeof opts.darkRef === 'number'
        ? opts.darkRef
        : meanImage(opts.darkRef);

  // 平场增益：有参考用参考，否则对 (raw-dark) 做大尺度低通
  let flatGain: FloatImage;
  if (opts.flatRef) {
    flatGain = new FloatImage(w, h);
    const refMean = meanImage(opts.flatRef);
    for (let i = 0; i < flatGain.data.length; i++) {
      flatGain.data[i] = (opts.flatRef.data[i] - darkLevel) / Math.max(1e-4, refMean - darkLevel);
    }
  } else {
    const radius = opts.flatRadiusPx ?? Math.round(Math.min(w, h) * 0.12);
    // 平场背景用高斯（三次盒式），保边性影响后续缺陷 top-hat 判定，不能退化为单次盒式
    const bg = gaussianBlur(raw, radius);
    const bgMean = meanImage(bg);
    flatGain = new FloatImage(w, h);
    for (let i = 0; i < flatGain.data.length; i++) {
      flatGain.data[i] = Math.max(0.35, bg.data[i] / Math.max(1e-4, bgMean));
    }
  }

  const corrected = new FloatImage(w, h);
  for (let i = 0; i < corrected.data.length; i++) {
    const v = (raw.data[i] - darkLevel) / Math.max(0.2, flatGain.data[i]);
    corrected.data[i] = Math.max(0, v);
  }

  // unsharp mask：enhanced = corrected + amount * (corrected - blur(corrected))
  const amount = opts.unsharpAmount ?? 0.9;
  const usRadius = opts.unsharpRadiusPx ?? Math.max(2, Math.round(Math.min(w, h) * 0.008));
  const blurred = gaussianBlur(corrected, usRadius);
  const enhanced = new FloatImage(w, h);
  for (let i = 0; i < enhanced.data.length; i++) {
    enhanced.data[i] = Math.max(0, corrected.data[i] + amount * (corrected.data[i] - blurred.data[i]));
  }

  return { corrected, enhanced, darkLevel, flatGain };
}

function meanImage(img: FloatImage): number {
  let s = 0;
  for (let i = 0; i < img.data.length; i++) s += img.data[i];
  return s / img.data.length;
}
