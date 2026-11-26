// Canvas 叠加绘制：在透视片上渲染弹壳圆、珠子、环、缺陷、引信、开爆药

import type { ShellAnalysis } from '../types';

export interface OverlayOptions {
  showShells?: boolean;
  showBeads?: boolean;
  showRings?: boolean;
  showCharge?: boolean;
  showFuse?: boolean;
  showDefects?: boolean;
  showLabels?: boolean;
}

const COLORS = {
  shell: '#38bdf8',
  bead: '#a3e635',
  beadMulti: '#fbbf24',
  ring: '#22d3ee',
  void: '#f87171',
  cake: '#fb923c',
  fuse: '#4ade80',
  fuseBreak: '#ef4444',
  shift: '#f472b6',
  missing: '#ef4444',
  crowd: '#c084fc',
};

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  analysis: ShellAnalysis | undefined,
  opts: OverlayOptions,
): void {
  if (!analysis) return;
  const { shell, beads, charge, fuse, defects, rings } = analysis;

  if (opts.showShells !== false) {
    ctx.strokeStyle = COLORS.shell;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(shell.cx, shell.cy, shell.radius, 0, Math.PI * 2);
    ctx.stroke();
  }

  if (opts.showCharge !== false) {
    ctx.strokeStyle = 'rgba(250,204,21,0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(charge.cx, charge.cy, charge.radius, 0, Math.PI * 2);
    ctx.stroke();
    for (const v of charge.voids) {
      ctx.fillStyle = 'rgba(248,113,113,0.25)';
      ctx.strokeStyle = COLORS.void;
      ctx.beginPath();
      ctx.arc(v.x, v.y, v.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    for (const c of charge.cakes) {
      ctx.fillStyle = 'rgba(251,146,60,0.25)';
      ctx.strokeStyle = COLORS.cake;
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  if (opts.showFuse !== false) {
    ctx.strokeStyle = fuse.connected ? COLORS.fuse : COLORS.fuseBreak;
    ctx.lineWidth = fuse.connected ? 2 : 3;
    ctx.beginPath();
    fuse.path.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
    if (fuse.gapAt) {
      ctx.strokeStyle = COLORS.fuseBreak;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(fuse.gapAt.x, fuse.gapAt.y, 8, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  if (opts.showRings !== false) {
    ctx.strokeStyle = 'rgba(34,211,238,0.35)';
    ctx.lineWidth = 1;
    for (const ring of rings) {
      ctx.beginPath();
      ctx.arc(shell.cx, shell.cy, ring.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  if (opts.showBeads !== false) {
    for (const b of beads) {
      ctx.strokeStyle = b.multiplicity > 1 ? COLORS.beadMulti : COLORS.bead;
      ctx.lineWidth = b.multiplicity > 1 ? 2 : 1.2;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.stroke();
      if (b.multiplicity > 1) {
        ctx.fillStyle = COLORS.beadMulti;
        ctx.font = '10px monospace';
        ctx.fillText(String(b.multiplicity), b.x + b.radius, b.y - b.radius);
      }
    }
  }

  if (opts.showDefects !== false) {
    for (const d of defects) {
      if (d.x === undefined || d.y === undefined) continue;
      const color = d.type === 'shift' ? COLORS.shift : d.type === 'missing' ? COLORS.missing : d.type === 'crowd' ? COLORS.crowd : d.type === 'void' ? COLORS.void : d.type === 'cake' ? COLORS.cake : COLORS.fuseBreak;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      const r = 12;
      ctx.beginPath();
      ctx.moveTo(d.x - r, d.y);
      ctx.lineTo(d.x + r, d.y);
      ctx.moveTo(d.x, d.y - r);
      ctx.lineTo(d.x, d.y + r);
      ctx.stroke();
    }
  }

  if (opts.showLabels) {
    ctx.fillStyle = COLORS.shell;
    ctx.font = 'bold 13px monospace';
    ctx.fillText(`#${shell.shellId}`, shell.cx - shell.radius, shell.cy - shell.radius - 6);
  }
}

export const DEFECT_LABELS: Record<string, string> = {
  missing: '缺珠',
  shift: '移位',
  crowd: '挤堆',
  void: '开爆药空洞',
  cake: '开爆药结块',
  fuse_break: '引信断裂',
};

export const DEFECT_COLORS = COLORS;
