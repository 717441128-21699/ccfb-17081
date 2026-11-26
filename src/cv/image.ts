// 浮点灰度图与基础图像处理（CPU 参考实现，Node 评测与浏览器回退共用）

import { clamp } from './geometry';

export class FloatImage {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;

  constructor(width: number, height: number, data?: Float32Array) {
    this.width = width;
    this.height = height;
    this.data = data ?? new Float32Array(width * height);
  }

  idx(x: number, y: number): number {
    return y * this.width + x;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  get(x: number, y: number): number {
    if (!this.inBounds(x, y)) return 0;
    return this.data[y * this.width + x];
  }

  set(x: number, y: number, v: number): void {
    if (this.inBounds(x, y)) this.data[y * this.width + x] = v;
  }

  clone(): FloatImage {
    return new FloatImage(this.width, this.height, new Float32Array(this.data));
  }

  fill(v: number): void {
    this.data.fill(v);
  }

  /** 双线性采样（越界返回 0） */
  sample(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width - 1 || y >= this.height - 1) return 0;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const i = y0 * this.width + x0;
    const a = this.data[i];
    const b = this.data[i + 1];
    const c = this.data[i + this.width];
    const d = this.data[i + this.width + 1];
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
  }
}

/**
 * 高斯模糊：小 σ 走精确可分离核；大 σ 用三次盒式模糊逼近（Wells），
 * 盒半径与 σ 解耦，耗时与半径无关，适合大帧实时处理。
 */
export function gaussianBlur(src: FloatImage, sigma: number): FloatImage {
  if (sigma <= 0.01) return src.clone();
  const { width: w, height: h, data: s } = src;

  if (sigma < 1.6) {
    const radius = Math.max(1, Math.ceil(sigma * 2.5));
    const kernel = new Float32Array(radius * 2 + 1);
    let norm = 0;
    for (let i = -radius; i <= radius; i++) {
      const v = Math.exp(-(i * i) / (2 * sigma * sigma));
      kernel[i + radius] = v;
      norm += v;
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= norm;
    const tmp = new FloatImage(w, h);
    const out = new FloatImage(w, h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = clamp(x + k, 0, w - 1);
          acc += s[row + xx] * kernel[k + radius];
        }
        tmp.data[row + x] = acc;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          const yy = clamp(y + k, 0, h - 1);
          acc += tmp.data[yy * w + x] * kernel[k + radius];
        }
        out.data[y * w + x] = acc;
      }
    }
    return out;
  }

  // 三次盒式逼近：盒半径 r ≈ sqrt(σ²/3)
  const r = Math.max(1, Math.round(Math.sqrt((sigma * sigma) / 3)));
  let cur = src.clone();
  for (let pass = 0; pass < 3; pass++) {
    const tmp = new FloatImage(w, h);
    const out = new FloatImage(w, h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += cur.data[row + clamp(k, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp.data[row + x] = sum / (2 * r + 1);
        sum += cur.data[row + clamp(x + r + 1, 0, w - 1)] - cur.data[row + clamp(x - r, 0, w - 1)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += tmp.data[clamp(k, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out.data[y * w + x] = sum / (2 * r + 1);
        sum += tmp.data[clamp(y + r + 1, 0, h - 1) * w + x] - tmp.data[clamp(y - r, 0, h - 1) * w + x];
      }
    }
    cur = out;
  }
  return cur;
}

/** Otsu 阈值（输入通常为 0..1 图，返回阈值） */
export function otsuThreshold(img: FloatImage, bins = 256): number {
  const hist = new Float64Array(bins);
  for (let i = 0; i < img.data.length; i++) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor(img.data[i] * bins)));
    hist[b]++;
  }
  const total = img.data.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = i;
    }
  }
  return threshold / bins;
}

export interface ConnectedComponent {
  label: number;
  pixels: number; // 像素数
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
}

