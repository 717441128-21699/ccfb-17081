// 设计比对页：检测结果与设计图逐环逐珠对照，突出缺珠/移位/挤堆及叠珠拆分

import { store } from '../store';
import { paintToCanvas } from '../app-service';
import { drawOverlay, DEFECT_LABELS } from '../ui/overlay';
import { countBeads } from '../cv/bead-detect';

export function renderComparePage(): HTMLElement {
  const el = document.createElement('div');
  const s = store.get();
  if (!s.pair || !s.analysisA || !s.correctedA || !s.design) {
    el.innerHTML = '<h2 class="page-title">设计比对</h2><div class="card empty-state">请先在导入页生成透视片。</div>';
    return el;
  }
  const design = s.design;

  el.innerHTML = `
    <h2 class="page-title">设计比对</h2>
    <p class="page-sub">把检测珠子与设计图逐环对照，标出缺珠、移位、挤堆，并展示前后叠珠的拆分结果。</p>
    <div class="toolbar">
      <select id="shell-select" style="max-width:200px"></select>
      <div class="spacer"></div>
      <span class="muted mono">设计总珠数 ${design.beads.length} · ${design.rings.length} 环 · 珠径 ${design.beadRadiusPx}px</span>
    </div>
    <div class="grid grid-2">
      <div class="card" style="padding:10px"><div class="canvas-wrap"><div class="canvas-stack" id="stack"></div></div></div>
      <div class="card" id="side"></div>
    </div>
    <div class="card" style="margin-top:16px">
      <h3 style="margin-top:0">逐环比对</h3>
      <table id="ring-table"></table>
    </div>
  `;

  const select = el.querySelector<HTMLSelectElement>('#shell-select')!;
  s.analysisA.shells.forEach((sa) => {
    const opt = document.createElement('option');
    opt.value = String(sa.shell.shellId);
    opt.textContent = `弹 #${sa.shell.shellId}`;
    select.appendChild(opt);
  });
  select.value = String(s.selectedShell);

  function render() {
    const st = store.get();
    const shellId = Number(select.value);
    const analysis = st.analysisA!;
    const sa = analysis.shells.find((x) => x.shell.shellId === shellId) ?? analysis.shells[0];

    // 画布
    const stack = el.querySelector('#stack')!;
    stack.innerHTML = '';
    const base = document.createElement('canvas');
    base.className = 'base';
    const overlay = document.createElement('canvas');
    stack.appendChild(base);
    stack.appendChild(overlay);
    paintToCanvas(base, st.correctedA!, st.width, st.height);
    overlay.width = st.width;
    overlay.height = st.height;
    drawOverlay(overlay.getContext('2d')!, sa, {
      showShells: true,
      showBeads: true,
      showRings: true,
      showCharge: false,
      showFuse: false,
      showDefects: true,
      showLabels: true,
    });

    // 侧栏
    const detected = countBeads(sa.beads);
    const multiGroups = sa.beads.filter((b) => b.multiplicity > 1);
    const byType = new Map<string, number>();
    for (const d of sa.defects) byType.set(d.type, (byType.get(d.type) ?? 0) + 1);
    el.querySelector('#side')!.innerHTML = `
      <h3 style="margin-top:0">弹 #${sa.shell.shellId} 对照摘要</h3>
      <div class="grid grid-2">
        <div class="metric ${Math.abs(detected - design.beads.length) <= 2 ? 'ok' : 'warn'}">
          <div class="value">${detected}</div><div class="label">检出 / 设计 ${design.beads.length}</div>
        </div>
        <div class="metric"><div class="value">${multiGroups.length}</div><div class="label">叠珠组（透视重叠）</div></div>
      </div>
      <h4>缺陷分类计数</h4>
      ${['missing', 'shift', 'crowd', 'void', 'cake', 'fuse_break']
        .map((t) => `<div class="defect-row"><span class="badge ${byType.get(t) ? 'bad' : 'ok'}">${DEFECT_LABELS[t]}</span><strong>${byType.get(t) ?? 0}</strong></div>`)
        .join('')}
      <h4>叠珠拆分明细</h4>
      <div style="max-height:220px;overflow:auto">
      ${
        multiGroups.length
          ? multiGroups
              .slice(0, 30)
              .map(
                (b) =>
                  `<div class="defect-row mono" style="font-size:12px">珠位 (${b.x.toFixed(0)},${b.y.toFixed(0)}) → 拆为 <strong>${b.multiplicity}</strong> 颗，峰亮 ${b.peak.toFixed(2)}</div>`,
              )
              .join('')
          : '<p class="muted">无叠珠</p>'
      }
      </div>
    `;

    // 逐环表
    const rows = design.rings
      .map((dr) => {
        const fitted = sa.rings.find((r) => r.index === dr.index);
        const ringDefects = sa.defects.filter((d) => d.ring === dr.index);
        const delta = (fitted?.count ?? 0) - dr.count;
        return `<tr>
          <td>环 ${dr.index + 1}</td>
          <td>${dr.count}</td>
          <td class="mono">${fitted?.count ?? '-'}</td>
          <td class="${delta === 0 ? 'badge ok' : 'badge warn'}">${delta >= 0 ? '+' : ''}${delta}</td>
          <td class="mono">${fitted ? (fitted.angularSpacing * (180 / Math.PI)).toFixed(1) + '°' : '-'}</td>
          <td>${ringDefects.length ? ringDefects.map((d) => `<span class="badge bad" style="margin-right:4px">${DEFECT_LABELS[d.type]}</span>`).join('') : '<span class="badge ok">正常</span>'}</td>
        </tr>`;
      })
      .join('');
    el.querySelector('#ring-table')!.innerHTML = `
      <thead><tr><th>环</th><th>设计珠数</th><th>检出珠数</th><th>差值</th><th>角度间隔</th><th>缺陷</th></tr></thead>
      <tbody>${rows}</tbody>`;
  }

  select.addEventListener('change', () => {
    store.set({ selectedShell: Number(select.value) });
    render();
  });
  render();
  return el;
}
