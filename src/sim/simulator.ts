import type {
  Caliber,
  DefectType,
  GroundTruthBead,
  GroundTruthChargeDefect,
  GroundTruthFuse,
  GroundTruthImage,
  GroundTruthShell,
  Point2,
  Point3,
  ShellDesign,
} from '../types.ts';
import { Rng } from './rng.ts';
import { designBeadPositions } from './design.ts';
import { rotateY } from '../vision/geometry.ts';
import { FloatImage } from '../vision/image.ts';

/** 单颗弹子的缺陷注入配置 */
export interface ShellDefectPlan {
  shellId: string;
  missing?: number;      // 缺珠颗数
  shift?: number;        // 移位珠颗数（移位 > 设计间隔一半）
  cluster?: number;      // 挤堆处数（每处 2-3 颗挤在一起）
  chargeVoid?: number;   // 空洞个数
  chargeCake?: number;   // 结块个数
  fuseBreak?: boolean;   // 引线断裂
}

export interface SimulateOptions {
  imageId: string;
  design: ShellDesign;
  /** 一排弹子数量 */
  shellCount: number;
  /** 每颗弹子的缺陷计划（长度可少于 shellCount，其余为合格品） */
  plans?: ShellDefectPlan[];
  /** 像素/毫米 */
  pxPerMm?: number;
  /** 视角旋转角（弧度），主视角传 0，第二视角传 PI/2 */
  viewAngleRad?: number;
  /** 噪点标准差（线性亮度尺度），默认 0.018 */
  noiseLevel?: number;
  /** 平场不均匀幅度（低频增益起伏），默认 0.12 */
  flatFieldAmplitude?: number;
  seed: number;
  /** 弹子之间的边距（mm） */
  gapMm?: number;
}

export interface SimulatedImage {
  image: FloatImage;
  truth: GroundTruthImage;
  pxPerMm: number;
  viewAngleRad: number;
}

// —— 渲染幅度（线性亮度尺度，亮=高密度）——
const BASE_BG = 0.16;          // 空场背景亮度
const CHARGE_AMP = 0.34;       // 开爆药叠加亮度
const BEAD_AMP = 0.5;          // 单颗效果珠峰值亮度
const FUSE_AMP = 0.42;         // 引线亮度
const CASING_AMP = 0.1;        // 弹壳环亮度
const VOID_DIM = 0.85;         // 空洞处衰减为原亮度的 15% 剩余
const CAKE_AMP = 0.3;          // 结块额外亮度

/** 生成单颗弹子的珠子真值（含制造公差与缺陷） */
function buildBeads(
  rng: Rng,
  design: ShellDesign,
  plan: ShellDefectPlan | undefined,
): GroundTruthBead[] {
  const nominal = designBeadPositions(design);
  let beads: GroundTruthBead[] = nominal.map((b, i) => {
    const ring = design.rings[b.ringIndex];
    // 制造公差：直径 ±5%，亮度 ±8%，位置轻微抖动（远小于半间隔）
    const diameterMm = ring.beadDiameterMm * rng.gaussian(1, 0.025);
    const jitter = ring.beadDiameterMm * 0.08;
    return {
      id: i,
      ringIndex: b.ringIndex,
      layer: b.layer,
      posMm: {
        x: b.pos.x + rng.gaussian(0, jitter),
        y: b.pos.y + rng.gaussian(0, jitter),
        z: b.pos.z + rng.gaussian(0, jitter * 0.5),
      },
      diameterMm,
      intensity: rng.gaussian(1, 0.04),
    } satisfies GroundTruthBead;
  });

  if (!plan) return beads;

  // 1) 缺珠：随机移除
  if (plan.missing) {
    const victims = new Set(rng.sampleIndices(beads.length, Math.min(plan.missing, beads.length)));
    beads = beads.filter((_, i) => !victims.has(i));
  }

  // 2) 移位：沿环向推动 0.72~0.95 个设计间隔（明确超过一半），保持所在圈半径。
  // 直接重设角度 = 原网格角 + push，避免在已抖动坐标上 atan2 造成的折叠稀释。
  if (plan.shift) {
    const candidates = rng.sampleIndices(beads.length, Math.min(plan.shift, beads.length));
    for (const idx of candidates) {
      const bead = beads[idx];
      const ring = design.rings[bead.ringIndex];
      const gap = (2 * Math.PI) / ring.count;
      // ring.phaseRad 对后层已含半间隔偏移，直接作为该层网格基准
      const basePhase = ring.phaseRad;
      const r = ring.radiusMm;
      // push 0.75~0.95 间隔：明确超过半个设计间隔（题目定义的移位判据）
      const push = gap * rng.uniform(0.75, 0.95) * (rng.next() < 0.5 ? -1 : 1);
      // 找当前最近的网格角，再从网格角施加 push
      const curAng = Math.atan2(bead.posMm.y, bead.posMm.x);
      const k = Math.round((curAng - basePhase) / gap);
      const targetAng = basePhase + k * gap + push;
      bead.posMm.x = r * Math.cos(targetAng);
      bead.posMm.y = r * Math.sin(targetAng);
      bead.defect = 'shift';
    }
  }

  // 3) 挤堆：把 2~3 颗相邻珠挪到同一个角度附近
  if (plan.cluster) {
    for (let c = 0; c < plan.cluster; c++) {
      if (beads.length < 3) break;
      const ids = rng.sampleIndices(beads.length, Math.min(3, 2 + Math.floor(rng.next() * 2)));
      const anchor = beads[ids[0]];
      const ring = design.rings[anchor.ringIndex];
      const baseA = Math.atan2(anchor.posMm.y, anchor.posMm.x);
      const baseR = Math.hypot(anchor.posMm.x, anchor.posMm.y);
      ids.forEach((idx, k) => {
        const bead = beads[idx];
        const da = (k - (ids.length - 1) / 2) * ring.beadDiameterMm * 0.55 / baseR;
        const r = baseR + rng.gaussian(0, ring.beadDiameterMm * 0.1);
        bead.posMm.x = r * Math.cos(baseA + da);
        bead.posMm.y = r * Math.sin(baseA + da);
        bead.defect = 'cluster';
      });
    }
  }

  // 重新编号
  beads.forEach((b, i) => (b.id = i));
  return beads;
}