/** 4-邻域连通域（两遍并查集），mask 为二值 Uint8 */
export function connectedComponents(mask: Uint8Array, width: number, height: number): ConnectedComponent[] {
  const n = width * height;
  const labels = new Int32Array(n);
  const parent: number[] = [0];

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const nx = parent[x];
      parent[x] = r;
      x = nx;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  let next = 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const up = y > 0 && mask[i - width] ? find(labels[i - width]) : 0;
      const left = x > 0 && mask[i - 1] ? find(labels[i - 1]) : 0;
      if (!up && !left) {
        labels[i] = next;
        parent[next] = next;
        next++;
      } else if (up && !left) {
        labels[i] = up;
      } else if (!up && left) {
        labels[i] = left;
      } else {
        labels[i] = Math.min(up, left);
        union(up, left);
      }
    }
  }

  const comps = new Map<number, ConnectedComponent>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!labels[i]) continue;
      const root = find(labels[i]);
      let c = comps.get(root);
      if (!c) {
        c = { label: root, pixels: 0, minX: x, minY: y, maxX: x, maxY: y, cx: 0, cy: 0 };
        comps.set(root, c);
      }
      c.pixels++;
      c.minX = Math.min(c.minX, x);
      c.maxX = Math.max(c.maxX, x);
      c.minY = Math.min(c.minY, y);
      c.maxY = Math.max(c.maxY, y);
      c.cx += x;
      c.cy += y;
    }
  }
  const out = [...comps.values()];
  for (const c of out) {
    c.cx /= c.pixels;
    c.cy /= c.pixels;
  }
  return out.sort((a, b) => b.pixels - a.pixels);
}

/**
 * 二值图距离变换（Felzenszwalb 一维抛物线下界，欧氏距离平方）
 * 返回每个像素到最近零像素的欧氏距离。
 */
export function distanceTransform(mask: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height;
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = mask[i] ? Infinity : 0;
  const d = new Float32Array(n);
  const v = new Int32Array(Math.max(width, height));
  const z = new Float64Array(Math.max(width, height) + 1);

  const edt1d = (g: Float32Array, out1: Float32Array, len: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = ((g[q] + q * q) - (g[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((g[q] + q * q) - (g[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const dv = q - v[k];
      out1[q] = dv * dv + g[v[k]];
    }
  };

  for (let y = 0; y < height; y++) edt1d(f.subarray(y * width, y * width + width), d.subarray(y * width, y * width + width), width);
  for (let x = 0; x < width; x++) {
    const col = new Float32Array(height);
    const colOut = new Float32Array(height);
    for (let y = 0; y < height; y++) col[y] = d[y * width + x];
    edt1d(col, colOut, height);
    for (let y = 0; y < height; y++) d[y * width + x] = colOut[y];
  }
  for (let i = 0; i < n; i++) d[i] = Math.sqrt(d[i]);
  return d;
}

/** 非极大值抑制（3x3），返回局部极大点坐标 */
export function localMaxima(img: FloatImage, minSpacing: number, threshold: number): { x: number; y: number; v: number }[] {
  const { width: w, height: h, data } = img;
  const raw: { x: number; y: number; v: number }[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = data[i];
      if (v < threshold) continue;
      if (v >= data[i - 1] && v >= data[i + 1] && v >= data[i - w] && v >= data[i + w]
        && v >= data[i - w - 1] && v >= data[i - w + 1] && v >= data[i + w - 1] && v >= data[i + w + 1]) {
        raw.push({ x, y, v });
      }
    }
  }
  raw.sort((a, b) => b.v - a.v);
  const kept: { x: number; y: number; v: number }[] = [];
  const r2 = minSpacing * minSpacing;
  for (const p of raw) {
    let ok = true;
    for (const q of kept) {
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      if (dx * dx + dy * dy < r2) {
        ok = false;
        break;
      }
    }
    if (ok) kept.push(p);
  }
  return kept;
}

/** 区域均值/标准差 */
export function regionStats(img: FloatImage, cx: number, cy: number, r: number): { mean: number; sd: number; min: number; max: number } {
  let sum = 0;
  let sum2 = 0;
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(img.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(img.height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > r2) continue;
      const v = img.get(x, y);
      sum += v;
      sum2 += v * v;
      min = Math.min(min, v);
      max = Math.max(max, v);
      count++;
    }
  }
  if (count === 0) return { mean: 0, sd: 0, min: 0, max: 0 };
  const mean = sum / count;
  return { mean, sd: Math.sqrt(Math.max(0, sum2 / count - mean * mean)), min, max };
}

/** 8 位灰度 ImageData（用于 Canvas 显示） */
export function toImageData(img: FloatImage, contrast = 1, brightness = 0): ImageData {
  const out = new ImageData(img.width, img.height);
  for (let i = 0; i < img.data.length; i++) {
    const v = clamp(img.data[i] * contrast + brightness, 0, 1) * 255;
    out.data[i * 4] = v;
    out.data[i * 4 + 1] = v;
    out.data[i * 4 + 2] = v;
    out.data[i * 4 + 3] = 255;
  }
  return out;
}
