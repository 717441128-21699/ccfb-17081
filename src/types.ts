// 礼花弹质检系统核心领域类型

/** 二维点（像素坐标，y 向下） */
export interface Point2 {
  x: number;
  y: number;
}

/** 三维点（毫米，弹壳中心为原点；z 为 X 光穿透方向） */
export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** 口径规格（毫米），弹壳直径 */
export type Caliber = 76 | 102 | 127 | 152 | 203 | 254 | 305;

/** 装填缺陷种类（模拟与检测共用口径） */
export type DefectType =
  | 'missing'      // 缺珠：某圈少装效果珠
  | 'shift'        // 移位：珠子偏离设计角度，超过设计间隔一半
  | 'cluster'      // 挤堆：多颗珠子挤在一处
  | 'chargeVoid'   // 开爆药空洞
  | 'chargeCake'   // 开爆药结块
  | 'fuseBreak';   // 引线断裂（哑弹）

/** 设计图中的一圈效果珠 */
export interface RingSpec {
  /** 圈编号，从内向外 0 起 */
  ringIndex: number;
  /** 该圈在垂直于某轴平面上的半径（mm，相对弹壳中心） */
  radiusMm: number;
  /** 该圈设计珠子数 */
  count: number;
  /** 起始角（弧度），默认均匀分布 */
  phaseRad: number;
  /** 珠子标称直径（mm） */
  beadDiameterMm: number;
  /** 该圈所在的物理层面：'front' 前层 / 'back' 后层（透视叠加） */
  layer: 'front' | 'back';
  /** 该圈所在平面：'xy' 绕 z 轴（主视角可见为同心圆） */
  plane: 'xy';
}

/** 开爆药（中心装药）设计参数 */
export interface BurstChargeSpec {
  /** 装药区半径（mm，球形） */
  radiusMm: number;
  /** 标称密度（相对值，决定 X 光衰减/亮度） */
  density: number;
}

/** 引线设计：从弹壳外沿通向中心装药的一条折线路径（mm 坐标） */
export interface FuseSpec {
  /** 路径点（mm），最后一点应进入开爆药区 */
  pathMm: Point3[];
  /** 引线直径（mm） */
  diameterMm: number;
}

/** 一张弹子的完整设计图 */
export interface ShellDesign {
  id: string;
  caliberMm: Caliber;
  rings: RingSpec[];
  charge: BurstChargeSpec;
  fuse: FuseSpec;
}

/** 模拟用真值：单颗效果珠 */
export interface GroundTruthBead {
  id: number;
  ringIndex: number;
  layer: 'front' | 'back';
  /** 真实三维位置（mm） */
  posMm: Point3;
  /** 实际直径（mm，带制造公差） */
  diameterMm: number;
  /** 实际亮度（衰减系数，相对值） */
  intensity: number;
  /** 是否为缺陷珠（移位/挤堆） */
  defect?: DefectType;
}

/** 模拟用真值：装药缺陷 */
export interface GroundTruthChargeDefect {
  type: 'chargeVoid' | 'chargeCake';
  /** 缺陷中心（mm） */
  centerMm: Point3;
  /** 缺陷半径（mm） */
  radiusMm: number;
}

/** 模拟用真值：引线 */
export interface GroundTruthFuse {
  pathMm: Point3[];
  diameterMm: number;
  /** 是否断裂，以及断裂位置（路径段索引与插值 t） */
  broken: boolean;
  breakSegment?: number;
  breakT?: number;
}

/** 单颗弹子的模拟真值 */
export interface GroundTruthShell {
  shellId: string;
  designId: string;
  caliberMm: Caliber;
  /** 弹壳中心在整排片子中的像素坐标 */
  centerPx: Point2;
  /** 弹壳在片子上的半径（px） */
  radiusPx: number;
  beads: GroundTruthBead[];
  chargeDefects: GroundTruthChargeDefect[];
  fuse: GroundTruthFuse;
  /** 本弹注入的缺陷清单 */
  injectedDefects: DefectType[];
  /** 旋转角（弧度），0 = 主视角，PI/2 = 绕 y 轴转 90° */
  viewAngleRad: number;
}

/** 一张合成透视片的完整真值 */
export interface GroundTruthImage {
  imageId: string;
  width: number;
  height: number;
  /** 平场增益场的控制参数（供校正参考，检测端不使用真值） */
  flatFieldSeed: number;
  noiseLevel: number;
  shells: GroundTruthShell[];
  generatedAt: string;
}

