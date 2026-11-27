// WebGL2 平场校正 + unsharp 增强：与 preprocessCpu 同口径，全部在 GPU 浮点纹理上完成
// 流水线：raw 纹理 -> 校正 pass -> 高斯模糊（水平/垂直分离，两遍×三轮）-> unsharp pass -> 读回

import { FloatImage } from './image.ts';
import { preprocessCpu, type PreprocessResult } from './preprocess.ts';

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG_CORRECT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_raw;
uniform sampler2D u_flat;
uniform float u_dark;
out vec4 outColor;
void main() {
  float raw = texture(u_raw, v_uv).r;
  float gain = texture(u_flat, v_uv).r;
  float v = (raw - u_dark) / max(0.2, gain);
  outColor = vec4(max(0.0, v), 0.0, 0.0, 1.0);
}`;

const FRAG_BLUR = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;
uniform vec2 u_dir;   // (1/w,0) 或 (0,1/h)
uniform int u_radius;
out vec4 outColor;
void main() {
  float sum = 0.0;
  float wsum = 0.0;
  for (int k = -32; k <= 32; k++) {
    if (k < -u_radius || k > u_radius) continue;
    float w = 1.0;
    sum += texture(u_src, v_uv + u_dir * float(k)).r * w;
    wsum += w;
  }
  outColor = vec4(sum / wsum, 0.0, 0.0, 1.0);
}`;

const FRAG_UNSHARP = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_corrected;
uniform sampler2D u_blur;
uniform float u_amount;
out vec4 outColor;
void main() {
  float c = texture(u_corrected, v_uv).r;
  float b = texture(u_blur, v_uv).r;
  outColor = vec4(max(0.0, c + u_amount * (c - b)), 0.0, 0.0, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('着色器编译失败: ' + log);
  }
  return sh;
}

function program(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('着色器链接失败: ' + gl.getProgramInfoLog(p));
  }
  return p;
}

class GlPipeline {
  private gl: WebGL2RenderingContext;
  private vao: WebGLVertexArrayObject;
  private pCorrect: WebGLProgram;
  private pBlur: WebGLProgram;
  private pUnsharp: WebGLProgram;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('当前环境不支持 WebGL2');
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('不支持浮点渲染目标（EXT_color_buffer_float）');
    }
    this.gl = gl;
    this.pCorrect = program(gl, FRAG_CORRECT);
    this.pBlur = program(gl, FRAG_BLUR);
    this.pUnsharp = program(gl, FRAG_UNSHARP);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    for (const p of [this.pCorrect, this.pBlur, this.pUnsharp]) {
      const loc = gl.getAttribLocation(p, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
    this.vao = vao;
  }

  private makeTex(w: number, h: number, data?: Float32Array): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT,
      data ? new Float32Array(data.buffer, data.byteOffset, data.length) : null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private makeFbo(tex: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('浮点帧缓冲不完整');
    }
    return fbo;
  }

  private drawTo(tex: WebGLTexture, w: number, h: number): void {
    const gl = this.gl;
    const fbo = this.makeFbo(tex);
    gl.viewport(0, 0, w, h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.deleteFramebuffer(fbo);
  }

  run(raw: FloatImage, flat: FloatImage, dark: number, unsharpAmount: number, blurRadius: number): { corrected: FloatImage; enhanced: FloatImage } {
    const gl = this.gl;
    const { width: w, height: h } = raw;

    const texRaw = this.makeTex(w, h, raw.data);
    const texFlat = this.makeTex(w, h, flat.data);
    const texCorrected = this.makeTex(w, h);
    const texTmpA = this.makeTex(w, h);
    const texTmpB = this.makeTex(w, h);

    // 1) 校正
    gl.useProgram(this.pCorrect);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texRaw);
    gl.uniform1i(gl.getUniformLocation(this.pCorrect, 'u_raw'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texFlat);
    gl.uniform1i(gl.getUniformLocation(this.pCorrect, 'u_flat'), 1);
    gl.uniform1f(gl.getUniformLocation(this.pCorrect, 'u_dark'), dark);
    this.drawTo(texCorrected, w, h);

    // 2) 三轮可分离盒式模糊（与 CPU 的三次盒式一致），半径钳制到着色器循环上限 32
    const r = Math.min(32, Math.max(1, Math.round(blurRadius / 2)));
    let src = texCorrected;
    for (let pass = 0; pass < 3; pass++) {
      // 水平
      gl.useProgram(this.pBlur);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.uniform1i(gl.getUniformLocation(this.pBlur, 'u_src'), 0);
      gl.uniform2f(gl.getUniformLocation(this.pBlur, 'u_dir'), 1 / w, 0);
      gl.uniform1i(gl.getUniformLocation(this.pBlur, 'u_radius'), r);
      this.drawTo(texTmpA, w, h);
      // 垂直
      gl.bindTexture(gl.TEXTURE_2D, texTmpA);
      gl.uniform2f(gl.getUniformLocation(this.pBlur, 'u_dir'), 0, 1 / h);
      this.drawTo(texTmpB, w, h);
      src = texTmpB;
    }
    const texBlur = src;

    // 3) unsharp
    gl.useProgram(this.pUnsharp);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texCorrected);
    gl.uniform1i(gl.getUniformLocation(this.pUnsharp, 'u_corrected'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texBlur);
    gl.uniform1i(gl.getUniformLocation(this.pUnsharp, 'u_blur'), 1);
    gl.uniform1f(gl.getUniformLocation(this.pUnsharp, 'u_amount'), unsharpAmount);
    const texEnhanced = this.makeTex(w, h);
    this.drawTo(texEnhanced, w, h);

    // 4) 读回
    const corrected = new FloatImage(w, h);
    const enhanced = new FloatImage(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.makeFbo(texCorrected));
    gl.readPixels(0, 0, w, h, gl.RED, gl.FLOAT, corrected.data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.makeFbo(texEnhanced));
    gl.readPixels(0, 0, w, h, gl.RED, gl.FLOAT, enhanced.data);
    // WebGL 纹理原点在左下，翻转 y
    flipY(corrected);
    flipY(enhanced);

    for (const t of [texRaw, texFlat, texCorrected, texTmpA, texTmpB, texEnhanced]) gl.deleteTexture(t);
    return { corrected, enhanced };
  }

  dispose(): void {
    const gl = this.gl;
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  }
}

