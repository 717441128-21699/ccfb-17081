// 合成 X 光透视片发生器：物理化投影 + 平场/暗场/噪声退化 + 装填缺陷注入，全部带真值

import type {
  DefectRecord,
  RadiographFrame,
  RadiographPair,
  ShellDesign,
  ShellTruth,
  TruthProjection,
} from '../types';
import { FloatImage } from '../cv/image';
import { rotateY, sphToCart, TAU, type Vec3 } from '../cv/geometry';
import { Rng, hashSeed } from './rng';

interface WorldBead {
  id: number;
  ring: number;
  pos: Vec3; // 弹体局部坐标（像素），z 正方向朝向相机
  radius: number;
  amp: number;
}

interface Blob {
  x: number;
  y: number;
  r: number;
}

interface ShellWorld {
  shellId: number;
  cx: number;
  cy: number;
  R: number;
  caliber: 'S' | 'M' | 'L';
  beads: WorldBead[];
  voids: Blob[];
  cakes: Blob[];
  fuseBroken: boolean;
  fuseGapY: number; // 断裂处局部 y
  fusePath: { x: number; y: number }[];
  defects: DefectRecord[];
  design: ShellDesign;
}

export interface GenerateOptions {
  shells?: number; // 默认 20
  cols?: number; // 默认 5
  /** 各缺陷注入概率（按弹独立抽样，可叠加） */
  rates?: Partial<Record<'missing' | 'shift' | 'crowd' | 'void' | 'cake' | 'fuseBreak', number>>;
  noiseLevel?: number; // 默认 1
  flatFieldLevel?: number; // 默认 1
}

const DEFAULT_RATES = {
  missing: 0.3,
  shift: 0.35,
  crowd: 0.2,
  void: 0.25,
  cake: 0.2,
  fuseBreak: 0.12,
};

// ---------------- 缺陷注入 ----------------

