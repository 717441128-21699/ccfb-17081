// WebGL2 平场校正 + 高斯模糊 + 非锐化增强管线
// 与 correction.ts 的 CPU 参考实现数学一致；初始化失败时上层回退到 CPU。

const QUAD_VS = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FLAT_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_raw;
uniform sampler2D u_flat;
uniform sampler2D u_dark;
uniform float u_gainMean;
uniform float u_lo;
uniform float u_hi;
out vec4 outColor;
void main() {
  float raw = texture(u_raw, v_uv).r;
  float gain = texture(u_flat, v_uv).r;
  float dark = texture(u_dark, v_uv).r;
  float v = (raw - dark) / max(gain, 0.1) * u_gainMean;
  v = clamp((v - u_lo) / max(u_hi - u_lo, 1e-4), 0.0, 1.0);
  outColor = vec4(v, v, v, 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_img;
uniform vec2 u_texel;
uniform vec2 u_dir;
uniform int u_radius;
out vec4 outColor;
void main() {
  float sigma = max(float(u_radius) / 3.0, 0.0001);
  float acc = 0.0;
  float wsum = 0.0;
  for (int k = -32; k <= 32; k++) {
    if (k < -u_radius || k > u_radius) continue;
    float w = exp(-float(k * k) / (2.0 * sigma * sigma));
    vec2 off = u_texel * u_dir * float(k);
    acc += texture(u_img, v_uv + off).r * w;
    wsum += w;
  }
  float v = acc / wsum;
  outColor = vec4(v, v, v, 1.0);
}`;

const UNSHARP_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_img;
uniform sampler2D u_blur;
uniform float u_amount;
out vec4 outColor;
void main() {
  float v = texture(u_img, v_uv).r;
  float b = texture(u_blur, v_uv).r;
  v = clamp(v + u_amount * (v - b), 0.0, 1.0);
  outColor = vec4(v, v, v, 1.0);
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

function program(gl: WebGL2RenderingContext, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, QUAD_VS));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('着色器链接失败: ' + gl.getProgramInfoLog(p));
  }
  return p;
}

function makeTex(gl: WebGL2RenderingContext, w: number, h: number): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, w, h);
  return t;
}

export interface GpuCorrectionParams {
  flatField: Float32Array;
  darkField: Float32Array;
  gainMean: number;
  lo: number;
  hi: number;
  unsharpSigma: number;
  unsharpAmount: number;
}

export class GpuCorrector {
  readonly gl: WebGL2RenderingContext;
  private flatProg: WebGLProgram;
  private blurProg: WebGLProgram;
  private unsharpProg: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private texRaw: WebGLTexture;
  private texFlat: WebGLTexture;
  private texDark: WebGLTexture;
  private texA: WebGLTexture;
  private texB: WebGLTexture;
  private fbo: WebGLFramebuffer;
  readonly width: number;
  readonly height: number;

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('当前环境不支持 WebGL2');
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('缺少 EXT_color_buffer_float，无法渲染浮点纹理');
    }
    this.gl = gl;
    this.width = width;
    this.height = height;
    this.flatProg = program(gl, FLAT_FS);
    this.blurProg = program(gl, BLUR_FS);
    this.unsharpProg = program(gl, UNSHARP_FS);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.texRaw = makeTex(gl, width, height);
    this.texFlat = makeTex(gl, width, height);
    this.texDark = makeTex(gl, width, height);
    this.texA = makeTex(gl, width, height);
    this.texB = makeTex(gl, width, height);
    this.fbo = gl.createFramebuffer()!;
  }

  private upload(tex: WebGLTexture, data: Float32Array) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, this.height, gl.RED, gl.FLOAT, data);
  }

  private bindOutput(tex: WebGLTexture) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, this.width, this.height);
  }

  private uniformLocation(p: WebGLProgram, name: string) {
    return this.gl.getUniformLocation(p, name);
  }

  /** 执行完整校正管线，结果读回到 Float32Array（R 通道，0..1） */
  process(raw: Float32Array, params: GpuCorrectionParams): { data: Float32Array; ms: number } {
    const gl = this.gl;
    const t0 = performance.now();
    this.upload(this.texRaw, raw);
    this.upload(this.texFlat, params.flatField);
    this.upload(this.texDark, params.darkField);

    // Pass 1: 暗场/平场 + 拉伸 -> texA
    gl.useProgram(this.flatProg);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texRaw);
    gl.uniform1i(this.uniformLocation(this.flatProg, 'u_raw'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texFlat);
    gl.uniform1i(this.uniformLocation(this.flatProg, 'u_flat'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.texDark);
    gl.uniform1i(this.uniformLocation(this.flatProg, 'u_dark'), 2);
    gl.uniform1f(this.uniformLocation(this.flatProg, 'u_gainMean'), params.gainMean);
    gl.uniform1f(this.uniformLocation(this.flatProg, 'u_lo'), params.lo);
    gl.uniform1f(this.uniformLocation(this.flatProg, 'u_hi'), params.hi);
    this.bindOutput(this.texA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2/3: 可分离高斯（半径按 3σ 截断，着色器上限 32）
    const radius = Math.min(32, Math.max(1, Math.ceil(params.unsharpSigma * 3)));
    gl.useProgram(this.blurProg);
    gl.uniform2f(this.uniformLocation(this.blurProg, 'u_texel'), 1 / this.width, 1 / this.height);
    gl.uniform1i(this.uniformLocation(this.blurProg, 'u_radius'), radius);
    // 水平 -> texB
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.uniform1i(this.uniformLocation(this.blurProg, 'u_img'), 0);
    gl.uniform2f(this.uniformLocation(this.blurProg, 'u_dir'), 1, 0);
    this.bindOutput(this.texB);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 垂直 -> texB 自身不可同时读写，先写 texA 的备份不行；输出到默认前再交换：用 texRaw 已上传完，可复用 texRaw 当临时
    gl.bindTexture(gl.TEXTURE_2D, this.texB);
    gl.uniform1i(this.uniformLocation(this.blurProg, 'u_img'), 0);
    gl.uniform2f(this.uniformLocation(this.blurProg, 'u_dir'), 0, 1);
    this.bindOutput(this.texRaw);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 4: 非锐化 -> texA
    gl.useProgram(this.unsharpProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.uniform1i(this.uniformLocation(this.unsharpProg, 'u_img'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texRaw);
    gl.uniform1i(this.uniformLocation(this.unsharpProg, 'u_blur'), 1);
    gl.uniform1f(this.uniformLocation(this.unsharpProg, 'u_amount'), params.unsharpAmount);
    this.bindOutput(this.texA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const out = new Float32Array(this.width * this.height);
    gl.readPixels(0, 0, this.width, this.height, gl.RED, gl.FLOAT, out);
    // WebGL 纹理原点在左下，行序需要翻转
    const flipped = new Float32Array(out.length);
    const rowBytes = this.width;
    for (let y = 0; y < this.height; y++) {
      flipped.set(out.subarray((this.height - 1 - y) * rowBytes, (this.height - y) * rowBytes), y * rowBytes);
    }
    return { data: flipped, ms: performance.now() - t0 };
  }

  dispose(): void {
    const gl = this.gl;
    [this.texRaw, this.texFlat, this.texDark, this.texA, this.texB].forEach((t) => gl.deleteTexture(t));
    gl.deleteFramebuffer(this.fbo);
    gl.deleteProgram(this.flatProg);
    gl.deleteProgram(this.blurProg);
    gl.deleteProgram(this.unsharpProg);
    gl.deleteVertexArray(this.vao);
  }
}

export function isWebGL2Available(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}
