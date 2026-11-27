// 设计比对页：设计图布局与检测结果逐圈对照，缺珠/移位/挤堆的量化偏差（有真值时给金标准对比）
import { getState, subscribe } from '../store.ts';
import { designBeadPositions, totalDesignBeadCount } from '../../sim/design.ts';
import { polarAngle, angleDistance } from '../../vision/geometry.ts';
import type { ShellAnalysis, ShellDesign } from '../../types.ts';

export function renderComparePage(): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = `
    <div class="panel">
      <h2>设计图比对</h2>
      <div id="compareBody"></div>
    </div>`;
  subscribe(() => paint(el));
  paint(el);
  return el;
}

function paint(el: HTMLElement): void {
  const host = el.querySelector<HTMLDivElement>('#compareBody')!;
  const s = getState();
  const img = s.images.find((x) => x.imageId === s.selectedImageId) ?? s.images[0];
  if (!s.design || !img?.analysis) {
    host.innerHTML = '<div class="empty-hint">请先生成并分析透视片</div>';
    return;
  }

  const shell: ShellAnalysis = img.analysis.shells[Math.min(s.selectedShellIndex, img.analysis.shells.length - 1)];
  const design = s.design;
  const designPositions = designBeadPositions(design);

  // 真值计数（金标准）
  const truthShell = img.truth?.shells.find((t) => t.shellId === shell.shellId);
  const truthByRing = new Map<number, number>();
  for (const b of truthShell?.beads ?? []) {
    truthByRing.set(b.ringIndex, (truthByRing.get(b.ringIndex) ?? 0) + 1);
  }

  const rows = design.rings.map((ring) => {
    const stat = shell.ringStats.find((r) => r.ringIndex === ring.ringIndex);
    const det = stat?.detectedCount ?? 0;
    const truth = truthByRing.get(ring.ringIndex) ?? ring.count;
    // 间隔均匀性：CV
    const cv = stat && stat.gapsRad.length > 1
      ? (std(stat.gapsRad) / stat.designGapRad) * 100
      : 0;
    const countOk = det === ring.count;
    return `
      <tr>
        <td>第 ${ring.ringIndex + 1} 圈</td>
        <td>${ring.layer === 'front' ? '前层' : '后层'}</td>
        <td class="mono">${ring.radiusMm.toFixed(1)} mm</td>
        <td class="mono">${ring.count}</td>
        <td class="mono">${truth}</td>
        <td class="mono" style="color:${countOk ? 'var(--accent-2)' : 'var(--warn)'}">${det}</td>
        <td class="mono">${(ring.count - det) > 0 ? `缺 ${ring.count - det}` : (det - ring.count) > 0 ? `多 ${det - ring.count}` : '—'}</td>
        <td class="mono">${cv.toFixed(1)}%</td>
      </tr>`;
  });

  // 角度偏差：检测珠相对设计网格的偏差分布
  const angleDevs: number[] = [];
  for (const bead of shell.beads) {
    const ring = design.rings.find((r) => r.ringIndex === bead.ringIndex);
    if (!ring) continue;
    const gap = (2 * Math.PI) / ring.count;
    const ang = polarAngle(bead.center, shell.centerPx);
    const k = Math.round((ang - ring.phaseRad) / gap);
    angleDevs.push(angleDistance(ang, ring.phaseRad + k * gap) * (180 / Math.PI));
  }
  const maxDev = angleDevs.length ? Math.max(...angleDevs) : 0;
  const meanDev = angleDevs.length ? angleDevs.reduce((a, b) => a + b, 0) / angleDevs.length : 0;

  host.innerHTML = `
    <div class="metrics-grid" style="margin-bottom:16px">
      <div class="metric"><div class="value">${totalDesignBeadCount(design)}</div><div class="label">设计总珠数/弹</div></div>
      <div class="metric"><div class="value">${shell.beads.length}</div><div class="label">检出总珠数</div></div>
      <div class="metric ${Math.abs(shell.beads.length - totalDesignBeadCount(design)) <= 2 ? 'good' : 'bad'}">
        <div class="value">${Math.abs(shell.beads.length - totalDesignBeadCount(design))}</div><div class="label">计数绝对误差（≤2 达标）</div>
      </div>
      <div class="metric ${maxDev > 0 ? 'warn' : 'good'}"><div class="value">${maxDev.toFixed(1)}°</div><div class="label">最大角偏差</div></div>
      <div class="metric"><div class="value">${meanDev.toFixed(1)}°</div><div class="label">平均角偏差</div></div>
    </div>

    <table>
      <thead>
        <tr><th>圈</th><th>层</th><th>半径</th><th>设计数</th><th>真值数</th><th>检出数</th><th>数量差</th><th>间隔变异系数</th></tr>
      </thead>
      <tbody>${rows.join('')}</tbody>
    </table>

    <h3 style="margin-top:18px">设计三维布局（${designPositions.length} 颗，前/后层同心圈）</h3>
    <div id="designCanvas" class="canvas-wrap" style="max-height:420px"></div>
    ${
      truthShell
        ? `<p style="color:var(--fg-dim);font-size:12px;margin-top:8px">
             真值注入缺陷：${truthShell.injectedDefects.length ? truthShell.injectedDefects.join(', ') : '无（合格弹）'}
           </p>`
        : '<p style="color:var(--fg-dim);font-size:12px;margin-top:8px">外部导入片无真值，仅显示检测与设计的对照。</p>'
    }
  `;

  drawDesignSchematic(el.querySelector('#designCanvas')!, design, shell);
}

function std(xs: number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
}

/** 设计示意图：同心圆 + 设计珠位（灰）+ 检测珠位（绿/黄） */
function drawDesignSchematic(host: HTMLElement, design: ShellDesign, shell: ShellAnalysis): void {
  const size = 420;
  const scale = (size * 0.42) / (design.caliberMm / 2);
  const c = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#05080d';
  ctx.fillRect(0, 0, size, size);

  // 装药区
  ctx.strokeStyle = 'rgba(180,180,255,0.5)';
  ctx.beginPath();
  ctx.arc(c, c, design.charge.radiusMm * scale, 0, Math.PI * 2);
  ctx.stroke();

  for (const ring of design.rings) {
    ctx.strokeStyle = 'rgba(90,110,140,0.5)';
    ctx.beginPath();
    ctx.arc(c, c, ring.radiusMm * scale, 0, Math.PI * 2);
    ctx.stroke();
    // 设计珠位
    for (let k = 0; k < ring.count; k++) {
      const a = ring.phaseRad + (k * 2 * Math.PI) / ring.count;
      const x = c + ring.radiusMm * scale * Math.cos(a);
      const y = c + ring.radiusMm * scale * Math.sin(a);
      ctx.fillStyle = 'rgba(120,140,170,0.45)';
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 检测珠（mm 坐标反算）
  const pxPerMm = shell.radiusPx / (design.caliberMm / 2);
  for (const bead of shell.beads) {
    const dx = (bead.center.x - shell.centerPx.x) / pxPerMm;
    const dy = (bead.center.y - shell.centerPx.y) / pxPerMm;
    const defect = bead.defects && bead.defects.length > 0;
    ctx.fillStyle = defect ? '#ffd740' : 'rgba(0,230,118,0.85)';
    ctx.beginPath();
    ctx.arc(c + dx * scale, c + dy * scale, defect ? 4 : 3, 0, Math.PI * 2);
    ctx.fill();
  }
  host.innerHTML = '';
  host.appendChild(canvas);
}
