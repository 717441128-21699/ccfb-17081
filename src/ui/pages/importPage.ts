// 透视片导入页：合成生成（口径/缺陷/噪声/双视角）或导入 .xray 文件
import { CALIBERS } from '../../sim/simulator.ts';
import type { Caliber, GroundTruthImage } from '../../types.ts';
import { generateBatch } from '../batchService.ts';
import { decodeXray, FloatImage } from '../../vision/image.ts';
import { getState, setState, subscribe, type LoadedImage } from '../store.ts';
import { gpuAvailable } from '../preprocessService.ts';
import { totalDesignBeadCount } from '../../sim/design.ts';
import { analyzeLoadedImage } from '../analysisActions.ts';
import { downloadXray } from '../xrayFile.ts';

export function renderImportPage(): HTMLElement {
  const el = document.createElement('div');
  const s = getState();

  el.innerHTML = `
    <div class="panel">
      <h2>合成透视片生成（带真值）</h2>
      <div class="row">
        <div class="field">
          <label>口径</label>
          <select id="caliber">${CALIBERS.map((c) => `<option value="${c}" ${c === 127 ? 'selected' : ''}>${c} mm</option>`).join('')}</select>
        </div>
        <div class="field">
          <label>每排弹数</label>
          <input type="number" id="shellCount" value="${s.shellCount}" min="1" max="40" style="width:90px">
        </div>
        <div class="field">
          <label>像素/毫米</label>
          <input type="number" id="pxPerMm" value="2" min="0.5" max="6" step="0.5" style="width:90px">
        </div>
        <div class="field">
          <label>噪声 σ</label>
          <input type="number" id="noise" value="0.018" min="0" max="0.1" step="0.002" style="width:90px">
        </div>
        <div class="field">
          <label>平场不均匀</label>
          <input type="number" id="flat" value="0.12" min="0" max="0.5" step="0.02" style="width:90px">
        </div>
        <div class="field">
          <label class="checkbox"><input type="checkbox" id="dual" checked> 同时生成 90° 视角</label>
        </div>
      </div>
      <div class="row" style="margin-top:16px">
        <button id="genBtn">生成透视片</button>
        <button id="genAnalyzeBtn" class="secondary">生成并分析</button>
        <span id="genHint" style="color:var(--fg-dim);font-size:12px"></span>
      </div>
      <div class="progress" id="progress" style="display:none"><div style="width:0%"></div></div>
    </div>

    <div class="panel">
      <h2>导入外部透视片（.xray 容器）</h2>
      <div class="dropzone" id="dropzone">
        拖入 .xray 文件，或 <label style="color:var(--accent);cursor:pointer;text-decoration:underline">点击选择
          <input type="file" id="fileInput" accept=".xray" hidden multiple>
        </label>
      </div>
      <p style="color:var(--fg-dim);font-size:12px;margin-top:10px">
        导入片需在选择口径后到「单弹分析」页处理；无真值时仅输出检测结果，不参与指标统计。
      </p>
    </div>

    <div class="panel">
      <h2>已加载图像</h2>
      <div id="imageList"></div>
    </div>
  `;

  el.querySelector<HTMLButtonElement>('#genBtn')!.onclick = () => generate(el, false);
  el.querySelector<HTMLButtonElement>('#genAnalyzeBtn')!.onclick = () => generate(el, true);

  // 文件导入
  const dz = el.querySelector<HTMLDivElement>('#dropzone')!;
  const fileInput = el.querySelector<HTMLInputElement>('#fileInput')!;
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('dragover'); };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    if (e.dataTransfer?.files) handleFiles(e.dataTransfer.files);
  };
  fileInput.onchange = () => fileInput.files && handleFiles(fileInput.files);

  renderImageList(el);
  return el;
}

async function handleFiles(files: FileList): Promise<void> {
  const s = getState();
  const loaded: LoadedImage[] = [];
  for (const file of Array.from(files)) {
    const buf = await file.arrayBuffer();
    const xray = decodeXray(buf);
    const raw = new FloatImage(xray.header.width, xray.header.height, xray.pixels);
    loaded.push({
      imageId: xray.header.imageId,
      raw,
      truth: (xray.truth as GroundTruthImage | null) ?? null,
      pxPerMm: xray.header.pxPerMm,
      viewAngleRad: xray.header.viewAngleRad,
      backend: 'cpu',
    });
  }
  setState({ images: [...s.images, ...loaded], selectedImageId: loaded[0]?.imageId ?? s.selectedImageId });
}

