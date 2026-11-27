// 灰度透视片容器：Float32 线性亮度 + 8bit 导出；校正链路全部在 Float32 上做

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

  /** 线性亮度 -> 0..255（带可选 gamma），用于显示与 PNG 导出 */
  toUint8(gamma = 0.85): Uint8ClampedArray {
    const out = new Uint8ClampedArray(this.data.length);
    for (let i = 0; i < this.data.length; i++) {
      const v = this.data[i];
      out[i] = Math.round(255 * Math.pow(Math.max(0, Math.min(1, v)), 1 / gamma));
    }
    return out;
  }

  /** RGBA（灰度复制到三通道），供 Canvas/ImageData 使用 */
  toRGBA(gamma = 0.85): Uint8ClampedArray {
    const g = this.toUint8(gamma);
    const out = new Uint8ClampedArray(g.length * 4);
    for (let i = 0; i < g.length; i++) {
      const j = i * 4;
      out[j] = g[i];
      out[j + 1] = g[i];
      out[j + 2] = g[i];
      out[j + 3] = 255;
    }
    return out;
  }

  static fromUint8(u8: Uint8Array | Uint8ClampedArray, width: number, height: number, gamma = 0.85): FloatImage {
    const img = new FloatImage(width, height);
    for (let i = 0; i < u8.length; i++) {
      const g = u8[i] / 255;
      img.data[i] = Math.pow(g, gamma);
    }
    return img;
  }
}

/** 二进制 .xray 容器（头部 JSON + Float32 像素 + 真值 JSON），供导入页下载/上传 */
export interface XrayFile {
  header: {
    imageId: string;
    width: number;
    height: number;
    pxPerMm: number;
    viewAngleRad: number;
    /** 暗电平/平场是否已烘焙进像素（合成片默认烘焙，校正由检测端重做） */
    hasFlatField: boolean;
  };
  pixels: Float32Array;
  truth: unknown;
}

const MAGIC = 'XRAY1';

export function encodeXray(file: XrayFile): ArrayBuffer {
  const truthJson = new TextEncoder().encode(JSON.stringify(file.truth));
  const headerJson = new TextEncoder().encode(JSON.stringify(file.header));
  const pixelBytes = file.pixels.byteLength;
  const total =
    MAGIC.length +
    4 + headerJson.length +
    4 + truthJson.length +
    4 + pixelBytes;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let o = 0;
  for (let i = 0; i < MAGIC.length; i++) u8[o++] = MAGIC.charCodeAt(i);
  dv.setUint32(o, headerJson.length, true); o += 4;
  u8.set(headerJson, o); o += headerJson.length;
  dv.setUint32(o, truthJson.length, true); o += 4;
  u8.set(truthJson, o); o += truthJson.length;
  dv.setUint32(o, pixelBytes, true); o += 4;
  new Uint8Array(buf, o, pixelBytes).set(new Uint8Array(file.pixels.buffer, file.pixels.byteOffset, pixelBytes));
  return buf;
}

export function decodeXray(buf: ArrayBuffer): XrayFile {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let o = 0;
  for (let i = 0; i < MAGIC.length; i++) {
    if (String.fromCharCode(u8[o++]) !== MAGIC[i]) throw new Error('不是有效的 .xray 文件（魔数不匹配）');
  }
  const headerLen = dv.getUint32(o, true); o += 4;
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(o, o + headerLen))); o += headerLen;
  const truthLen = dv.getUint32(o, true); o += 4;
  const truth = JSON.parse(new TextDecoder().decode(u8.subarray(o, o + truthLen))); o += truthLen;
  const pixelLen = dv.getUint32(o, true); o += 4;
  const pixels = new Float32Array(buf.slice(o, o + pixelLen));
  return { header, pixels, truth };
}