/** 检测出的单颗珠子（2D 透视） */
export interface DetectedBead {
  id: number;
  /** 质心像素坐标（亚像素） */
  center: Point2;
  /** 等效直径（px） */
  diameterPx: number;
  /** 峰值亮度（校正后，0..1） */
  peak: number;
  /** 积分亮度（质量代理量，用于拆分叠珠） */
  mass: number;
  /** 圆度 0..1 */
  circularity: number;
  /** 归属圈编号（检测推断），-1 = 未归属 */
  ringIndex: number;
  /** 推断层面：front/back/unknown */
  layer: 'front' | 'back' | 'unknown';
  /** 与该检测匹配的真值珠子 id（评估用） */
  truthId?: number;
  /** 检测标记的缺陷类型 */
  defects?: DefectType[];
}

/** 装药区分析结果 */
export interface ChargeAnalysis {
  centerPx: Point2;
  radiusPx: number;
  meanDensity: number;
  densityStd: number;
  /** 空洞列表（低密度连通区） */
  voids: { center: Point2; radiusPx: number; severity: number }[];
  /** 结块列表（高密度团块） */
  cakes: { center: Point2; radiusPx: number; severity: number }[];
}

/** 引线分析结果 */
export interface FuseAnalysis {
  /** 追踪到的路径像素点 */
  pathPx: Point2[];
  connected: boolean;
  /** 断裂位置（若断开） */
  breakPoint?: Point2;
  /** 路径进入装药区的置信度 0..1 */
  reachConfidence: number;
}

/** 单颗弹子的完整分析结果 */
export interface ShellAnalysis {
  shellId: string;
  centerPx: Point2;
  radiusPx: number;
  caliberMm: Caliber;
  designId: string;
  beads: DetectedBead[];
  /** 按圈汇总 */
  ringStats: RingStat[];
  charge: ChargeAnalysis;
  fuse: FuseAnalysis;
  /** 设计比对结论 */
  findings: Finding[];
  /** 与设计图比对后的总体判定 */
  verdict: 'pass' | 'reject' | 'review';
  /** 分析耗时（ms） */
  elapsedMs: number;
}

/** 单圈统计 */
export interface RingStat {
  ringIndex: number;
  designCount: number;
  detectedCount: number;
  /** 检测珠子的角度（弧度，相对弹壳中心） */
  anglesRad: number[];
  /** 角度间隔（弧度），与设计间隔比较 */
  gapsRad: number[];
  designGapRad: number;
  meanRadiusPx: number;
  layer: 'front' | 'back' | 'unknown';
}

/** 单条缺陷发现 */
export interface Finding {
  type: DefectType;
  severity: 'low' | 'medium' | 'high';
  message: string;
  /** 关联的珠子 id（若适用） */
  beadId?: number;
  /** 位置（像素），用于在图上标注 */
  location?: Point2;
}

/** 一张片子（可能含多颗弹子）的分析结果 */
export interface ImageAnalysisResult {
  imageId: string;
  width: number;
  height: number;
  shells: ShellAnalysis[];
  elapsedMs: number;
  /** 校正/增强阶段耗时（ms） */
  preprocessMs: number;
}

/** 双角度融合后的单颗珠子（带 3D 推断） */
export interface FusedBead {
  id: number;
  /** 两个视角分别匹配到的检测珠子 id */
  view0Id: number;
  view90Id: number | null;
  /** 推断的三维位置（mm） */
  posMm: Point3;
  ringIndex: number;
  layer: 'front' | 'back';
  defects?: DefectType[];
}

/** 双角度融合结果 */
export interface FusionResult {
  shellId: string;
  beads: FusedBead[];
  /** 仅在主视角出现、90° 视角未匹配上的珠子数（拆分能力指标） */
  unmatchedView0: number;
  unmatchedView90: number;
  elapsedMs: number;
}

/** 批次里一颗弹子的汇总记录（报告页用） */
export interface BatchRecord {
  shellId: string;
  caliberMm: Caliber;
  verdict: 'pass' | 'reject' | 'review';
  findings: Finding[];
  beadCountDesign: number;
  beadCountDetected: number;
  elapsedMs: number;
}

/** 批次质检报告 */
export interface BatchReport {
  batchId: string;
  createdAt: string;
  imageIds: string[];
  totalShells: number;
  passCount: number;
  rejectCount: number;
  reviewCount: number;
  records: BatchRecord[];
  /** 按缺陷类型汇总 */
  defectCounts: Record<string, number>;
  /** 总耗时（ms） */
  totalElapsedMs: number;
}