async function generate(el: HTMLElement, andAnalyze: boolean): Promise<void> {
  const caliber = Number(el.querySelector<HTMLSelectElement>('#caliber')!.value) as Caliber;
  const shellCount = Number(el.querySelector<HTMLInputElement>('#shellCount')!.value);
  const pxPerMm = Number(el.querySelector<HTMLInputElement>('#pxPerMm')!.value);
  const noiseLevel = Number(el.querySelector<HTMLInputElement>('#noise')!.value);
  const flatFieldAmplitude = Number(el.querySelector<HTMLInputElement>('#flat')!.value);
  const dual = el.querySelector<HTMLInputElement>('#dual')!.checked;
  const hint = el.querySelector<HTMLElement>('#genHint')!;
  const progress = el.querySelector<HTMLElement>('#progress')!;
  const bar = progress.querySelector('div')!;

  hint.textContent = '正在合成…';
  progress.style.display = 'block';
  bar.style.width = '20%';

  const batchId = `batch-${caliber}-${Date.now() % 100000}`;
  // 让出主线程一帧以渲染进度
  await new Promise((r) => setTimeout(r, 30));
  const batch = generateBatch({
    batchId, caliber, shellCount, pxPerMm, dualView: dual, noiseLevel, flatFieldAmplitude,
  });
  bar.style.width = '55%';

  const toLoaded = (sim: typeof batch.view0, angle: number): LoadedImage => ({
    imageId: sim.truth.imageId,
    raw: sim.image,
    truth: sim.truth,
    pxPerMm,
    viewAngleRad: angle,
    backend: 'cpu',
  });
  const v0 = toLoaded(batch.view0, 0);
  const v90 = batch.view90 ? toLoaded(batch.view90, Math.PI / 2) : undefined;
  if (v90) v0.paired = v90;

  setState({
    design: batch.design,
    shellCount,
    images: [v0, ...(v90 ? [v90] : [])],
    selectedImageId: v0.imageId,
    backend: gpuAvailable() ? 'webgl2' : 'cpu',
  });

  hint.textContent =
    `已生成 ${shellCount} 颗 ${caliber}mm 弹（设计珠 ${totalDesignBeadCount(batch.design)} 颗/弹）` +
    (dual ? '，含 0°/90° 双视角' : '');
  bar.style.width = '100%';

  if (andAnalyze) {
    await analyzeLoadedImage(v0.imageId, (pct) => { bar.style.width = `${55 + pct * 0.45}%`; });
    if (v90) await analyzeLoadedImage(v90.imageId, () => {});
    hint.textContent += '，分析完成 → 前往「单弹分析」查看';
  }
  setTimeout(() => { progress.style.display = 'none'; bar.style.width = '0%'; }, 800);
}

function renderImageList(el: HTMLElement): void {
  const host = el.querySelector('#imageList')!;
  const s = getState();
  if (s.images.length === 0) {
    host.innerHTML = '<div class="empty-hint">尚未加载图像</div>';
    return;
  }
  host.innerHTML = `
    <table>
      <thead><tr><th>图像 ID</th><th>尺寸</th><th>视角</th><th>弹数</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>
        ${s.images.map((img) => `
          <tr>
            <td class="mono">${img.imageId}</td>
            <td class="mono">${img.raw.width}×${img.raw.height}</td>
            <td>${(img.viewAngleRad * 180 / Math.PI).toFixed(0)}°</td>
            <td>${img.truth?.shells.length ?? '—'}</td>
            <td>${img.analysis ? `<span class="pill pass">已分析</span>` : '<span class="pill review">待分析</span>'}</td>
            <td>
              <button class="secondary" data-open="${img.imageId}">打开</button>
              <button class="secondary" data-download="${img.imageId}">下载 .xray</button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>`;
  host.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.open!;
      setState({ selectedImageId: id });
      location.hash = '#/analyze';
    };
  });
  host.querySelectorAll<HTMLButtonElement>('[data-download]').forEach((btn) => {
    btn.onclick = () => {
      const img = getState().images.find((x) => x.imageId === btn.dataset.download);
      if (img) downloadXray(img);
    };
  });
}

// 订阅状态变化，自动刷新已加载图像列表
subscribe(() => {
  const list = document.querySelector('#imageList');
  if (list) renderImageList(list.closest('.panel') as HTMLElement);
});