/** 生成装药缺陷真值 */
function buildChargeDefects(rng: Rng, design: ShellDesign, plan: ShellDefectPlan | undefined): GroundTruthChargeDefect[] {
  const out: GroundTruthChargeDefect[] = [];
  if (!plan) return out;
  const R = design.charge.radiusMm;
  for (let i = 0; i < (plan.chargeVoid ?? 0); i++) {
    const a = rng.uniform(0, Math.PI * 2);
    const rr = rng.uniform(0, R * 0.55);
    out.push({
      type: 'chargeVoid',
      centerMm: { x: rr * Math.cos(a), y: rr * Math.sin(a), z: rng.gaussian(0, R * 0.2) },
      radiusMm: rng.uniform(R * 0.18, R * 0.32),
    });
  }
  for (let i = 0; i < (plan.chargeCake ?? 0); i++) {
    const a = rng.uniform(0, Math.PI * 2);
    const rr = rng.uniform(0, R * 0.5);
    out.push({
      type: 'chargeCake',
      centerMm: { x: rr * Math.cos(a), y: rr * Math.sin(a), z: rng.gaussian(0, R * 0.2) },
      radiusMm: rng.uniform(R * 0.15, R * 0.28),
    });
  }
  return out;
}

/** 生成引线真值（含断裂） */
function buildFuse(rng: Rng, design: ShellDesign, plan: ShellDefectPlan | undefined): GroundTruthFuse {
  const pathMm = design.fuse.pathMm.map((p) => ({
    x: p.x + rng.gaussian(0, design.fuse.diameterMm * 0.25),
    y: p.y + rng.gaussian(0, design.fuse.diameterMm * 0.25),
    z: p.z + rng.gaussian(0, design.fuse.diameterMm * 0.25),
  }));
  if (plan?.fuseBreak) {
    // 在路径中段制造断裂：拆成两段并留一个明显间隙
    const seg = Math.max(1, Math.floor(pathMm.length / 2));
    return { pathMm, diameterMm: design.fuse.diameterMm, broken: true, breakSegment: seg, breakT: 0.5 };
  }
  return { pathMm, diameterMm: design.fuse.diameterMm, broken: false };
}

/** 高斯斑点 LUT（按半径索引），避免每颗珠重复算 exp */
function gaussianLut(radiusPx: number): Float32Array {
  const r = Math.max(1.5, radiusPx);
  const size = Math.ceil(r * 3) * 2 + 1;
  const lut = new Float32Array(size * size);
  const c = (size - 1) / 2;
  const sigma = r / 2.0; // 珠直径对应 4sigma
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d2 = (x - c) ** 2 + (y - c) ** 2;
      lut[y * size + x] = Math.exp(-d2 / (2 * sigma * sigma));
    }
  }
  return lut;
}

