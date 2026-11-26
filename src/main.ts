// 应用入口：哈希路由 + 顶部导航

import './styles.css';
import { store } from './store';
import { renderImportPage } from './pages/import-page';
import { renderAnalysisPage } from './pages/analysis-page';
import { renderComparePage } from './pages/compare-page';
import { renderReportPage } from './pages/report-page';

const routes: Record<string, () => HTMLElement> = {
  '#/import': renderImportPage,
  '#/analysis': renderAnalysisPage,
  '#/compare': renderComparePage,
  '#/report': renderReportPage,
};

const navItems: [string, string][] = [
  ['#/import', '透视片导入'],
  ['#/analysis', '单弹分析'],
  ['#/compare', '设计比对'],
  ['#/report', '批次报告'],
];

function render(): void {
  const hash = location.hash || '#/import';
  const page = routes[hash] ?? renderImportPage;
  const app = document.querySelector('#app')!;
  app.innerHTML = `
    <header class="app-header">
      <h1>礼花弹 <span class="accent">X 光</span> 智能质检</h1>
      <nav class="nav">
        ${navItems.map(([h, label]) => `<a href="${h}" class="${h === hash ? 'active' : ''}">${label}</a>`).join('')}
      </nav>
      <div class="header-status" id="header-status"></div>
    </header>
    <main id="page"></main>
  `;
  document.querySelector('#page')!.appendChild(page());
  updateStatus();
}

function updateStatus(): void {
  const el = document.querySelector('#header-status');
  if (!el) return;
  const s = store.get();
  if (s.processing) {
    el.innerHTML = '<span class="spinner"></span> 处理中';
  } else if (s.report) {
    el.textContent = `${s.report.totalShells} 弹 · 合格 ${s.report.passed} · ${s.lastTimingMs.toFixed(0)}ms · ${s.useGpu ? 'GPU' : 'CPU'}校正`;
  } else {
    el.textContent = '就绪';
  }
}

window.addEventListener('hashchange', render);
store.subscribe(() => updateStatus());

if (!location.hash) location.hash = '#/import';
render();
