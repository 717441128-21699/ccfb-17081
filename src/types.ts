// 全局共享类型定义

/** 设计图中一颗效果珠的三维定义（球坐标，单位为相对弹体半径的归一化坐标） */
export interface DesignBead {
  id: number;
  ring: number; // 所在环编号
  theta: number; // 极角（弧度，从 +z 量起）
  phi: number; // 方位角（弧度，绕 z 轴）
  r: number; // 球心所在球层半径（归一化，0..1）
  radius: number; // 珠子半径（像素，渲染时按弹壳半径缩放）
}

/** 环设计 */
export interface DesignRing {
  index: number;
  theta: number; // 极角
  count: number; // 设计珠子数
  phiOffset: number; // 起始方位角
}

/** 一种弹型的设计图 */
export interface ShellDesign {
  caliber: 'S' | 'M' | 'L';
  shellRadiusPx: number; // 参考弹壳半径（合成渲染基准）
  beadRadiusPx: number; // 设计珠子半径
  rings: DesignRing[];
  beads: DesignBead[];
  chargeRadiusPx: number; // 开爆药半径
  fuseTubeWidth: number; // 引信通道宽度（像素）
}

/** 装填缺陷类型（真值标注 + 检出标签共用） */
export type DefectType =
  | 'missing' // 缺珠
  | 'shift' // 移位（超过设计角间隔一半）
  | 'crowd' // 挤堆
  | 'void' // 开爆药空洞
  | 'cake' // 开爆药结块
  | 'fuse_break'; // 引信断裂（哑弹）

export interface DefectRecord {
  type: DefectType;
  beadId?: number;
  ring?: number;
  /** 二维位置（弹壳局部坐标，像素） */
  x?: number;
  y?: number;
  detail?: string;
}

/** 一颗三维珠子在某视角下的投影真值 */
export interface TruthProjection {
  beadId: number;
  ring: number;
  x: number; // 帧内绝对像素坐标
  y: number;
  radius: number;
  front: boolean; // true = 前层（靠近射线源），false = 后层
  depth: number; // 相机轴坐标（沿视线，越大越靠前）
  intensity: number; // 渲染贡献的灰度峰值
}

/** 单颗弹子的真值 */
export interface ShellTruth {
  shellId: number;
  cx: number;
  cy: number;
  radius: number;
  caliber: 'S' | 'M' | 'L';
  projections: TruthProjection[];
  defects: DefectRecord[];
  fuseBroken: boolean;
  fusePath: { x: number; y: number }[];
  charge: { cx: number; cy: number; radius: number; voids: { x: number; y: number; r: number }[]; cakes: { x: number; y: number; r: number }[] };
  /** 三维珠子定义（含缺陷注入后的最终状态），双视角融合评测用 */
  beads3d: { id: number; ring: number; x: number; y: number; z: number; radius: number }[];
}

/** 一帧透视片（一个视角） */
export interface RadiographFrame {
  width: number;
  height: number;
  /** 灰度浮点数据，0..1，行优先 */
  data: Float32Array;
  view: 'A' | 'B';
  /** 平场基准（亮场乘性图），合成时已知；真实片可估计或上传 */
  flatField: Float32Array;
  /** 暗场（传感器底噪偏置），0..1 */
  darkField: Float32Array;
  truth: ShellTruth[];
}

/** 双视角片组 */
export interface RadiographPair {
  frameA: RadiographFrame;
  frameB: RadiographFrame; // 绕弹体 y 轴旋转 90°
  design: ShellDesign;
  seed: number;
}

// ---------- 分析结果类型 ----------

export interface DetectedShell {
  shellId: number;
  cx: number;
  cy: number;
  radius: number;
  confidence: number;
}

export interface DetectedBead {
  id: number;
  x: number;
  y: number;
  radius: number;
  /** 峰值亮度（校正后） */
  peak: number;
  /** 该亮斑的积分总能量，用于拆叠 */
  energy: number;
  /** 估计叠珠数（1=单珠，2/3=前后重叠） */
  multiplicity: number;
  /** 拆分出的各珠子能量（长度 = multiplicity） */
  parts: { dx: number; dy: number; energy: number; front: boolean }[];
  ring: number; // 拟合归属环，-1 表示未归属
  front: boolean; // 前/后层估计（单视角时为弱估计）
  matchedDesignId?: number;
}

export interface FittedRing {
  index: number;
  yRel: number; // 相对弹心的纵坐标
  radius: number; // 环的投影半径（水平方向）
  count: number; // 估出的珠子数（含 multiplicity 拆分）
  angularSpacing: number; // 角度间隔（弧度）
  beadIds: number[];
}

export interface ChargeAnalysis {
  cx: number;
  cy: number;
  radius: number;
  densityMean: number;
  voids: { x: number; y: number; r: number; severity: number }[];
  cakes: { x: number; y: number; r: number; severity: number }[];
}

export interface FuseAnalysis {
  connected: boolean;
  /** 引信通道像素路径（帧坐标） */
  path: { x: number; y: number }[];
  gapAt?: { x: number; y: number };
  confidence: number;
}

export interface ShellAnalysis {
  shell: DetectedShell;
  beads: DetectedBead[];
  rings: FittedRing[];
  charge: ChargeAnalysis;
  fuse: FuseAnalysis;
  defects: DefectRecord[];
  timingMs: number;
}

export interface FrameAnalysis {
  shells: ShellAnalysis[];
  totalMs: number;
  correctionMs: number;
}

export interface FusionBead {
  id: number;
  ring: number;
  /** 由双视角重建的三维坐标（弹体归一化坐标） */
  x: number;
  y: number;
  z: number;
  sources: number[]; // 来自哪些检测 id
}

export interface FusionResult {
  shellId: number;
  beads3d: FusionBead[];
  defects: DefectRecord[];
}

export interface BatchShellReport {
  shellId: number;
  caliber: string;
  beadCountDetected: number;
  beadCountDesign: number;
  countError: number;
  defects: DefectRecord[];
  fuseConnected: boolean;
  pass: boolean;
}

export interface BatchReport {
  generatedAt: string;
  frameSeed: number;
  totalShells: number;
  passed: number;
  failed: number;
  shellReports: BatchShellReport[];
  timingMs: number;
}