function flipY(img: FloatImage): void {
  const { width: w, height: h, data } = img;
  const row = new Float32Array(w);
  for (let y = 0; y < h / 2; y++) {
    const a = y * w;
    const b = (h - 1 - y) * w;
    row.set(data.subarray(a, a + w));
    data.copyWithin(a, b, b + w);
    data.set(row, b);
  }
}

export interface GpuPreprocessHandle {
  run(raw: FloatImage, flat: FloatImage, dark: number, unsharpAmount: number, blurRadius: number): { corrected: FloatImage; enhanced: FloatImage };
  dispose(): void;
  readonly backend: 'webgl2';
}

export function createGpuPreprocessor(canvas: HTMLCanvasElement): GpuPreprocessHandle {
  const pipe = new GlPipeline(canvas);
  return {
    backend: 'webgl2',
    run: (raw, flat, dark, amount, radius) => pipe.run(raw, flat, dark, amount, radius),
    dispose: () => pipe.dispose(),
  };
}

export function isWebGL2Supported(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return false;
    return !!gl.getExtension('EXT_color_buffer_float');
  } catch {
    return false;
  }
}

/**
 * 统一入口：优先 WebGL2，失败回退 CPU。
 * flat/dark 的估计在 CPU 端完成（一次大模糊，便宜），GPU 只负责逐像素校正与增强。
 */
export function preprocessAuto(
  raw: FloatImage,
  gpu: GpuPreprocessHandle | null,
  opts: { dark: number; flat: FloatImage; unsharpAmount: number; blurRadius: number },
): PreprocessResult {
  if (gpu) {
    try {
      const { corrected, enhanced } = gpu.run(raw, opts.flat, opts.dark, opts.unsharpAmount, opts.blurRadius);
      return { corrected, enhanced, darkLevel: opts.dark, flatGain: opts.flat };
    } catch (e) {
      console.warn('WebGL2 预处理失败，回退 CPU：', e);
    }
  }
  return preprocessCpu(raw, {
    darkRef: opts.dark,
    flatRef: opts.flat,
    unsharpAmount: opts.unsharpAmount,
    unsharpRadiusPx: opts.blurRadius,
  });
}
