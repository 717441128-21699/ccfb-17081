// 分析动作：对单张已加载图像执行完整流水线，并更新全局状态
import { getState, updateImage, type LoadedImage } from './store.ts';
import { analyzeOneImage, fuseImagePair } from './analysisService.ts';
import { truthToKnownShells } from './batchService.ts';

export async function analyzeLoadedImage(
  imageId: string,
  onProgress?: (pct: number) => void,
): Promise<LoadedImage> {
  const s = getState();
  const img = s.images.find((x) => x.imageId === imageId);
  if (!img) throw new Error('图像未找到: ' + imageId);

  onProgress?.(10);
  const knownShells = img.truth ? truthToKnownShells(img.truth) : undefined;
  const out = await analyzeOneImage({
    imageId,
    raw: img.raw,
    design: s.design,
    pxPerMm: img.pxPerMm,
    shellCount: img.truth?.shells.length ?? s.shellCount,
    knownShells,
    truth: img.truth,
    useGpu: true,
  });
  onProgress?.(80);

  updateImage(imageId, {
    corrected: out.corrected,
    enhanced: out.enhanced,
    analysis: out.result,
    backend: out.backend,
    preprocessMs: out.preprocessMs,
  });

  // 双视角融合
  const refreshed = getState().images.find((x) => x.imageId === imageId)!;
  if (refreshed.paired?.analysis) {
    const fusion = fuseImagePair(refreshed, refreshed.paired, s.design, img.pxPerMm);
    updateImage(imageId, { fusion });
  } else if (refreshed.paired) {
    // 另一视角还没分析，先标记，待其完成时再融合
    const pairId = refreshed.paired.imageId;
    const pair = getState().images.find((x) => x.imageId === pairId);
    if (pair?.analysis) {
      const fusion = fuseImagePair(refreshed, pair, s.design, img.pxPerMm);
      updateImage(imageId, { fusion });
    }
  }
  onProgress?.(100);
  return getState().images.find((x) => x.imageId === imageId)!;
}

/** 一次分析当前批次全部图像 */
export async function analyzeAll(onProgress?: (pct: number, label: string) => void): Promise<void> {
  const s = getState();
  const ids = s.images.map((x) => x.imageId);
  for (let i = 0; i < ids.length; i++) {
    onProgress?.(i / ids.length, `分析 ${ids[i]}`);
    await analyzeLoadedImage(ids[i]);
  }
  // 融合收尾（确保配对都分析后再融合一次）
  for (const img of getState().images) {
    if (img.paired && img.analysis && img.paired.analysis && !img.fusion) {
      const fusion = fuseImagePair(img, img.paired, getState().design, img.pxPerMm);
      updateImage(img.imageId, { fusion });
    }
  }
  onProgress?.(1, '完成');
}