function stampLut(img: FloatImage, cx: number, cy: number, lut: Float32Array, amp: number): void {
  const size = Math.round(Math.sqrt(lut.length));
  const c = (size - 1) / 2;
  const x0 = Math.max(0, Math.floor(cx - c));
  const x1 = Math.min(img.width - 1, Math.ceil(cx + c));
  const y0 = Math.max(0, Math.floor(cy - c));
  const y1 = Math.min(img.height - 1, Math.ceil(cy + c));
  for (let y = y0; y <= y1; y++) {
    const ly = Math.round(y - cy + c);
    for (let x = x0; x <= x1; x++) {
      const lx = Math.round(x - cx + c);
      const v = lut[ly * size + lx];
      if (v > 0.004) img.data[y * img.width + x] += amp * v;
    }
  }
}

/** 沿折线段画粗线（引线用），断裂处在中段留间隙 */
function stampFuse(
  img: FloatImage,
  pts: Point2[],
  radiusPx: number,
  broken: boolean,
  breakSegment: number | undefined,
  breakT: number | undefined,
  amp: number,
): void {
  const drawSeg = (a: Point2, b: Point2, t0: number, t1: number) => {
    const ax = a.x + (b.x - a.x) * t0;
    const ay = a.y + (b.y - a.y) * t0;
    const bx = a.x + (b.x - a.x) * t1;
    const by = a.y + (b.y - a.y) * t1;
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(2, Math.ceil(len));
    const r = Math.max(1.2, radiusPx);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      stampLut(img, ax + (bx - ax) * t, ay + (by - ay) * t, gaussianLut(r), amp);
    }
  };
  for (let i = 0; i < pts.length - 1; i++) {
    if (broken && i === breakSegment) {
      const gap = 0.28; // 断裂间隙占该段 28%（明显大于噪声/珠子尺寸）
      const t = breakT ?? 0.5;
      drawSeg(pts[i], pts[i + 1], 0, t - gap / 2);
      drawSeg(pts[i], pts[i + 1], t + gap / 2, 1);
    } else {
      drawSeg(pts[i], pts[i + 1], 0, 1);
    }
  }
}

/** 画一个柔和圆环（弹壳） */
function stampCasing(img: FloatImage, center: Point2, radiusPx: number, thicknessPx: number, amp: number): void {
  const x0 = Math.max(0, Math.floor(center.x - radiusPx - thicknessPx));
  const x1 = Math.min(img.width - 1, Math.ceil(center.x + radiusPx + thicknessPx));
  const y0 = Math.max(0, Math.floor(center.y - radiusPx - thicknessPx));
  const y1 = Math.min(img.height - 1, Math.ceil(center.y + radiusPx + thicknessPx));
  const sigma = thicknessPx;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - center.x, y - center.y);
      const v = Math.exp(-((d - radiusPx) ** 2) / (2 * sigma * sigma));
      if (v > 0.01) img.data[y * img.width + x] += amp * v;
    }
  }
}

/** 低频平场增益场（若干余弦叠加 + 边缘渐晕） */
function flatField(w: number, h: number, rng: Rng, amplitude: number): Float32Array {
  const f1 = rng.uniform(0.8, 2.2);
  const f2 = rng.uniform(0.8, 2.2);
  const p1 = rng.uniform(0, Math.PI * 2);
  const p2 = rng.uniform(0, Math.PI * 2);
  const out = new Float32Array(w * h);
  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.hypot(cx, cy);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const low =
        0.5 * Math.sin((x / w) * Math.PI * 2 * f1 + p1) +
        0.5 * Math.cos((y / h) * Math.PI * 2 * f2 + p2);
      const r = Math.hypot(x - cx, y - cy) / maxR;
      const vignette = -0.6 * r * r;
      out[y * w + x] = 1 + amplitude * (low + vignette);
    }
  }
  return out;
}

