// 全局应用状态（轻量发布订阅 store）

import type {
  BatchReport,
  FrameAnalysis,
  RadiographPair,
  ShellAnalysis,
  ShellDesign,
  FusionResult,
} from './types';
import { fuseTwoViews } from './cv/fusion';

export type Caliber = 'S' | 'M' | 'L';

export interface AppState {
  caliber: Caliber;
  seed: number;
  pair: RadiographPair | null;
  design: ShellDesign | null;
  analysisA: FrameAnalysis | null;
  analysisB: FrameAnalysis | null;
  correctedA: Float32Array | null;
  correctedB: Float32Array | null;
  width: number;
  height: number;
  selectedShell: number;
  activeView: 'A' | 'B';
  useGpu: boolean;
  gpuAvailable: boolean;
  processing: boolean;
  lastTimingMs: number;
  fusions: FusionResult[];
  report: BatchReport | null;
}

type Listener = (state: AppState) => void;

const initial: AppState = {
  caliber: 'M',
  seed: 20261127,
  pair: null,
  design: null,
  analysisA: null,
  analysisB: null,
  correctedA: null,
  correctedB: null,
  width: 0,
  height: 0,
  selectedShell: 0,
  activeView: 'A',
  useGpu: false,
  gpuAvailable: false,
  processing: false,
  lastTimingMs: 0,
  fusions: [],
  report: null,
};

class Store {
  private state: AppState = { ...initial };
  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** 双视角融合当前选中弹 */
  fuseSelected(): FusionResult | null {
    const { analysisA, analysisB, design, pair, selectedShell } = this.state;
    if (!analysisA || !analysisB || !design || !pair) return null;
    const sa = analysisA.shells.find((s) => s.shell.shellId === selectedShell);
    const sb = analysisB.shells.find((s) => s.shell.shellId === selectedShell);
    if (!sa || !sb) return null;
    return fuseTwoViews(sa.shell, sb.shell, sa, sb, design);
  }

  shellAnalysis(view: 'A' | 'B', shellId: number): ShellAnalysis | undefined {
    const a = view === 'A' ? this.state.analysisA : this.state.analysisB;
    return a?.shells.find((s) => s.shell.shellId === shellId);
  }
}

export const store = new Store();