function injectDefects(world: ShellWorld, design: ShellDesign, rng: Rng, rates: Required<GenerateOptions['rates']> & Record<string, number>): void {
  const defects: DefectRecord[] = world.defects;
  const alive = new Map(world.beads.map((b) => [b.id, b]));

  // 缺珠：每弹 1~3 颗
  if (rng.next() < rates.missing) {
    const n = rng.int(1, Math.min(3, Math.floor(world.beads.length * 0.08)));
    const candidates = [...alive.keys()];
    for (let k = 0; k < n && candidates.length; k++) {
      const id = rng.pick(candidates);
      const idx = candidates.indexOf(id);
      candidates.splice(idx, 1);
      const bead = alive.get(id)!;
      alive.delete(id);
      defects.push({
        type: 'missing',
        beadId: id,
        ring: bead.ring,
        x: world.cx + bead.pos.x,
        y: world.cy + bead.pos.y,
        detail: `设计第 ${bead.ring + 1} 环缺珠`,
      });
    }
  }

  // 移位：方位角偏移 0.55~0.85 间隔 + 径向层扰动 10%~18%。
  // 径向分量改变珠子的球层半径，在双视角三维重建后表现为到弹心距离的稳定偏差，
  // 不会被环内方位配对吸收；方位分量保证单视角也有一定可读性。
  if (rng.next() < rates.shift) {
    const n = rng.int(1, 2);
    const ids = [...alive.keys()];
    for (let k = 0; k < n && ids.length; k++) {
      const bead = alive.get(rng.pick(ids))!;
      const ringDef = design.rings[bead.ring];
      const spacing = TAU / ringDef.count;
      const dir = rng.bool() ? 1 : -1;
      const mag = spacing * rng.range(0.55, 0.85);
      const layerR0 = Math.hypot(bead.pos.x, bead.pos.y, bead.pos.z);
      const theta = Math.acos(Math.max(-1, Math.min(1, bead.pos.y / layerR0)));
      let phi = Math.atan2(bead.pos.z, bead.pos.x) + dir * mag;
      phi = ((phi % TAU) + TAU) % TAU;
      const radialFrac = rng.range(0.1, 0.18) * (rng.bool() ? 1 : -1);
      const layerR = layerR0 * (1 + radialFrac);
      const np = sphToCart(layerR, theta, phi);
      bead.pos = np;
      defects.push({
        type: 'shift',
        beadId: bead.id,
        ring: bead.ring,
        x: world.cx + np.x,
        y: world.cy + np.y,
        detail: `方位角移位 ${(mag / spacing).toFixed(2)} 个设计间隔`,
      });
      ids.splice(ids.indexOf(bead.id), 1);
    }
  }

  // 挤堆：同一环上 3 颗相邻珠挤到 ±0.18 间隔范围内
  if (rng.next() < rates.crowd) {
    const ringIdx = rng.int(1, design.rings.length - 2);
    const ringBeads = [...alive.values()].filter((b) => b.ring === ringIdx);
    if (ringBeads.length >= 5) {
      const start = rng.int(0, ringBeads.length - 3);
      const targets = ringBeads.slice(start, start + 3);
      const center = targets[1];
      const layerR = Math.hypot(center.pos.x, center.pos.y, center.pos.z);
      const theta = Math.acos(Math.max(-1, Math.min(1, center.pos.y / layerR)));
      const phiC = Math.atan2(center.pos.z, center.pos.x);
      const spacing = TAU / design.rings[ringIdx].count;
      targets.forEach((b, i) => {
        const off = (i - 1) * spacing * 0.18;
        b.pos = sphToCart(layerR, theta, phiC + off);
      });
      defects.push({
        type: 'crowd',
        ring: ringIdx,
        x: world.cx + center.pos.x,
        y: world.cy + center.pos.y,
        detail: `第 ${ringIdx + 1} 环 3 颗珠挤堆`,
      });
    }
  }

  // 开爆药空洞 / 结块
  const chargeR = design.chargeRadiusPx;
  if (rng.next() < rates.void) {
    const n = rng.int(1, 2);
    for (let k = 0; k < n; k++) {
      const a = rng.range(0, TAU);
      const rr = rng.range(0, chargeR * 0.55);
      const blob = { x: Math.cos(a) * rr, y: Math.sin(a) * rr, r: rng.range(chargeR * 0.16, chargeR * 0.3) };
      world.voids.push(blob);
      defects.push({
        type: 'void',
        x: world.cx + blob.x,
        y: world.cy + blob.y,
        detail: `开爆药空洞 r=${blob.r.toFixed(1)}px`,
      });
    }
  }
  if (rng.next() < rates.cake) {
    const n = rng.int(1, 2);
    for (let k = 0; k < n; k++) {
      const a = rng.range(0, TAU);
      const rr = rng.range(0, chargeR * 0.5);
      const blob = { x: Math.cos(a) * rr, y: Math.sin(a) * rr, r: rng.range(chargeR * 0.14, chargeR * 0.26) };
      world.cakes.push(blob);
      defects.push({
        type: 'cake',
        x: world.cx + blob.x,
        y: world.cy + blob.y,
        detail: `开爆药结块 r=${blob.r.toFixed(1)}px`,
      });
    }
  }

  // 引信断裂
  if (rng.next() < rates.fuseBreak) {
    world.fuseBroken = true;
    world.fuseGapY = rng.range(world.R * 0.45, world.R * 0.75);
    defects.push({
      type: 'fuse_break',
      x: world.cx,
      y: world.cy + world.fuseGapY,
      detail: '引信通道中断，判定哑弹风险',
    });
  }

  world.beads = [...alive.values()];
}

// ---------------- 渲染 ----------------

function addGaussian(img: FloatImage, cx: number, cy: number, sigma: number, amp: number): void {
  const r = Math.ceil(sigma * 2.5);
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(img.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(img.height - 1, Math.ceil(cy + r));
  const twoSig2 = 2 * sigma * sigma;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r) continue;
      img.data[y * img.width + x] += amp * Math.exp(-d2 / twoSig2);
    }
  }
}

