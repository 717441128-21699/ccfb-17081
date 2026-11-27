// 单弹分析页：透视片画布、弹子切换、珠子/装药/引线叠加、逐圈统计、双视角融合
import { getState, selectShell, subscribe, type AppState } from '../store.ts';
import { drawImage, drawOverlay, FINDING_COLORS } from '../render.ts';
import type { ShellAnalysis } from '../../types.ts';
import { totalDesignBeadCount } from '../../sim/design.ts';

export function renderAnalyzePage(): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = `
    <div class="panel">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">单弹分析</h2>
        <div class="row">
          <label class="checkbox"><input type="checkbox" id="toggleBeads" checked> 效果珠</label>
          <label class="checkbox"><input type="checkbox" id="toggleFuse" checked> 引线</label>
          <label class="checkbox"><input type="checkbox" id="toggleCharge" checked> 装药</label>
          <label class="checkbox"><input type="checkbox" id="toggleFindings" checked> 缺陷标注</label>
          <label class="checkbox"><input type="checkbox" id="toggleRaw"> 显示原图(未校正)</label>
        </div>
      </div>
      <div class="shell-strip" id="shellStrip" style="margin-top:14px"></div>
      <div class="canvas-wrap" id="canvasWrap" style="max-height:60vh"></div>
      <div class="legend">
        <span style="color:var(--accent-2)">正常珠</span>
        <span style="color:#ffd740">缺陷珠</span>
        <span style="color:var(--accent)">弹壳</span>
        <span style="color:#40c4ff">空洞</span>
        <span style="color:#e040fb">结块</span>
        <span style="color:var(--danger)">引线断裂</span>
      </div>
    </div>

    <div class="two-col">
      <div class="panel" id="detailPanel"></div>
      <div class="panel" id="fusionPanel"></div>
    </div>
  `;

  const rerender = () => paint(el);
  subscribe(rerender);
  paint(el);

  for (const id of ['toggleBeads', 'toggleFuse', 'toggleCharge', 'toggleFindings', 'toggleRaw']) {
    el.querySelector(`#${id}`)!.addEventListener('change', () => paint(el));
  }
  return el;
}

