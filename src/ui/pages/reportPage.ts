// 批次质检报告页：运行整批分析、汇总合格率/缺陷分布/耗时，逐弹结论表，导出 JSON
import { getState, setState, subscribe } from '../store.ts';
import { analyzeAll } from '../analysisActions.ts';
import { buildBatchReport } from '../analysisService.ts';
import { FINDING_COLORS } from '../render.ts';
import type { DefectType } from '../../types.ts';

const DEFECT_LABELS: Record<DefectType, string> = {
  missing: '缺珠',
  shift: '移位',
  cluster: '挤堆',
  chargeVoid: '装药空洞',
  chargeCake: '装药结块',
  fuseBreak: '引线断裂',
};

export function renderReportPage(): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = `
    <div class="panel">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">批次质检报告</h2>
        <div class="row">
          <button id="runAll">运行整批分析</button>
          <button id="exportJson" class="secondary" disabled>导出报告 JSON</button>
        </div>
      </div>
      <div class="progress" id="reportProgress" style="display:none"><div style="width:0%"></div></div>
      <div id="runLog" style="margin-top:12px"></div>
    </div>
    <div id="reportBody"></div>
  `;

  el.querySelector<HTMLButtonElement>('#runAll')!.onclick = () => runAll(el);
  el.querySelector<HTMLButtonElement>('#exportJson')!.onclick = () => exportJson(el);
  subscribe(() => paintReport(el));
  paintReport(el);
  return el;
}

async function runAll(el: HTMLElement): Promise<void> {
  const s = getState();
  if (s.images.length === 0) return;
  const progress = el.querySelector<HTMLElement>('#reportProgress')!;
  const bar = progress.querySelector('div')!;
  const log = el.querySelector<HTMLDivElement>('#runLog')!;
  progress.style.display = 'block';
  log.innerHTML = '';
  const line = (msg: string, cls = '') => {
    const d = document.createElement('div');
    d.className = 'log-line ' + cls;
    d.textContent = msg;
    log.appendChild(d);
  };
  line(`开始分析 ${s.images.length} 张透视片…`);
  const t0 = performance.now();
  await analyzeAll((pct, label) => {
    bar.style.width = `${pct * 100}%`;
    if (label) line(label);
  });
  const dt = performance.now() - t0;
  bar.style.width = '100%';

  const results = getState().images.map((x) => x.analysis!).filter(Boolean);
  const report = buildBatchReport(
    `batch-${Date.now() % 100000}`,
    getState().images.map((x) => x.imageId),
    results,
  );
  setState({ report });
  line(`整批完成：${report.totalShells} 颗，合格 ${report.passCount} / 复检 ${report.reviewCount} / 拒收 ${report.rejectCount}，总耗时 ${dt.toFixed(0)}ms`, 'ok');
  el.querySelector<HTMLButtonElement>('#exportJson')!.disabled = false;
}

function exportJson(el: HTMLElement): void {
  const report = getState().report;
  if (!report) return;
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${report.batchId}-report.json`;
  a.click();
  URL.revokeObjectURL(url);
  void el;
}

function paintReport(el: HTMLElement): void {
  const host = el.querySelector<HTMLDivElement>('#reportBody')!;
  const report = getState().report;
  if (!report) {
    host.innerHTML = '<div class="panel"><div class="empty-hint">尚未生成报告。点击「运行整批分析」。</div></div>';
    return;
  }
  const passRate = ((report.passCount / report.totalShells) * 100).toFixed(1);
  host.innerHTML = `
    <div class="panel">
      <h2>批次 ${report.batchId}</h2>
      <div class="metrics-grid">
        <div class="metric"><div class="value">${report.totalShells}</div><div class="label">抽检弹总数</div></div>
        <div class="metric good"><div class="value">${report.passCount}</div><div class="label">合格</div></div>
        <div class="metric warn"><div class="value">${report.reviewCount}</div><div class="label">需复检</div></div>
        <div class="metric bad"><div class="value">${report.rejectCount}</div><div class="label">拒收</div></div>
        <div class="metric"><div class="value">${passRate}%</div><div class="label">合格率</div></div>
        <div class="metric"><div class="value">${(report.totalElapsedMs / 1000).toFixed(2)}s</div><div class="label">分析总耗时</div></div>
      </div>

      <h3>缺陷类型分布</h3>
      <div class="row">
        ${(Object.keys(DEFECT_LABELS) as DefectType[])
          .map((k) => {
            const n = report.defectCounts[k] ?? 0;
            return `<div class="metric" style="min-width:130px">
              <div class="value" style="color:${FINDING_COLORS[k]}">${n}</div>
              <div class="label">${DEFECT_LABELS[k]}</div>
            </div>`;
          })
          .join('')}
      </div>
    </div>

    <div class="panel">
      <h2>逐弹结论</h2>
      <table>
        <thead><tr><th>弹号</th><th>口径</th><th>判定</th><th>设计珠</th><th>检出珠</th><th>缺陷</th><th>耗时(ms)</th></tr></thead>
        <tbody>
          ${report.records
            .map(
              (r) => `<tr>
                <td class="mono">${r.shellId}</td>
                <td class="mono">${r.caliberMm}</td>
                <td><span class="pill ${r.verdict}">${r.verdict === 'pass' ? '合格' : r.verdict === 'reject' ? '拒收' : '复检'}</span></td>
                <td class="mono">${r.beadCountDesign}</td>
                <td class="mono">${r.beadCountDetected}</td>
                <td>${r.findings.map((f) => `<span class="finding-tag" style="color:${FINDING_COLORS[f.type]}">${DEFECT_LABELS[f.type as DefectType] ?? f.type}</span>`).join('') || '—'}</td>
                <td class="mono">${r.elapsedMs.toFixed(0)}</td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}
