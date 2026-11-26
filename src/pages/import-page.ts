// 透视片导入页：合成数据生成参数 / 真实片上传 / 平场校正设置

import { store } from '../store';
import { runBatch } from '../app-service';
import type { Caliber } from '../store';

export function renderImportPage(): HTMLElement {
  const el = document.createElement('div');
  const s = store.get();
  el.innerHTML = `
    <h2 class="page-title">透视片导入</h2>
    <p class="page-sub">生成带真值的合成 X 光透视片（双视角），或导入真实拍片；平场校正支持 WebGL2 GPU 加速与 CPU 回退。</p>
    <div class="grid grid-2">
      <div class="card">
        <h3 style="margin-top:0">合成透视片生成</h3>
        <div class="grid grid-2">
          <div>
            <label>弹型口径</label>
            <select id="caliber">
              <option value="S" ${s.caliber === 'S' ? 'selected' : ''}>S 小口径（5 环）</option>
              <option value="M" ${s.caliber === 'M' ? 'selected' : ''}>M 中口径（6 环）</option>
              <option value="L" ${s.caliber === 'L' ? 'selected' : ''}>L 大口径（8 环）</option>
            </select>
          </div>
          <div>
            <label>随机种子</label>
            <input type="number" id="seed" value="${s.seed}" />
          </div>
          <div>
            <label>每批弹数</label>
            <input type="number" id="shells" value="20" min="1" max="40" />
          </div>
          <div>
            <label>排列列数</label>
            <input type="number" id="cols" value="5" min="2" max="10" />
          </div>
        </div>
        <h4>装填缺陷注入概率</h4>
        <div class="grid grid-3" id="rates">
          ${rateInput('missing', '缺珠', 0.3)}
          ${rateInput('shift', '移位', 0.35)}
          ${rateInput('crowd', '挤堆', 0.2)}
          ${rateInput('void', '药空洞', 0.25)}
          ${rateInput('cake', '药结块', 0.2)}
          ${rateInput('fuseBreak', '引信断', 0.12)}
        </div>
        <div class="toolbar" style="margin-top:16px">
          <button id="generate">生成并分析双视角片组</button>
          <label class="checkbox-row" style="margin:0">
            <input type="checkbox" id="useGpu" ${s.useGpu ? 'checked' : ''} />
            <span>WebGL2 GPU 校正</span>
          </label>
          <span id="gpu-hint" class="muted"></span>
        </div>
        <div id="gen-status"></div>
      </div>

      <div class="card">
        <h3 style="margin-top:0">真实透视片导入</h3>
        <p class="muted" style="font-size:13px">支持 8/16 位灰度 PNG。导入后可用估计平场或上传平场参考图校正。</p>
        <div class="toolbar">
          <input type="file" id="file-raw" accept="image/png,image/jpeg" />
        </div>
        <div class="toolbar">
          <input type="file" id="file-flat" accept="image/png,image/jpeg" title="平场参考（可选）" />
          <button class="secondary" id="estimate-flat" disabled>无平场时估计</button>
        </div>
        <div class="canvas-wrap" id="preview-wrap" style="min-height:160px">
          <div class="empty-state">尚未导入片子</div>
        </div>
        <p class="muted" style="font-size:12px;margin-top:10px">
          注：真实片无内置真值，缺陷判定基于设计图比对；合成片自带逐珠真值用于算法评测。
        </p>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <h3 style="margin-top:0">平场校正与图像增强管线</h3>
      <div class="grid grid-4">
        <div class="metric"><div class="value">暗场减除</div><div class="label">dark field 偏置校正</div></div>
        <div class="metric"><div class="value">增益归一</div><div class="label">flat field 乘性场校正</div></div>
        <div class="metric"><div class="value">对比度拉伸</div><div class="label">1%~99.5% 百分位</div></div>
        <div class="metric"><div class="value">非锐化增强</div><div class="label">σ=2.2 量=0.9</div></div>
      </div>
    </div>
  `;

  el.querySelector<HTMLSelectElement>('#caliber')!.addEventListener('change', (e) => {
    store.set({ caliber: (e.target as HTMLSelectElement).value as Caliber });
  });
  el.querySelector<HTMLInputElement>('#useGpu')!.addEventListener('change', (e) => {
    store.set({ useGpu: (e.target as HTMLInputElement).checked });
  });

  const gpuHint = el.querySelector('#gpu-hint')!;
  try {
    const c = document.createElement('canvas');
    gpuHint.textContent = c.getContext('webgl2') ? '当前浏览器支持 WebGL2' : '当前环境无 WebGL2，将使用 CPU';
  } catch {
    gpuHint.textContent = 'WebGL2 不可用，使用 CPU';
  }

  el.querySelector<HTMLButtonElement>('#generate')!.addEventListener('click', async () => {
    const caliber = el.querySelector<HTMLSelectElement>('#caliber')!.value as Caliber;
    const seed = Number(el.querySelector<HTMLInputElement>('#seed')!.value);
    const shells = Number(el.querySelector<HTMLInputElement>('#shells')!.value);
    const cols = Number(el.querySelector<HTMLInputElement>('#cols')!.value);
    const rates: Record<string, number> = {};
    el.querySelectorAll<HTMLInputElement>('#rates input').forEach((inp) => {
      rates[inp.dataset.key!] = Number(inp.value);
    });
    const status = el.querySelector('#gen-status')!;
    status.innerHTML = '<span class="spinner"></span> 正在生成、校正并分析…';
    try {
      await runBatch(seed, caliber, { shells, cols, rates: rates as never });
      status.innerHTML = '<span class="badge ok">完成</span> 片组已就绪，可进入单弹分析页。';
      store.set({ seed, caliber });
      location.hash = '#/analysis';
    } catch (err) {
      status.innerHTML = `<span class="badge bad">失败</span> ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  // 真实片预览（仅展示，不进入合成评测流）
  el.querySelector<HTMLInputElement>('#file-raw')!.addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const wrap = el.querySelector('#preview-wrap')!;
    wrap.innerHTML = `<img src="${url}" style="max-width:100%" alt="导入预览" />`;
    el.querySelector<HTMLButtonElement>('#estimate-flat')!.disabled = false;
  });

  return el;
}

function rateInput(key: string, label: string, value: number): string {
  return `
    <div>
      <label>${label}概率</label>
      <input type="number" data-key="${key}" value="${value}" step="0.05" min="0" max="1" />
    </div>`;
}
