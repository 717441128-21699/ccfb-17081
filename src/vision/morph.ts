// 二值/灰度形态学与连通域（4-邻接，两遍并查集），供珠子斑点与装药缺陷分割使用

import { FloatImage } from './image.ts';

export interface Blob {
  id: number;
  pixels: number[];
  /** 质心（亚像素，灰度加权） */
  cx: number;
  cy: number;
  /** 像素数 */
  area: number;
  /** 灰度质量（sum of intensity over blob） */
  mass: number;
  /** 峰值 */
  peak: number;
  /** 外接框 */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

class DSU {
  parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[x] !== r) {
      const nx = this.parent[x];
      this.parent[x] = r;
      x = nx;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[rb] = ra;
  }
}

/** 对布尔掩码求连通域，并从灰度图计算加权质心/质量 */
export function connectedComponents(mask: Uint8Array, w: number, h: number, gray: Float32Array): Blob[] {
  const labels = new Int32Array(w * h).fill(-1);
  const dsu = new DSU(w * h);
  let next = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const up = y > 0 && mask[i - w] ? labels[i - w] : -1;
      const left = x > 0 && mask[i - 1] ? labels[i - 1] : -1;
      if (up < 0 && left < 0) {
        labels[i] = next++;
      } else if (up >= 0 && left < 0) {
        labels[i] = dsu.find(up);
      } else if (up < 0 && left >= 0) {
        labels[i] = dsu.find(left);
      } else {
        dsu.union(up, left);
        labels[i] = dsu.find(up);
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] < 0) continue;
    const root = dsu.find(labels[i]);
    let g = groups.get(root);
    if (!g) {
      g = [];
      groups.set(root, g);
    }
    g.push(i);
  }

  const blobs: Blob[] = [];
  let bid = 0;
  for (const pixels of groups.values()) {
    let sx = 0, sy = 0, mass = 0, peak = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (const i of pixels) {
      const x = i % w;
      const y = (i / w) | 0;
      const v = gray[i];
      sx += x * v;
      sy += y * v;
      mass += v;
      if (v > peak) peak = v;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    blobs.push({
      id: bid++,
      pixels,
      cx: mass > 0 ? sx / mass : 0,
      cy: mass > 0 ? sy / mass : 0,
      area: pixels.length,
      mass,
      peak,
      minX, maxX, minY, maxY,
    });
  }
  return blobs;
}

/** 灰度图局部极大值（8 邻域，窗口半径 r，值需 >= minVal） */
export function localMaxima(img: FloatImage, r: number, minVal: number): { x: number; y: number; v: number }[] {
  const { width: w, height: h, data } = img;
  const out: { x: number; y: number; v: number }[] = [];
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      const i = y * w + x;
      const v = data[i];
      if (v < minVal) continue;
      let isMax = true;
      for (let dy = -r; dy <= r && isMax; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (data[(y + dy) * w + (x + dx)] > v + 1e-9) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) out.push({ x, y, v });
    }
  }
  return out;
}

/** 3x3 膨胀（掩码） */
export function dilate3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = 1;
        }
      }
    }
  }
  return out;
}

/** 3x3 腐蚀（掩码） */
export function erode3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let all = true;
      for (let dy = -1; dy <= 1 && all; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || !mask[ny * w + nx]) {
            all = false;
            break;
          }
        }
      }
      if (all) out[y * w + x] = 1;
    }
  }
  return out;
}

/** 圆形结构元形态学开运算（去小连通块的近似实现） */
export function openCircle(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  let m = mask;
  const times = Math.max(1, Math.round(radius));
  for (let i = 0; i < times; i++) m = erode3(m, w, h);
  for (let i = 0; i < times; i++) m = dilate3(m, w, h);
  return m;
}

/** 鲁棒阈值：基于掩码内灰度的中位数 + k*MAD */
export function madThreshold(data: Float32Array, regionMask: Uint8Array | null, k: number): number {
  const vals: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (!regionMask || regionMask[i]) vals.push(data[i]);
  }
  vals.sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)];
  const dev = vals.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = dev[Math.floor(dev.length / 2)] || 1e-6;
  return med + k * 1.4826 * mad;
}