export function simulateImage(opts: SimulateOptions): SimulatedImage {
  const rng = new Rng(opts.seed);
  const design = opts.design;
  const pxPerMm = opts.pxPerMm ?? 2.0;
  const viewAngleRad = opts.viewAngleRad ?? 0;
  const noiseLevel = opts.noiseLevel ?? 0.018;
  const ffAmp = opts.flatFieldAmplitude ?? 0.12;
  const gapMm = opts.gapMm ?? design.caliberMm * 0.12;

  const shellPitchPx = (design.caliberMm + gapMm) * pxPerMm;
  const marginPx = Math.round(design.caliberMm * 0.18 * pxPerMm + 24);
  const width = Math.round(marginPx * 2 + shellPitchPx * opts.shellCount);
  const height = Math.round(marginPx * 2 + design.caliberMm * pxPerMm);
  const img = new FloatImage(width, height);
  img.data.fill(BASE_BG);

  const truthShells: GroundTruthShell[] = [];
  const radiusPx = (design.caliberMm / 2) * pxPerMm;
  const beadLut = new Map<number, Float32Array>();
  const lutFor = (diamMm: number) => {
    const key = Math.round(diamMm * pxPerMm * 4); // 0.25px 量化
    let lut = beadLut.get(key);
    if (!lut) {
      lut = gaussianLut((diamMm * pxPerMm) / 2);
      beadLut.set(key, lut);
    }
    return lut;
  };

  for (let s = 0; s < opts.shellCount; s++) {
    const plan = opts.plans?.[s];
    const centerPx: Point2 = {
      x: Math.round(marginPx + shellPitchPx * (s + 0.5)),
      y: Math.round(height / 2),
    };
    const centerMm: Point3 = { x: 0, y: 0, z: 0 };
    const toPx = (p3: Point3): Point2 => {
      const r = rotateY(p3, viewAngleRad);
      return {
        x: centerPx.x + (r.x - centerMm.x) * pxPerMm,
        y: centerPx.y + (r.y - centerMm.y) * pxPerMm,
      };
    };

    const beads = buildBeads(rng, design, plan);
    const chargeDefects = buildChargeDefects(rng, design, plan);
    const fuse = buildFuse(rng, design, plan);

    // 弹壳环
    stampCasing(img, centerPx, radiusPx, Math.max(1.5, pxPerMm * 1.2), CASING_AMP);

    // 开爆药基底（柔和球）
    const chargeRPx = design.charge.radiusMm * pxPerMm;
    stampLut(img, centerPx.x, centerPx.y, gaussianLut(chargeRPx), CHARGE_AMP * design.charge.density * 2);

    // 装药缺陷（先于其上的叠加层渲染：空洞做局部压暗）
    for (const d of chargeDefects) {
      const p = toPx(d.centerMm);
      const rPx = d.radiusMm * pxPerMm;
      const x0 = Math.max(0, Math.floor(p.x - rPx * 1.5));
      const x1 = Math.min(width - 1, Math.ceil(p.x + rPx * 1.5));
      const y0 = Math.max(0, Math.floor(p.y - rPx * 1.5));
      const y1 = Math.min(height - 1, Math.ceil(p.y + rPx * 1.5));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dd = Math.hypot(x - p.x, y - p.y) / rPx;
          if (dd > 1.4) continue;
          const k = Math.exp(-(dd * dd) / 0.5);
          const i = y * width + x;
          if (d.type === 'chargeVoid') {
            img.data[i] *= 1 - VOID_DIM * k;
          } else {
            img.data[i] += CAKE_AMP * k;
          }
        }
      }
    }

    // 引线（在珠子下层）
    const fusePts = fuse.pathMm.map(toPx);
    stampFuse(img, fusePts, (fuse.diameterMm / 2) * pxPerMm, fuse.broken, fuse.breakSegment, fuse.breakT, FUSE_AMP);

    // 效果珠（透视叠加：直接在投影位置叠加，前后层重叠处自然变亮 -> 检测端按质量拆分）
    for (const bead of beads) {
      const p = toPx(bead.posMm);
      stampLut(img, p.x, p.y, lutFor(bead.diameterMm), BEAD_AMP * bead.intensity);
    }

    const injected: DefectType[] = [];
    if (plan?.missing) injected.push('missing');
    if (plan?.shift) injected.push('shift');
    if (plan?.cluster) injected.push('cluster');
    if (plan?.chargeVoid) injected.push('chargeVoid');
    if (plan?.chargeCake) injected.push('chargeCake');
    if (plan?.fuseBreak) injected.push('fuseBreak');

    truthShells.push({
      shellId: plan?.shellId ?? `S${s + 1}`,
      designId: design.id,
      caliberMm: design.caliberMm,
      centerPx,
      radiusPx,
      beads,
      chargeDefects,
      fuse,
      injectedDefects: injected,
      viewAngleRad,
    });
  }

  // 平场增益（乘性不均匀）
  const gain = flatField(width, height, rng, ffAmp);
  for (let i = 0; i < img.data.length; i++) img.data[i] *= gain[i];

  // 暗电平 + 高斯噪声 + 少量泊松散粒噪声（用高斯近似）
  const dark = 0.03;
  for (let i = 0; i < img.data.length; i++) {
    const v = img.data[i] + dark + rng.gaussian(0, noiseLevel);
    const photon = rng.gaussian(0, noiseLevel * 0.6 * Math.sqrt(Math.max(0.05, img.data[i])));
    img.data[i] = Math.max(0, v + photon);
  }

  const truth: GroundTruthImage = {
    imageId: opts.imageId,
    width,
    height,
    flatFieldSeed: opts.seed ^ 0x9e3779b9,
    noiseLevel,
    shells: truthShells,
    generatedAt: new Date(0).toISOString(), // 固定值，保证可复现
  };

  return { image: img, truth, pxPerMm, viewAngleRad };
}

export const CALIBERS: Caliber[] = [76, 102, 127, 152, 203, 254, 305];
