// Canvas 渲染：FloatImage -> 画布，以及检测结果叠加标注（弹壳圈、珠子、缺陷、引线路径）

import { FloatImage } from '../vision/image.ts';
import type { ShellAnalysis } from '../types.ts';

const FINDING_COLORS: Record<string, string> = {
  missing: '#ff5252',
  shift: '#ffb300',
  cluster: '#ff6f00',
  chargeVoid: '#40c4ff',
  chargeCake: '#e040fb',
  fuseBreak: '#ff1744',
};

export function drawImage(
  ctx: CanvasRenderingContext2D,
  img: FloatImage,
  dx: number,
  dy: number,
  scale: number,
  gamma = 0.85,
): void {
  const u8 = img.toUint8(gamma);
  const clamped = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0; i < u8.length; i++) {
    const j = i * 4;
    clamped[j] = u8[i];
    clamped[j + 1] = u8[i];
    clamped[j + 2] = u8[i];
    clamped[j + 3] = 255;
  }
  const imageData = new ImageData(clamped, img.width, img.height);
  // 离屏画布承载原始分辨率，再按 scale 绘制
  const off = document.createElement('canvas');
  off.width = img.width;
  off.height = img.height;
  off.getContext('2d')!.putImageData(imageData, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, dx, dy, img.width * scale, img.height * scale);
}

export interface OverlayOptions {
  showBeads: boolean;
  showLabels: boolean;
  showFuse: boolean;
  showCharge: boolean;
  highlightFindings: boolean;
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  analysis: ShellAnalysis,
  scale: number,
  opts: OverlayOptions,
): void {
  const cx = analysis.centerPx.x * scale;
  const cy = analysis.centerPx.y * scale;
  const r = analysis.radiusPx * scale;

  // 弹壳圈
  ctx.save();
  ctx.strokeStyle = 'rgba(120,220,255,0.9)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  if (opts.showCharge) {
    const ch = analysis.charge;
    ctx.strokeStyle = 'rgba(180,180,255,0.7)';
    ctx.beginPath();
    ctx.arc(ch.centerPx.x * scale, ch.centerPx.y * scale, ch.radiusPx * scale, 0, Math.PI * 2);
    ctx.stroke();
    for (const v of ch.voids) {
      ctx.fillStyle = 'rgba(64,196,255,0.35)';
      ctx.beginPath();
      ctx.arc(v.center.x * scale, v.center.y * scale, v.radiusPx * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const c of ch.cakes) {
      ctx.fillStyle = 'rgba(224,64,251,0.4)';
      ctx.beginPath();
      ctx.arc(c.center.x * scale, c.center.y * scale, c.radiusPx * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (opts.showFuse) {
    ctx.strokeStyle = analysis.fuse.connected ? 'rgba(0,230,118,0.9)' : 'rgba(255,23,68,0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    analysis.fuse.pathPx.forEach((p, i) => {
      const x = p.x * scale, y = p.y * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    if (analysis.fuse.breakPoint) {
      ctx.fillStyle = '#ff1744';
      ctx.beginPath();
      ctx.arc(analysis.fuse.breakPoint.x * scale, analysis.fuse.breakPoint.y * scale, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (opts.showBeads) {
    for (const bead of analysis.beads) {
      const x = bead.center.x * scale;
      const y = bead.center.y * scale;
      const rad = (bead.diameterPx / 2) * scale;
      const hasDefect = bead.defects && bead.defects.length > 0;
      ctx.strokeStyle = hasDefect ? '#ffd740' : 'rgba(0,230,118,0.75)';
      ctx.lineWidth = hasDefect ? 2 : 1;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.stroke();
      if (opts.showLabels && hasDefect) {
        ctx.fillStyle = '#ffd740';
        ctx.font = '10px monospace';
        ctx.fillText(bead.defects!.join(','), x + rad, y - rad);
      }
    }
  }

  if (opts.highlightFindings) {
    for (const f of analysis.findings) {
      if (!f.location) continue;
      ctx.strokeStyle = FINDING_COLORS[f.type] ?? '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(f.location.x * scale, f.location.y * scale, 12, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export { FINDING_COLORS };
