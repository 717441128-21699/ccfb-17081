// 批次质检报告页：整批合格率、缺陷分布、逐弹结论，可导出 JSON

import { store } from '../store';
import { DEFECT_LABELS } from '../ui/overlay';
import type { BatchReport } from '../types';

export function renderReportPage(): HTMLElement {
  const el = document.createElement('div');
  const s = store.get();
  const report: BatchReport | null = s.report;
  if (!report) {
    el.innerHTML = '<h2 class="page-title">批次质检报告</h2><div class="card empty-state">尚未生成批次，请先在导入页运行分析。</div>';
    return el;
  }

  const defectTotals = new Map<string, number>();
  for (const r of report.shellReports) {
    for (const d of r.defects) defectTotals.set(d.type, (defectTotals.get(d.type) ?? 0) + 1);
  }
  const passRate = ((report.passed / report.totalShells) * 100).toFixed(1);

  el.innerHTML = `
    <h2 class="page-title">批次质检报告</h2>
    <p class="page-sub">种子 ${report.frameSeed} · 生成于 ${new Date(report.generatedAt).toLocaleString()} · 分析耗时 ${report.timingMs.toFixed(0)} ms（双视角）</p>

    <div class="grid grid-4">
      <div class="metric"><div class="value">${report.totalShells}</div><div class="label">抽检弹数</div></div>
      <div class="metric ok"><div class="value">${report.passed}</div><div class="label">合格</div></div>
      <div class="metric bad"><div class="value">${report.failed}</div><div class="label">不合格</div></div>
      <div class="metric ${Number(passRate) >= 95 ? 'ok' : 'warn'}"><div class="value">${passRate}%</div><div class="label">批次合格率</div></div>
    </div>

    <div class="card" style="margin-top:16px">
      <h3 style="margin-top:0">缺陷类型分布</h3>
      <div class="grid grid-3">
        ${['missing', 'shift', 'crowd', 'void', 'cake', 'fuse_break']
          .map((t) => `<div class="metric"><div class="value" style="color:${(defectTotals.get(t) ?? 0) > 0 ? 'var(--bad)' : 'var(--ok)'}">${defectTotals.get(t) ?? 0}</div><div class="label">${DEFECT_LABELS[t]}</div></div>`)
          .join('')}
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="toolbar">
        <h3 style="margin:0">逐弹结论</h3>
        <div class="spacer"></div>
        <button class="secondary small" id="export-json">导出 JSON 报告</button>
        <button class="secondary small" id="export-csv">导出 CSV</button>
      </div>
      <table>
        <thead><tr><th>弹号</th><th>口径</th><th>检出/设计</th><th>计数误差</th><th>引信</th><th>缺陷</th><th>结论</th></tr></thead>
        <tbody>
          ${report.shellReports
            .map(
              (r) => `<tr>
                <td class="mono">#${r.shellId}</td>
                <td>${r.caliber}</td>
                <td class="mono">${r.beadCountDetected} / ${r.beadCountDesign}</td>
                <td class="mono">${r.countError}</td>
                <td>${r.fuseConnected ? '<span class="badge ok">连通</span>' : '<span class="badge bad">断裂</span>'}</td>
                <td>${
                  r.defects.length
                    ? [...new Set(r.defects.map((d) => d.type))].map((t) => `<span class="badge bad" style="margin-right:4px">${DEFECT_LABELS[t]}</span>`).join('')
                    : '<span class="badge ok">无</span>'
                }</td>
                <td>${r.pass ? '<span class="badge ok">合格</span>' : '<span class="badge bad">不合格</span>'}</td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  el.querySelector('#export-json')!.addEventListener('click', () => {
    download('qc-report.json', JSON.stringify(report, null, 2), 'application/json');
  });
  el.querySelector('#export-csv')!.addEventListener('click', () => {
    const header = 'shell,caliber,detected,design,countError,fuseConnected,defects,pass\n';
    const rows = report.shellReports
      .map((r) => `#${r.shellId},${r.caliber},${r.beadCountDetected},${r.beadCountDesign},${r.countError},${r.fuseConnected},${[...new Set(r.defects.map((d) => d.type))].join('|')},${r.pass}`)
      .join('\n');
    download('qc-report.csv', header + rows, 'text/csv');
  });
  return el;
}

function download(name: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
