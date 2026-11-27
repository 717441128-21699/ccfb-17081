// .xray 文件下载/上传辅助（二进制容器，含 Float32 像素与真值）
import { encodeXray, FloatImage } from '../vision/image.ts';
import type { GroundTruthImage } from '../types.ts';
import type { LoadedImage } from './store.ts';

export function downloadXray(img: LoadedImage): void {
  const buf = encodeXray({
    header: {
      imageId: img.imageId,
      width: img.raw.width,
      height: img.raw.height,
      pxPerMm: img.pxPerMm,
      viewAngleRad: img.viewAngleRad,
      hasFlatField: true,
    },
    pixels: img.raw.data,
    truth: img.truth,
  });
  const blob = new Blob([buf], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${img.imageId}.xray`;
  a.click();
  URL.revokeObjectURL(url);
}

export function imageFromLoaded(img: LoadedImage): FloatImage {
  return img.raw;
}

export type { GroundTruthImage };
