// 轻量全局状态（发布订阅），不引第三方框架

import type {
  BatchReport,
  FusionResult,
  GroundTruthImage,
  ImageAnalysisResult,
  ShellDesign,
} from '../types.ts';
import { FloatImage } from '../vision/image.ts';

export interface LoadedImage {
  imageId: string;
  raw: FloatImage;
  corrected?: FloatImage;
  enhanced?: FloatImage;
  truth: GroundTruthImage | null;
  pxPerMm: number;
  viewAngleRad: number;
  /** 90° 视角配对图（可选） */
  paired?: LoadedImage;
  analysis?: ImageAnalysisResult;
  fusion?: FusionResult[];
  backend: 'webgl2' | 'cpu';
  preprocessMs?: number;
}

export interface AppState {
  design: ShellDesign;
  shellCount: number;
  images: LoadedImage[];
  selectedImageId: string | null;
  selectedShellIndex: number;
  report: BatchReport | null;
  processing: boolean;
  backend: 'webgl2' | 'cpu';
}

type Listener = (state: AppState) => void;

let state: AppState = {
  design: null as unknown as ShellDesign,
  shellCount: 20,
  images: [],
  selectedImageId: null,
  selectedShellIndex: 0,
  report: null,
  processing: false,
  backend: 'cpu',
};

const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function updateImage(imageId: string, patch: Partial<LoadedImage>): void {
  setState({
    images: state.images.map((img) => (img.imageId === imageId ? { ...img, ...patch } : img)),
  });
}

export function selectImage(imageId: string | null): void {
  setState({ selectedImageId: imageId, selectedShellIndex: 0 });
}

export function selectShell(index: number): void {
  setState({ selectedShellIndex: index });
}