function renderFrame(worlds: ShellWorld[], width: number, height: number, view: 'A' | 'B', rng: Rng): FloatImage {
  const img = new FloatImage(width, height);
  img.fill(0.05); // 背景基线灰度

  for (const w of worlds) {
    const rot = view === 'B' ? Math.PI / 2 : 0;
    // 球壳壁：软边圆环（真实 X 光中球壳为强吸收边界，整周连续可见）
    for (let a = 0; a < TAU; a += 0.015) {
      const px = w.cx + w.R * Math.cos(a);
      const py = w.cy + w.R * Math.sin(a);
      addGaussian(img, px, py, 2.6, 0.16);
      addGaussian(img, px, py, 1.1, 0.1);
    }
    // 开爆药基底（软边密度团）
    const cr = w.design.chargeRadiusPx;
    addGaussian(img, w.cx, w.cy, cr * 0.9, 0.2);
    addGaussian(img, w.cx, w.cy, cr * 0.55, 0.08);
    // 结块（高密度）与空洞（低密度）
    for (const c of w.cakes) addGaussian(img, w.cx + c.x, w.cy + c.y, c.r, 0.16);
    for (const v of w.voids) addGaussian(img, w.cx + v.x, w.cy + v.y, v.r, -0.17);

    // 引信通道：从弹壁下缘连到开爆药
    const yTop = cr * 0.9;
    const yBottom = w.R * 0.97;
    const tubeSigma = w.design.fuseTubeWidth / 2;
    const drawFuseSegment = (ya: number, yb: number) => {
      for (let y = ya; y <= yb; y += 1.2) {
        addGaussian(img, w.cx, w.cy + y, tubeSigma, 0.42);
      }
    };
    if (w.fuseBroken) {
      const gapHalf = rng.range(3.5, 5.5);
      drawFuseSegment(yTop, w.fuseGapY - gapHalf);
      drawFuseSegment(w.fuseGapY + gapHalf, yBottom);
    } else {
      drawFuseSegment(yTop, yBottom);
    }

    // 效果珠：沿视线深度调亮度，前后层可叠加
    const layerR = w.R * w.design.beads[0].r;
    for (const bead of w.beads) {
      const p = rot ? rotateY(bead.pos, rot) : bead.pos;
      const depthFactor = 0.78 + 0.22 * ((p.z / layerR + 1) / 2); // 后层暗 ~22%
      const sigma = bead.radius * 0.82;
      addGaussian(img, w.cx + p.x, w.cy + p.y, sigma, bead.amp * depthFactor);
    }
  }

  // 裁剪到合理干净范围
  for (let i = 0; i < img.data.length; i++) {
    if (img.data[i] < 0) img.data[i] = 0;
    else if (img.data[i] > 0.98) img.data[i] = 0.98;
  }
  return img;
}

function buildTruth(worlds: ShellWorld[], view: 'A' | 'B'): ShellTruth[] {
  return worlds.map((w) => {
    const rot = view === 'B' ? Math.PI / 2 : 0;
    const layerR = w.R * w.design.beads[0].r;
    const projections: TruthProjection[] = w.beads.map((b) => {
      const p = rot ? rotateY(b.pos, rot) : b.pos;
      const depthFactor = 0.78 + 0.22 * ((p.z / layerR + 1) / 2);
      return {
        beadId: b.id,
        ring: b.ring,
        x: w.cx + p.x,
        y: w.cy + p.y,
        radius: b.radius,
        front: p.z >= 0,
        depth: p.z,
        intensity: b.amp * depthFactor,
      };
    });
    return {
      shellId: w.shellId,
      cx: w.cx,
      cy: w.cy,
      radius: w.R,
      caliber: w.caliber,
      projections,
      defects: w.defects.map((d) => ({ ...d })),
      fuseBroken: w.fuseBroken,
      fusePath: w.fusePath.map((p) => ({ x: w.cx + p.x, y: w.cy + p.y })),
      charge: {
        cx: w.cx,
        cy: w.cy,
        radius: w.design.chargeRadiusPx,
        voids: w.voids.map((v) => ({ x: w.cx + v.x, y: w.cy + v.y, r: v.r })),
        cakes: w.cakes.map((c) => ({ x: w.cx + c.x, y: w.cy + c.y, r: c.r })),
      },
      beads3d: w.beads.map((b) => ({ id: b.id, ring: b.ring, x: b.pos.x, y: b.pos.y, z: b.pos.z, radius: b.radius })),
    };
  });
}

// ---------------- 退化（平场/暗场/噪声） ----------------

