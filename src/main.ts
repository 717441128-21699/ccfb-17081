import './ui/styles.css';
import { generateDesign } from './sim/design.ts';
import { setState, subscribe, getState } from './ui/store.ts';
import { renderImportPage } from './ui/pages/importPage.ts';
import { renderAnalyzePage } from './ui/pages/analyzePage.ts';
import { renderComparePage } from './ui/pages/comparePage.ts';
import { renderReportPage } from './ui/pages/reportPage.ts';
import { gpuAvailable } from './ui/preprocessService.ts';

// 初始设计（默认 127mm），导入页生成批次时会替换
setState({
  design: generateDesign('design-127', 127),
  backend: typeof document !== 'undefined' && gpuAvailable() ? 'webgl2' : 'cpu',
});

const ROUTES: Record<string, () => HTMLElement> = {
  '#/import': renderImportPage,
  '#/analyze': renderAnalyzePage,
  '#/compare': renderComparePage,
  '#/report': renderReportPage,
};

function route(): void {
  const hash = location.hash || '#/import';
  const renderer = ROUTES[hash] ?? renderImportPage;
  const main = document.querySelector<HTMLElement>('main')!;
  main.innerHTML = '';
  main.appendChild(renderer());

  document.querySelectorAll<HTMLAnchorElement>('nav.tabs a').forEach((a) => {
    a.classList.toggle('active', a.getAttribute('href') === hash);
  });
}

window.addEventListener('hashchange', route);
route();

// 后端标识随状态更新
subscribe((s) => {
  const badge = document.querySelector<HTMLElement>('.backend-badge');
  if (badge) {
    badge.textContent = s.backend === 'webgl2' ? 'WebGL2 GPU' : 'CPU 回退';
    badge.className = 'backend-badge ' + s.backend;
  }
});
void getState;
