// 单弹分析页：透视片 + 检测叠加层，弹壳选择、视角切换、图层开关、逐珠/环/药/引信详情

import { store } from '../store';
import { paintToCanvas } from '../app-service';
import { drawOverlay, DEFECT_LABELS, DEFECT_COLORS, type OverlayOptions } from '../ui/overlay';
import { countBeads } from '../cv/bead-detect';

export function renderAnalysisPage(): HTMLElement {
  const el = document.createElement('div');
  const s = store.get();
  if (!s.pair || !s.analysisA || !s.correctedA) {
    el.innerHTML = '<h2 class="page-title">单弹分析</h2><div class="card empty-state">请先在导入页生成或导入透视片。</div>';
    return el;
  }

  el.innerHTML = `
    <h2 class="page-title">单弹分析</h2>
    <p class="page-sub">珠子分离计数、环角度间隔、开爆药密度、引信连通性的逐弹可视化。</p>
    <div class="toolbar">
      <div class="shell-grid" id="shell-grid" style="flex:1"></div>
    </div>
    <div class="toolbar">
      <div class="toolbar" style="margin:0">
        <button class="secondary small" id="view-A">视角 A（0°）</button>
        <button class="secondary small" id="view-B">视角 B（90°）</button>
      </div>
      <div class="spacer"></div>
      <div class="legend" id="layer-toggles"></div>
    </div>
    <div class="grid grid-2">
      <div class="card" style="padding:10px">
        <div class="canvas-wrap"><div class="canvas-stack" id="stack"></div></div>
        <div class="legend" style="margin-top:10px">
          <span><i style="background:${DEFECT_COLORS.shell}"></i>弹壳</span>
          <span><i style="background:${DEFECT_COLORS.bead}"></i>单珠</span>
          <span><i style="background:${DEFECT_COLORS.beadMulti}"></i>叠珠（数字=层数）</span>
          <span><i style="background:${DEFECT_COLORS.fuse}"></i>引信</span>
          <span><i style="background:${DEFECT_COLORS.void}"></i>空洞</span>
          <span><i style="background:${DEFECT_COLORS.cake}"></i>结块</span>
        </div>
      </div>
      <div>
        <div class="card" id="detail-card"></div>
      </div>
    </div>
  `;

  const opts: OverlayOptions = {
    showShells: true,
    showBeads: true,
    showRings: true,
    showCharge: true,
    showFuse: true,
    showDefects: true,
    showLabels: true,
  };

  const shellGrid = el.querySelector('#shell-grid')!;
  const stack = el.querySelector('#stack')!;
  const detailCard = el.querySelector('#detail-card')!;

  function currentAnalysis() {
    const view = store.get().activeView;
    return view === 'A' ? store.get().analysisA! : store.get().analysisB!;
  }
  function currentCorrected() {
    return store.get().activeView === 'A' ? store.get().correctedA! : store.get().correctedB!;
  }

  function renderShellGrid() {
    const analysis = currentAnalysis();
    const st = store.get();
    shellGrid.innerHTML = '';
    for (const sa of analysis.shells) {
      const chip = document.createElement('div');
      const bad = sa.defects.length > 0 || !sa.fuse.connected;
      chip.className = `shell-chip ${sa.shell.shellId === st.selectedShell ? 'selected' : ''} ${bad ? 'bad' : ''}`;
      chip.innerHTML = `<div class="id">#${sa.shell.shellId}</div><div class="sub">${countBeads(sa.beads)} 珠 · ${sa.defects.length} 缺陷</div>`;
      chip.addEventListener('click', () => {
        store.set({ selectedShell: sa.shell.shellId });
        renderAll();
      });
      shellGrid.appendChild(chip);
    }
  }

  function renderCanvas() {
    const st = store.get();
    const analysis = currentAnalysis();
    const sa = analysis.shells.find((x) => x.shell.shellId === st.selectedShell) ?? analysis.shells[0];
    stack.innerHTML = '';
    const base = document.createElement('canvas');
    base.className = 'base';
    const overlay = document.createElement('canvas');
    stack.appendChild(base);
    stack.appendChild(overlay);
    paintToCanvas(base, currentCorrected(), st.width, st.height);
    overlay.width = st.width;
    overlay.height = st.height;
    const ctx = overlay.getContext('2d')!;
    drawOverlay(ctx, sa, opts);
    // 点击画布选择最近弹壳
    overlay.addEventListener('click', (e) => {
      const rect = overlay.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * overlay.width;
      const y = ((e.clientY - rect.top) / rect.height) * overlay.height;
      let best = analysis.shells[0];
      let bd = Infinity;
      for (const s of analysis.shells) {
        const d = Math.hypot(s.shell.cx - x, s.shell.cy - y);
        if (d < bd) {
          bd = d;
          best = s;
        }
      }
      if (best) {
        store.set({ selectedShell: best.shell.shellId });
        renderAll();
      }
    });
  }

  function renderDetail() {
    const st = store.get();
    const analysis = currentAnalysis();
    const sa = analysis.shells.find((x) => x.shell.shellId === st.selectedShell) ?? analysis.shells[0];
    if (!sa) {
      detailCard.innerHTML = '<div class="empty-state">无分析数据</div>';
      return;
    }
    const design = st.design!;
    const detected = countBeads(sa.beads);
    const multi = sa.beads.filter((b) => b.multiplicity > 1);
    detailCard.innerHTML = `
      <h3 style="margin-top:0">弹 #${sa.shell.shellId} 分析结果（视角 ${st.activeView}）</h3>
      <div class="grid grid-3">
        <div class="metric ${Math.abs(detected - design.beads.length) <= 2 ? 'ok' : 'warn'}">
          <div class="value">${detected}</div><div class="label">检出珠数 / 设计 ${design.beads.length}</div>
        </div>
        <div class="metric"><div class="value">${multi.length}</div><div class="label">叠珠组（已拆分）</div></div>
        <div class="metric ${sa.fuse.connected ? 'ok' : 'bad'}">
          <div class="value">${sa.fuse.connected ? '连通' : '断裂'}</div><div class="label">引信状态 ${(sa.fuse.confidence * 100).toFixed(0)}%</div>
        </div>
      </div>
      <h4>环角度间隔</h4>
      <table>
        <thead><tr><th>环</th><th>估出珠数</th><th>设计珠数</th><th>角度间隔</th></tr></thead>
        <tbody>
          ${sa.rings
            .map(
              (r) => `<tr><td>${r.index + 1}</td><td>${r.count}</td><td>${design.rings[r.index]?.count ?? '-'}</td>
              <td class="mono">${(r.angularSpacing * (180 / Math.PI)).toFixed(1)}°</td></tr>`,
            )
            .join('')}
        </tbody>
      </table>
      <h4>开爆药</h4>
      <p class="muted" style="margin:4px 0">
        平均密度 ${sa.charge.densityMean.toFixed(3)} ·
        空洞 ${sa.charge.voids.length} 处 · 结块 ${sa.charge.cakes.length} 处
      </p>
      <h4>缺陷清单（${sa.defects.length}）</h4>
      ${
        sa.defects.length
          ? sa.defects
              .map(
                (d) =>
                  `<div class="defect-row"><span class="badge bad">${DEFECT_LABELS[d.type]}</span><span class="muted">${d.detail ?? ''}</span></div>`,
              )
              .join('')
          : '<div class="badge ok">未发现缺陷</div>'
      }
      <p class="muted mono" style="font-size:11px;margin-top:12px">本弹分析耗时 ${sa.timingMs.toFixed(0)} ms</p>
    `;
  }

  function renderLayerToggles() {
    const items: [keyof OverlayOptions, string][] = [
      ['showShells', '弹壳'],
      ['showBeads', '珠子'],
      ['showRings', '环'],
      ['showCharge', '开爆药'],
      ['showFuse', '引信'],
      ['showDefects', '缺陷标记'],
    ];
    const box = el.querySelector('#layer-toggles')!;
    box.innerHTML = items
      .map(
        ([key, label]) =>
          `<label class="checkbox-row"><input type="checkbox" data-key="${key}" ${opts[key] ? 'checked' : ''}/> ${label}</label>`,
      )
      .join('');
    box.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('change', () => {
        opts[inp.dataset.key as keyof OverlayOptions] = inp.checked;
        renderCanvas();
      });
    });
  }

  function renderViewButtons() {
    const st = store.get();
    el.querySelector<HTMLButtonElement>('#view-A')!.classList.toggle('small', true);
    el.querySelector<HTMLButtonElement>('#view-A')!.style.background = st.activeView === 'A' ? 'var(--accent)' : '';
    el.querySelector<HTMLButtonElement>('#view-B')!.style.background = st.activeView === 'B' ? 'var(--accent)' : '';
  }

  function renderAll() {
    renderViewButtons();
    renderShellGrid();
    renderCanvas();
    renderDetail();
  }

  el.querySelector('#view-A')!.addEventListener('click', () => {
    store.set({ activeView: 'A' });
    renderAll();
  });
  el.querySelector('#view-B')!.addEventListener('click', () => {
    store.set({ activeView: 'B' });
    renderAll();
  });

  renderLayerToggles();
  renderAll();
  return el;
}