function applyDegradation(clean: FloatImage, rng: Rng, flatLevel: number, noiseLevel: number) {
  const { width: w, height: h, data } = clean;
  const flatField = new Float32Array(w * h);
  const darkField = new Float32Array(w * h);
  // 低场频偏：若干大尺度高斯斑 + 暗角
  const blobs = Array.from({ length: 6 }, () => ({
    x: rng.range(0, w),
    y: rng.range(0, h),
    s: rng.range(w * 0.12, w * 0.3),
    a: rng.range(-0.09, 0.09) * flatLevel,
  }));
  const cx = w / 2;
  const cy = h / 2;
  const maxR2 = cx * cx + cy * cy;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let gain = 1;
      for (const b of blobs) {
        const dx = x - b.x;
        const dy = y - b.y;
        gain += b.a * Math.exp(-(dx * dx + dy * dy) / (2 * b.s * b.s));
      }
      const dx = x - cx;
      const dy = y - cy;
      gain -= 0.14 * flatLevel * ((dx * dx + dy * dy) / maxR2);
      gain = Math.max(0.6, gain);
      const dark = 0.028 + 0.006 * Math.sin(x * 0.05) * Math.sin(y * 0.04);
      flatField[i] = gain;
      darkField[i] = dark;
      const signal = dark + gain * data[i];
      const sigma = (0.008 + 0.018 * Math.sqrt(Math.max(0, data[i]))) * noiseLevel;
      let v = signal + rng.gaussian() * sigma;
      if (v < 0) v = 0;
      else if (v > 1) v = 1;
      data[i] = v;
    }
  }
  return { flatField, darkField };
}

// ---------------- 对外入口 ----------------

export function generateBatch(seed: number, design: ShellDesign, options: GenerateOptions = {}): RadiographPair {
  const shellCount = options.shells ?? 20;
  const cols = options.cols ?? 5;
  const rows = Math.ceil(shellCount / cols);
  const rates = { ...DEFAULT_RATES, ...(options.rates ?? {}) } as Required<NonNullable<GenerateOptions['rates']>>;
  const noiseLevel = options.noiseLevel ?? 1;
  const flatLevel = options.flatFieldLevel ?? 1;

  const cell = design.shellRadiusPx * 2.45;
  const width = Math.round(cols * cell);
  const height = Math.round(rows * cell);

  const worlds: ShellWorld[] = [];
  for (let s = 0; s < shellCount; s++) {
    const rng = new Rng(hashSeed(seed, s, 991));
    const col = s % cols;
    const row = Math.floor(s / cols);
    const cx = cell * (col + 0.5) + rng.range(-cell * 0.03, cell * 0.03);
    const cy = cell * (row + 0.5) + rng.range(-cell * 0.03, cell * 0.03);
    const R = design.shellRadiusPx * rng.range(0.97, 1.03);
    const layerR = R * design.beads[0].r;

    const beads: WorldBead[] = design.beads.map((db) => {
      const p = sphToCart(layerR, db.theta, db.phi);
      return {
        id: db.id,
        ring: db.ring,
        pos: p,
        radius: design.beadRadiusPx * rng.range(0.94, 1.06),
        // 控制在饱和线下：双珠叠加不削顶，叠珠数与积分能量保持近似线性
        amp: 0.21 * rng.range(0.88, 1.12),
      };
    });

    const world: ShellWorld = {
      shellId: s,
      cx,
      cy,
      R,
      caliber: design.caliber,
      beads,
      voids: [],
      cakes: [],
      fuseBroken: false,
      fuseGapY: 0,
      fusePath: [],
      defects: [],
      design,
    };
    // 引信真值路径（局部坐标）
    for (let y = design.chargeRadiusPx * 0.9; y <= R * 0.97; y += 4) {
      world.fusePath.push({ x: 0, y });
    }
    injectDefects(world, design, rng, rates);
    worlds.push(world);
  }

  const makeFrame = (view: 'A' | 'B'): RadiographFrame => {
    const rng = new Rng(hashSeed(seed, view === 'A' ? 11 : 22, 777));
    const clean = renderFrame(worlds, width, height, view, rng);
    const degRng = new Rng(hashSeed(seed, view === 'A' ? 31 : 41, 555));
    const { flatField, darkField } = applyDegradation(clean, degRng, flatLevel, noiseLevel);
    return {
      width,
      height,
      data: clean.data,
      view,
      flatField,
      darkField,
      truth: buildTruth(worlds, view),
    };
  };

  return {
    frameA: makeFrame('A'),
    frameB: makeFrame('B'),
    design,
    seed,
  };
}