function paint(el: HTMLElement): void {
  const s = getState();
  const img = s.images.find((x) => x.imageId === s.selectedImageId) ?? s.images[0];
  const wrap = el.querySelector<HTMLDivElement>('#canvasWrap')!;

  if (!img) {
    wrap.innerHTML = '<div class="empty-hint">请先在「透视片导入」页生成或导入图像</div>';
    el.querySelector('#shellStrip')!.innerHTML = '';
    el.querySelector('#detailPanel')!.innerHTML = '';
    el.querySelector('#fusionPanel')!.innerHTML = '';
    return;
  }
  if (!img.analysis) {
    wrap.innerHTML = '<div class="empty-hint">图像已加载，请到导入页点击「生成并分析」，或在批次报告页运行整批分析</div>';
    el.querySelector('#shellStrip')!.innerHTML = '';
    el.querySelector('#detailPanel')!.innerHTML = '';
    el.querySelector('#fusionPanel')!.innerHTML = '';
    return;
  }

  // 弹子切换条
  const strip = el.querySelector<HTMLDivElement>('#shellStrip')!;
  strip.innerHTML = img.analysis.shells
    .map(
      (sh, i) =>
        `<button class="shell-chip ${sh.verdict} ${i === s.selectedShellIndex ? 'selected' : ''}" data-i="${i}" title="${sh.shellId} ${sh.verdict}">${i + 1}</button>`,
    )
    .join('');
  strip.querySelectorAll<HTMLButtonElement>('.shell-chip').forEach((b) => {
    b.onclick = () => selectShell(Number(b.dataset.i));
  });

  const shell = img.analysis.shells[Math.min(s.selectedShellIndex, img.analysis.shells.length - 1)];

  // 画布：自适应宽度
  const showRaw = el.querySelector<HTMLInputElement>('#toggleRaw')!.checked;
  const displayImg = showRaw ? img.raw : img.enhanced ?? img.corrected ?? img.raw;
  const maxW = wrap.clientWidth || 1200;
  const scale = Math.min(1, maxW / displayImg.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(displayImg.width * scale);
  canvas.height = Math.round(displayImg.height * scale);
  const ctx = canvas.getContext('2d')!;
  drawImage(ctx, displayImg, 0, 0, scale);
  drawOverlay(ctx, shell, scale, {
    showBeads: el.querySelector<HTMLInputElement>('#toggleBeads')!.checked,
    showLabels: true,
    showFuse: el.querySelector<HTMLInputElement>('#toggleFuse')!.checked,
    showCharge: el.querySelector<HTMLInputElement>('#toggleCharge')!.checked,
    highlightFindings: el.querySelector<HTMLInputElement>('#toggleFindings')!.checked,
  });
  wrap.innerHTML = '';
  wrap.appendChild(canvas);

  paintDetail(el, shell, img.backend, img.preprocessMs ?? 0);
  paintFusion(el, s, shell);
}

function paintDetail(el: HTMLElement, shell: ShellAnalysis, backend: string, preMs: number): void {
  const panel = el.querySelector<HTMLDivElement>('#detailPanel')!;
  const designTotal = shell.ringStats.reduce((sum, r) => sum + r.designCount, 0);
  panel.innerHTML = `
    <h2>${shell.shellId} <span class="pill ${shell.verdict}">${verdictLabel(shell.verdict)}</span></h2>
    <div class="metrics-grid">
      <div class="metric ${Math.abs(shell.beads.length - designTotal) <= 2 ? 'good' : 'bad'}">
        <div class="value">${shell.beads.length}</div><div class="label">检出珠数 / 设计 ${designTotal}</div>
      </div>
      <div class="metric ${shell.fuse.connected ? 'good' : 'bad'}">
        <div class="value">${shell.fuse.connected ? '连通' : '断裂'}</div><div class="label">引线状态</div>
      </div>
      <div class="metric">
        <div class="value">${shell.charge.voids.length}</div><div class="label">装药空洞</div>
      </div>
      <div class="metric">
        <div class="value">${shell.charge.cakes.length}</div><div class="label">装药结块</div>
      </div>
    </div>

    <h3>逐圈统计（角度间隔，度）</h3>
    ${shell.ringStats
      .map((r) => {
        const gapMm = r.meanRadiusPx ? '' : '';
        void gapMm;
        const meanGap = r.gapsRad.length
          ? (r.gapsRad.reduce((a, b) => a + b, 0) / r.gapsRad.length) * (180 / Math.PI)
          : 0;
        const ok = r.detectedCount === r.designCount;
        return `
        <div class="ring-stat-row">
          <span>第 ${r.ringIndex + 1} 圈（${r.layer === 'front' ? '前层' : r.layer === 'back' ? '后层' : '未知'}）</span>
          <span class="num" style="color:${ok ? 'var(--accent-2)' : 'var(--warn)'}">
            ${r.detectedCount}/${r.designCount} 颗 · 均间隔 ${meanGap.toFixed(1)}° / 设计 ${(r.designGapRad * 180 / Math.PI).toFixed(1)}°
          </span>
        </div>`;
      })
      .join('')}

    <h3>缺陷发现（${shell.findings.length}）</h3>
    ${
      shell.findings.length === 0
        ? '<div style="color:var(--accent-2)">未发现缺陷</div>'
        : shell.findings
            .map(
              (f) =>
                `<div style="margin:6px 0"><span class="finding-tag" style="color:${FINDING_COLORS[f.type] ?? '#fff'}">${defectLabel(f.type)}</span>
                 <span class="pill ${f.severity === 'high' ? 'reject' : 'review'}">${f.severity === 'high' ? '严重' : '中等'}</span>
                 <span style="color:var(--fg-dim);margin-left:6px">${f.message}</span></div>`,
            )
            .join('')
    }
    <p style="color:var(--fg-dim);font-size:12px;margin-top:14px">
      预处理后端：${backend.toUpperCase()} · 预处理 ${preMs.toFixed(0)}ms · 本弹分析 ${shell.elapsedMs.toFixed(0)}ms
    </p>
  `;
}

function paintFusion(el: HTMLElement, s: AppState, shell: ShellAnalysis): void {
  const panel = el.querySelector<HTMLDivElement>('#fusionPanel')!;
  const img = s.images.find((x) => x.imageId === s.selectedImageId);
  const fusion = img?.fusion?.find((f) => f.shellId === shell.shellId);
  if (!fusion) {
    panel.innerHTML = `<h2>双角度融合</h2><div class="empty-hint">未提供 90° 视角配对图。生成时勾选「同时生成 90° 视角」并完成两张分析后，此处显示前后层拆分结果。</div>`;
    return;
  }
  const front = fusion.beads.filter((b) => b.layer === 'front').length;
  const back = fusion.beads.filter((b) => b.layer === 'back').length;
  panel.innerHTML = `
    <h2>双角度融合（前后层拆分）</h2>
    <div class="metrics-grid">
      <div class="metric good"><div class="value">${fusion.beads.length}</div><div class="label">融合珠总数</div></div>
      <div class="metric"><div class="value">${front}</div><div class="label">推断前层</div></div>
      <div class="metric"><div class="value">${back}</div><div class="label">推断后层</div></div>
    </div>
    <h3>匹配情况</h3>
    <div class="ring-stat-row"><span>主视角未匹配上 90° 的珠</span><span class="num">${fusion.unmatchedView0}</span></div>
    <div class="ring-stat-row"><span>90° 视角未匹配上主视角的珠</span><span class="num">${fusion.unmatchedView90}</span></div>
    <div class="ring-stat-row"><span>融合耗时</span><span class="num">${fusion.elapsedMs.toFixed(1)}ms</span></div>
    <p style="color:var(--fg-dim);font-size:12px;margin-top:10px">
      利用 0° 投影 (x,y) 与 90° 投影 (z,y) 的 y 一致性配对，重建 (x,y,z)，把单视角下前后重叠的珠子按 z 符号拆到不同层。
    </p>
  `;
}

function verdictLabel(v: string): string {
  return v === 'pass' ? '合格' : v === 'reject' ? '拒收' : '复检';
}
function defectLabel(t: string): string {
  const map: Record<string, string> = {
    missing: '缺珠', shift: '移位', cluster: '挤堆',
    chargeVoid: '装药空洞', chargeCake: '装药结块', fuseBreak: '引线断裂',
  };
  return map[t] ?? t;
}

void totalDesignBeadCount;
