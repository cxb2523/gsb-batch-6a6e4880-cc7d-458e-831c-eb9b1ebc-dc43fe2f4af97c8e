/* sync_test.js — occupancy 时序一致性 + 微物理 LUT 同步验收测试
 * 作者：Heinrich.Z & Tianyuan.J.Z
 * Copyright © 2026 Tianyuan.J.Z (Zhang Heinrich). All Rights Reserved.
 *
 * 验收点（对应用户需求）：
 *   A. 连续快速改参数触发多次 occupancy 请求 → 只有最新一代结果生效，晚到的旧结果被丢弃
 *   B. 负向用例：手工提交过期 reqId 的 Worker 结果 → 必须被丢弃，occAvail/纹理不被覆盖
 *   C. 云层开关/覆盖度/云底云顶/质量反馈变化 → 旧网格立即失效（occAvail=0），新网格反映新云场
 *   D. 关闭全部云层再开启 → 不残留旧跳过网格（空云场网格全 0，重开后重新有值）
 *   E. 切换 tintField → 3D LUT（id/版本/上传内容）与 2D 图例、归一化区间同源一致
 *   F. r_e 派生/固定模式、冰相比例、播云消散沟 uniform 与当前状态同步
 *   G. 资源生命周期：LUT 纹理只创建一次（切换只重传不新建）；dispose 后 create/delete 闭合
 *
 * Worker 用“可控延迟”的进程内替身：可以人为决定哪一代结果先/后返回，
 * 从而确定性地复现“旧请求晚到”的竞态，而不依赖真实线程调度。
 *
 * 运行：NODE_PATH=<harness node_modules> node tools/sync_test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0; const failures = [];
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (extra ? ' → ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
}
function section(t) { console.log('\n== ' + t + ' =='); }
function approx(a, b, eps) { return Math.abs(a - b) <= (eps || 1e-6); }

// ================= 指标收集（假 GL） =================
const M = {
  texCreated: 0, texDeleted: 0, fboCreated: 0, fboDeleted: 0,
  tex3d: 0, tex2d: 0, uniforms: {}, lastLut: null, lastOcc: null,
};

function fakeGL() {
  const consts = {
    COMPILE_STATUS: 1, LINK_STATUS: 2, VERTEX_SHADER: 3, FRAGMENT_SHADER: 4,
    TEXTURE_3D: 5, TEXTURE_2D: 6, R16F: 7, RED: 8, FLOAT: 9, RGBA: 10, UNSIGNED_BYTE: 11,
    TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13, LINEAR: 14, NEAREST: 15,
    TEXTURE_WRAP_S: 16, TEXTURE_WRAP_T: 17, TEXTURE_WRAP_R: 18, CLAMP_TO_EDGE: 19,
    FRAMEBUFFER: 20, COLOR_ATTACHMENT0: 21, DEPTH_TEST: 22, BLEND: 23, TRIANGLES: 24,
    TEXTURE0: 25, TEXTURE1: 26,
  };
  const special = {
    createShader: () => ({}), createProgram: () => ({}),
    createTexture: () => { M.texCreated++; return {}; },
    createFramebuffer: () => { M.fboCreated++; return {}; },
    createVertexArray: () => ({}),
    getShaderParameter: () => true, getProgramParameter: () => true,
    getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    getUniformLocation: (prog, name) => name,
    getError: () => 0, getExtension: () => null,
    deleteTexture: () => { M.texDeleted++; },
    deleteFramebuffer: () => { M.fboDeleted++; },
    drawArrays: () => {},
    // WebGL2 签名：texImage3D(target, level, ifmt, w, h, d, border, fmt, type, srcData) —— border 不能漏
    texImage3D: (target, level, ifmt, w, h, d, border, fmt, type, data) => {
      M.tex3d++;
      // Worker 结果以 transferable ArrayBuffer 送达（data 是 Float32Array 视图）
      if (data && data.buffer) M.lastOcc = Array.from(new Float32Array(data.buffer));
      else if (data && data.length) M.lastOcc = Array.from(data);
    },
    texImage2D: (target, level, ifmt, w, h, border, fmt, type, data) => {
      M.tex2d++;
      // 256×1 RGBA 的才是 LUT（TAA target 的 data 为 null）
      if (data && data.length === 256 * 4) M.lastLut = Array.from(data);
    },
    uniform1i: (loc, v) => { if (typeof loc === 'string') M.uniforms[loc] = v; },
    uniform1f: (loc, v) => { if (typeof loc === 'string') M.uniforms[loc] = v; },
    uniform2f: (loc, a, b) => { if (typeof loc === 'string') M.uniforms[loc] = [a, b]; },
    uniform3f: (loc, a, b, c) => { if (typeof loc === 'string') M.uniforms[loc] = [a, b, c]; },
    uniform2fv: () => {}, uniform3fv: () => {}, uniform4fv: () => {}, uniform1fv: () => {},
  };
  const cache = new Map();
  return new Proxy({}, {
    get(t, p) { if (p in consts) return consts[p]; if (special[p]) return special[p]; if (!cache.has(p)) cache.set(p, () => {}); return cache.get(p); },
    set() { return true; },
  });
}
function fake2D() {
  const cache = new Map();
  return new Proxy({}, {
    get(t, p) {
      if (p === 'measureText') return () => ({ width: 10 });
      if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (p === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      if (p === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      if (!cache.has(p)) cache.set(p, () => {});
      return cache.get(p);
    },
    set() { return true; },
  });
}

// ================= 可控延迟 Worker（进程内执行同一份 OCC_WORKER_SRC） =================
const blobSources = {}; let blobSeq = 0;
let workerCtorCount = 0, workerTerminated = 0;
let workerMode = 'auto';   // 'auto' = 立即返回；'manual' = 结果挂起，等待 flush(reqId)
const pending = new Map(); // reqId -> { handler, msg }

function installWorkerHooks(win) {
  const RealBlob = win.Blob;
  win.Blob = function (parts, opts) { const b = new RealBlob(parts || [], opts); b._cf_src = parts && parts[0]; return b; };
  win.URL.createObjectURL = (blob) => { const url = 'blob:cf/' + (++blobSeq); blobSources[url] = blob && blob._cf_src; return url; };
  win.URL.revokeObjectURL = () => {};
  class FakeWorker {
    constructor(url) {
      workerCtorCount++;
      this.url = url; this.onmessage = null; this._handler = null;
      const src = blobSources[url] || '';
      const fn = new Function('self', src + '\n;return (typeof self!=="undefined" && self.onmessage) ? self.onmessage : null;');
      const self = { postMessage: (msg) => { if (this.onmessage) this.onmessage({ data: msg }); } };
      this._handler = fn(self);
    }
    postMessage(msg) {
      const id = msg.reqId || 0;
      if (workerMode === 'manual') {
        // 挂起：测试自行决定返回时机与顺序（用于复现竞态）
        pending.set(id, { handler: this._handler, msg, owner: this });
      } else if (this._handler) {
        this._handler({ data: msg });
      }
    }
    terminate() { workerTerminated++; }
  }
  win.Worker = FakeWorker;
}
// 按指定 reqId 放行挂起的 Worker 结果（可乱序调用）
function flushReq(win, reqId) {
  const job = pending.get(reqId);
  if (!job) throw new Error('没有挂起的 reqId=' + reqId + ' 任务');
  pending.delete(reqId);
  job.handler({ data: job.msg });
}

// ================= 启动真实 index.html + 真实脚本顺序 =================
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'https://cloudfield.local/', runScripts: 'outside-only', pretendToBeVisual: true });
const win = dom.window;
win.HTMLCanvasElement.prototype.getContext = function (kind) { return kind === 'webgl2' ? fakeGL() : fake2D(); };
win.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,00';
win.requestAnimationFrame = (cb) => { win.__raf = cb; return 1; };
win.cancelAnimationFrame = () => {};
win.alert = (m) => { console.log('    [alert] ' + m); };
Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { get() { return 900; } });
Object.defineProperty(win.HTMLElement.prototype, 'clientHeight', { get() { return 560; } });
try { Object.defineProperty(win.document, 'readyState', { get: () => 'complete', configurable: true }); } catch (e) {}
installWorkerHooks(win);

const order = [...html.matchAll(/<script src="js\/([^"]+)"><\/script>/g)].map(m => m[1]);
let bootErr = null;
for (const f of order) {
  try { win.eval(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8')); }
  catch (e) { bootErr = bootErr || (f + ': ' + (e.stack || e.message).split('\n').slice(0, 4).join(' | ')); }
}
ok(!bootErr, '全部脚本按 index.html 顺序执行无异常', bootErr);

const A = win.Atmosphere, CMap = win.CMap;
const renderer = win.__cf.renderer;
const camFor = win.Camera ? new win.Camera(win.document.getElementById('gl')) : { pos: [0, 5, 20], fov: 1.0, setView() {} };
const S = A.STATE;
const DIM = 16;

// 工具：把全部云层切到给定 on 状态
function setAllLayers(on) { A.LAYER_ORDER.forEach(k => { S.layers[k].on = on; }); }
function occNonZeroCount() {
  if (!M.lastOcc) return -1;
  return M.lastOcc.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
}
function maxOcc() { return M.lastOcc ? Math.max.apply(null, M.lastOcc) : -1; }

// =====================================================================
section('A. 快速连改参数：最新一代 occupancy 生效，旧请求晚到被丢弃');
workerMode = 'manual';
// 关掉自动播放，避免主循环自己发请求干扰本用例
S.playing = false;
setAllLayers(true);
const seq0 = renderer.occSeq;   // 启动时 main.js 已发过一次初始请求，从当前代次继续编号
const r1 = renderer.requestOccupancy();
const r2 = renderer.requestOccupancy();   // 连续快速两次（模拟防抖窗口内连改参数）
const r3 = renderer.requestOccupancy();
ok(r1 === seq0 + 1 && r2 === seq0 + 2 && r3 === seq0 + 3,
  '每次请求分配递增 reqId（' + (seq0 + 1) + ',' + (seq0 + 2) + ',' + (seq0 + 3) + '，实际 ' + r1 + ',' + r2 + ',' + r3 + '）');
ok(renderer.occSeq === seq0 + 3, 'occSeq 停在最新请求（实际 ' + renderer.occSeq + '）');
ok(renderer.occAvail === 0, '新请求发出后旧网格立即失效（occAvail=0，实际 ' + renderer.occAvail + '）');
ok(pending.has(r1) && pending.has(r2) && pending.has(r3), '三代 Worker 任务均挂起（模拟计算耗时）');

// 旧结果先返回、新结果后返回（乱序）：r1、r2 都必须被丢弃
flushReq(win, r1);
ok(renderer.occAvail === 0 && renderer.occAppliedSeq === 0, '第 1 代（过期）结果返回 → 被丢弃，occAvail 仍为 0');
flushReq(win, r2);
ok(renderer.occAvail === 0 && renderer.occAppliedSeq === 0, '第 2 代（过期）结果晚到 → 被丢弃，occAvail 仍为 0');
flushReq(win, r3);
ok(renderer.occAvail === 1 && renderer.occAppliedSeq === r3, '最新一代结果返回 → 生效（occAppliedSeq=' + r3 + '）');
ok(M.tex3d >= 1, '最新结果已上传 3D 纹理（tex3d=' + M.tex3d + '）');

// =====================================================================
section('B. 负向用例：手工提交过期 Worker 结果');
const tex3dBefore = M.tex3d;
const staleId = renderer.occSeq - 1;
ok(staleId > 0, '存在可用于负向用例的过期 reqId（' + staleId + '）');
renderer.setOccupancy(new Float32Array(DIM * DIM * DIM).fill(9.9), DIM, staleId);   // 伪造过期代次
ok(M.tex3d === tex3dBefore, '过期 reqId 的 setOccupancy 不上传纹理（无新 texImage3D 调用）');
ok(renderer.occAppliedSeq === renderer.occSeq, '过期结果不改变已生效代次（仍为 ' + renderer.occSeq + '）');
// 无 reqId 的旧式调用（兼容路径）：允许应用，但不得把代次回滚到旧值
const appliedNow = renderer.occAppliedSeq;
renderer.setOccupancy(new Float32Array(DIM * DIM * DIM).fill(0), DIM);
ok(renderer.occAppliedSeq >= appliedNow, '无 reqId 调用走兼容路径，不回滚代次（' + appliedNow + ' → ' + renderer.occAppliedSeq + '）');

// =====================================================================
section('C. 云场参数变化：等待期无旧网格，新网格反映新云场');
workerMode = 'manual';
// C1 覆盖度大幅降低
S.layers.sc.coverage = 0.05;
const rc1 = renderer.requestOccupancy();
ok(renderer.occAvail === 0, '覆盖度变化后旧网格立即停用');
flushReq(win, rc1);
const lowCovMax = maxOcc();
ok(renderer.occAvail === 1 && lowCovMax >= 0, '低覆盖度网格计算完成并生效');

// C2 覆盖度恢复到高值
S.layers.sc.coverage = 0.95;
const rc2 = renderer.requestOccupancy();
ok(renderer.occAvail === 0, '覆盖度再次变化后旧网格立即停用（不拿低覆盖度网格挖空新云）');
flushReq(win, rc2);
const highCovMax = maxOcc();
ok(highCovMax >= lowCovMax, '高覆盖度网格的体素密度最大值不低于低覆盖度（' + highCovMax.toFixed(3) + ' ≥ ' + lowCovMax.toFixed(3) + '）');

// C3 云底/云顶变化：只保留 sc 单层，排除上层云对高度质心的干扰
setAllLayers(false); S.layers.sc.on = true;
S.layers.sc.base = 0.4; S.layers.sc.top = 1.8;
const rc3 = renderer.requestOccupancy(); flushReq(win, rc3);
// 取 sc 层所在高度带的体素（j 索引对应 y = (j+0.5)/16*15）
function occupiedJrows() {
  const rows = new Set();
  for (let k = 0; k < DIM; k++) for (let j = 0; j < DIM; j++) for (let i = 0; i < DIM; i++) {
    if (M.lastOcc[(k * DIM + j) * DIM + i] > 0.03) rows.add(j);
  }
  return rows;
}
const rowsLow = occupiedJrows();
S.layers.sc.base = 2.5; S.layers.sc.top = 4.5;
const rc4 = renderer.requestOccupancy(); flushReq(win, rc4);
const rowsHigh = occupiedJrows();
ok(rowsHigh.size > 0 && rowsLow.size > 0, '云底/云顶移动前后均算出非空网格');
const centroid = (set) => { let s = 0; set.forEach(v => { s += v; }); return s / set.size; };
ok(centroid(rowsHigh) > centroid(rowsLow), '云顶上移后有云体素高度质心上移（' + centroid(rowsLow).toFixed(2) + ' → ' + centroid(rowsHigh).toFixed(2) + ' 行）');
setAllLayers(true);

// C4 质量反馈（Kessler washout）：构造 qr 使有效密度被削减，网格密度应随之下降
S.layers.sc.base = 0.4; S.layers.sc.top = 1.8;
S.kessler.on = true; S.kessler.washoutFeedback = true;
S.kessler.qr = { ci: 0, cs: 0, sc: 0, cu: 0, cb: 0 };
const rc5 = renderer.requestOccupancy(); flushReq(win, rc5);
const normalMax = maxOcc();
S.kessler.qr.sc = 0.005;   // washoutFac = max(0.25, 1-150*0.005)=0.25
const rc6 = renderer.requestOccupancy(); flushReq(win, rc6);
const washedMax = maxOcc();
ok(washedMax < normalMax, '降水质量反馈削减密度后网格最大值下降（' + normalMax.toFixed(3) + ' → ' + washedMax.toFixed(3) + '）');
S.kessler.qr.sc = 0;
S.kessler.qr = { ci: 0, cs: 0, sc: 0, cu: 0, cb: 0 };

// =====================================================================
section('D. 关闭全部云层再开启：不残留旧跳过网格');
setAllLayers(true);
const ron = renderer.requestOccupancy(); flushReq(win, ron);
const onCount = occNonZeroCount();
ok(onCount > 0, '有云时网格含非空体素（' + onCount + ' 个）');
setAllLayers(false);
const roff = renderer.requestOccupancy();
ok(renderer.occAvail === 0, '关闭云层后、Worker 返回前旧网格立即停用（无残留跳过网格窗口）');
flushReq(win, roff);
ok(renderer.occAvail === 1 && occNonZeroCount() === 0, '全关后生效的网格严格全 0（不残留任何旧有云体素）');
setAllLayers(true);
const ron2 = renderer.requestOccupancy(); flushReq(win, ron2);
const onCount2 = occNonZeroCount();
ok(onCount2 > 0 && approx(onCount2, onCount, 0), '重开云层后网格重新含云，体素数与关闭前一致（' + onCount + ' → ' + onCount2 + '）');

// =====================================================================
section('E. tintField 切换：3D LUT 与 2D 图例/区间同源一致');
workerMode = 'auto';
S.viewMode = 'real';
S.tintField = 'off';
renderer.render(camFor, 1.0);   // 先建立 LUT 纹理基线（off 时也会绑定 lwc 占位 LUT）
ok(renderer._lutTex != null, '首次渲染创建 LUT 纹理');
const lutTexObj = renderer._lutTex;   // 记录 LUT 纹理对象身份（TAA 目标会因 resize 重建，不能用全局 texCreated 计数）
const fields = ['lwc', 'beta', 're', 'Nd'];
let lutUploads = 0, prevLut = null, lutIdsOk = true;
for (const fld of fields) {
  S.tintField = fld;
  renderer.render(camFor, 1.0);
  // ① uniform 字段代码
  const expectCode = fld === 'lwc' ? 1 : fld === 'beta' ? 2 : fld === 're' ? 3 : 4;
  ok(M.uniforms.uTintField === expectCode, 'tintField=' + fld + ' → uTintField=' + expectCode);
  // ② 归一化区间与 CMap 定义一致
  const cm = CMap.CMAPS[fld];
  const r = M.uniforms.uTintRange;
  ok(approx(r[0], cm.range[0]) && approx(r[1], cm.range[1]),
    'tintField=' + fld + ' 的 uTintRange 与 CMap 同源 [' + cm.range + ']（实际 [' + r + ']）');
  // ③ LUT 纹理内容 == CMap.lut(id)（同一份定义导出）
  const expectLut = Array.from(CMap.lut(fld));
  const gotLut = M.lastLut;
  const same = gotLut && gotLut.length === expectLut.length && expectLut.every((v, idx) => v === gotLut[idx]);
  ok(!!same, 'tintField=' + fld + ' 的 LUT 像素与 CMap.lut("' + fld + '") 完全一致');
  // ④ 2D 图例使用同一 id 与同一渐变定义
  win.Monitor.update(1.0, true);
  const legend = win.document.getElementById('legend');
  ok(!legend.classList.contains('hidden') && legend.innerHTML.indexOf(cm.unit) >= 0,
    'tintField=' + fld + ' 时 2D 图例可见且单位同源（' + cm.unit + '）');
  ok(legend.innerHTML.indexOf(CMap.gradientCSS(fld)) >= 0, '图例渐变 CSS 与 CMap.gradientCSS("' + fld + '") 同源');
  if (renderer._lutId !== fld) lutIdsOk = false;
  if (gotLut && prevLut && JSON.stringify(gotLut) !== JSON.stringify(prevLut)) lutUploads++;
  prevLut = gotLut ? gotLut.slice() : null;
}
ok(lutIdsOk, '渲染器内部 _lutId 始终跟随当前 tintField');
// LUT 纹理对象身份必须恒定：切换字段只重传 texImage2D 内容，绝不重复 createTexture
ok(renderer._lutTex === lutTexObj, '切换 tintField 期间 LUT 纹理对象复用、无重复创建（只重传 texImage2D）');

// 液水视图 + tint 叠加：LUT 必须是 tintField 的色标（而非 LWC），与图例一致
S.viewMode = 'water'; S.tintField = 'beta';
renderer.render(camFor, 1.0);
ok(renderer._lutId === 'beta', 'water 视图叠加 beta 时绑定 beta LUT（而非 lwc）');
ok(approx(M.uniforms.uTintRange[0], CMap.CMAPS.beta.range[0]) && approx(M.uniforms.uTintRange[1], CMap.CMAPS.beta.range[1]),
  'water+beta 的 uTintRange 为 beta 区间，与图例一致');
const betaLut = Array.from(CMap.lut('beta'));
ok(M.lastLut.every((v, idx) => v === betaLut[idx]), 'water+beta 的 LUT 内容为 beta 色标');
// 液水视图关闭叠加：回到 LWC 色标
S.tintField = 'off';
renderer.render(camFor, 1.0);
ok(renderer._lutId === 'lwc', 'water 视图关闭叠加后回到 lwc LUT');

// CMap 定义变更（bumpVersion）→ 同 id LUT 也必须重传。
// 注意：LUT 存的是归一化 t∈[0,1] 位置的颜色，改 range 不会改变 LUT 像素本身，
// 因此这里用 texImage2D 重传计数验证“纹理被重新上传”，并比对重传内容确属当前 CMap 定义。
S.viewMode = 'real'; S.tintField = 'lwc';
renderer.render(camFor, 1.0);
const uploadsBefore = M.tex2d;
const savedRange = CMap.CMAPS.lwc.range.slice();
CMap.CMAPS.lwc.range = [0.3, 1.2];
CMap.bumpVersion();
renderer.render(camFor, 1.0);
ok(M.tex2d === uploadsBefore + 1, 'bumpVersion 后同 id LUT 触发一次 texImage2D 重传（' + uploadsBefore + ' → ' + M.tex2d + '）');
const expectLutNow = Array.from(CMap.lut('lwc'));
ok(M.lastLut.length === expectLutNow.length && expectLutNow.every((v, idx) => v === M.lastLut[idx]),
  '重传的 LUT 内容取自当前 CMap 定义（与 CMap.lut("lwc") 逐字节一致）');
// uTintRange 也立即跟随新定义（区间同源）
ok(approx(M.uniforms.uTintRange[0], 0.3) && approx(M.uniforms.uTintRange[1], 1.2),
  'bumpVersion 后 uTintRange 跟随新定义（实际 [' + M.uniforms.uTintRange + ']）');
CMap.CMAPS.lwc.range = savedRange; CMap.bumpVersion();
S.tintField = 'off';

// =====================================================================
section('F. 微物理 uniform 与当前状态同步（r_e 模式 / 冰相 / 播云沟）');
// r_e 派生 vs 固定
S.micro.reMode = 'derived';
renderer.render(camFor, 1.0);
ok(M.uniforms.uReMode === 1, 'reMode=derived → uReMode=1');
S.micro.reMode = 'fixed';
renderer.render(camFor, 1.0);
ok(M.uniforms.uReMode === 0, 'reMode=fixed → uReMode=0');
S.micro.effRadiusUm = 17.5;
renderer.render(camFor, 1.0);
ok(approx(M.uniforms.uMicroRe, 17.5), '固定模式 uMicroRe 跟随滑块（17.5，实际 ' + M.uniforms.uMicroRe + '）');
S.micro.effRadiusUm = 8.0; S.micro.reMode = 'derived';
// 冰相比例 / 自动相态
S.micro.autoPhaseTemp = false; S.micro.iceFrac = 0.4;
renderer.render(camFor, 1.0);
ok(approx(M.uniforms.uIceFrac, 0.4) && M.uniforms.uAutoPhase === 0, '手动冰相比例 → uIceFrac=0.4, uAutoPhase=0');
S.micro.autoPhaseTemp = true;
renderer.render(camFor, 1.0);
ok(M.uniforms.uAutoPhase === 1, 'autoPhaseTemp → uAutoPhase=1');
S.micro.autoPhaseTemp = false; S.micro.iceFrac = 0;
// N（数浓度）
S.micro.ccnCoupled = false; S.micro.dropConc = 420;
renderer.render(camFor, 1.0);
ok(approx(M.uniforms.uMicroN, 420), 'uMicroN 跟随 dropConc（420，实际 ' + M.uniforms.uMicroN + '）');
// 播云消散沟开关与参数（构造过冷条件：1.1 km 处温度需低于 AgI 阈值 -5°C）
S.seeding.on = false;
renderer.render(camFor, 1.0);
ok(M.uniforms.uSeedOn === 0, '播云关闭 → uSeedOn=0');
const savedSurfT = S.surfaceTemp;
S.surfaceTemp = -10;   // 直减率 6.5°C/km → 1.1km 处约 -17°C，满足 WBF 冰化温度窗口
S.seeding.on = true; S.seeding.width = 3.3; S.seeding.diffK = 0.55; S.seeding.inpConc = 200;
renderer.render(camFor, 1.0);
ok(M.uniforms.uSeedOn === 1, '播云开启 → uSeedOn=1');
ok(approx(M.uniforms.uSeedParams[0], 3.3) && approx(M.uniforms.uSeedParams[1], 0.55),
  'uSeedParams 跟随 width/diffK（实际 ' + M.uniforms.uSeedParams + '）');
ok(M.uniforms.uSeedParams[2] > 0 && M.uniforms.uSeedParams[2] <= 0.95,
  '过冷条件下播云效率 eff 经 INP 饱和与温度窗口耦合后落在 (0,0.95]（实际 ' + M.uniforms.uSeedParams[2] + '）');
// 暖云硬约束：回到温暖地面后 eff 必须归零（T≥0 无 WBF 冰化）
S.surfaceTemp = 20;
renderer.render(camFor, 1.0);
ok(M.uniforms.uSeedParams[2] === 0, '暖云（播云高度 T≥0°C）时 eff 严格归零，硬约束生效（实际 ' + M.uniforms.uSeedParams[2] + '）');
S.surfaceTemp = savedSurfT; S.seeding.on = false;

// =====================================================================
section('G. 端到端：真实 RAF 主循环 + 防抖计时器下的请求时序');
workerMode = 'auto';   // 恢复自动返回，跑真实主循环
S.playing = false; S.autoLife = true;
setAllLayers(true);
const seqBeforeE2e = renderer.occSeq;
// 真实 setTimeout：jsdom 提供。onParamChange 内部 160ms 防抖后才发请求
win.__cf.onChange();
ok(renderer.occSeq === seqBeforeE2e, 'onParamChange 防抖窗口内不立即发请求（seq 未变）');
// 连改三次：每次都重置防抖计时器，最终只应发出一次请求
win.__cf.onChange(); win.__cf.onChange(); win.__cf.onChange();
setTimeout(() => {
  ok(renderer.occSeq === seqBeforeE2e + 1, '防抖结束后仅发出一次 occupancy 请求（seq ' + seqBeforeE2e + ' → ' + renderer.occSeq + '）');
  ok(renderer.occAvail === 1 && renderer.occAppliedSeq === renderer.occSeq, '自动返回的最新网格已生效');

  // 主循环自动刷新：播放 + washout 质量反馈驱动（autoLife 关闭也应刷新）
  S.playing = true; S.autoLife = false;
  S.kessler.on = true; S.kessler.washoutFeedback = true;
  const seqBeforeLoop = renderer.occSeq;
  // 主循环阈值为 2s；驱动 2.4s 帧（16ms/帧）
  let raf = win.__raf, now = win.performance.now();
  for (let i = 0; i < 150 && raf; i++) {
    now += 16; const next = raf; win.__raf = null; next(now); raf = win.__raf;
  }
  ok(renderer.occSeq > seqBeforeLoop, 'washout 质量反馈驱动下主循环自动重算 occupancy（seq ' + seqBeforeLoop + ' → ' + renderer.occSeq + '）');
  ok(renderer.occAppliedSeq === renderer.occSeq, '主循环刷新的网格代次与最新请求一致（无过期覆盖）');

  // 反向：播放但无任何时间变化驱动（autoLife/washout/耦合全关）→ 不重算
  S.autoLife = false; S.kessler.on = false; S.thermoCoupledBase = false;
  const seqIdle = renderer.occSeq;
  raf = win.__raf;
  for (let i = 0; i < 150 && raf; i++) {
    now += 16; const next = raf; win.__raf = null; next(now); raf = win.__raf;
  }
  ok(renderer.occSeq === seqIdle, '无时间变化驱动时主循环不做多余 occupancy 请求（seq 保持 ' + seqIdle + '）');
  S.playing = false;

  // =====================================================================
  section('H. 资源生命周期：纹理/帧缓冲/Worker 创建与释放成对');
  // 整个测试只构造了一个 CloudRenderer → Worker 只 new 一次
  ok(workerCtorCount === 1, 'Worker 仅创建一次（实际 ' + workerCtorCount + '），无重复 Worker 泄漏');
  // LUT 纹理全程只有一个对象
  ok(renderer._lutTex != null, 'LUT 纹理对象存在且全程复用');
  // Worker 不可用降级：requestOccupancy 返回 0 且不抛异常；已生效网格保持原状（不破坏当前画面），
  // 也不会产生任何新代次（避免无 Worker 时空转递增 seq）
  const savedWorker = renderer.worker;
  renderer.worker = null;
  let degradedOk = true, degradedDetail = '';
  try {
    const seqBeforeDeg = renderer.occSeq, availBeforeDeg = renderer.occAvail;
    const rid = renderer.requestOccupancy();
    degradedOk = (rid === 0 && renderer.occAvail === availBeforeDeg && renderer.occSeq === seqBeforeDeg);
    degradedDetail = 'rid=' + rid + ' avail ' + availBeforeDeg + '→' + renderer.occAvail + ' seqDelta=' + (renderer.occSeq - seqBeforeDeg);
  } catch (e) { degradedOk = false; degradedDetail = String(e && e.message); }
  ok(degradedOk, 'Worker 不可用时 requestOccupancy 安全降级（返回 0、不抛异常、状态不变；' + degradedDetail + '）');
  renderer.worker = savedWorker;
  const before = { tex: M.texCreated, fbo: M.fboCreated };
  renderer.dispose();
  ok(workerTerminated === 1, 'dispose 终止 Worker（terminate 调用 1 次）');
  ok(M.texDeleted === before.tex, 'dispose 删除全部已创建纹理（' + M.texDeleted + '/' + before.tex + '）');
  ok(M.fboDeleted === before.fbo, 'dispose 删除全部已创建帧缓冲（' + M.fboDeleted + '/' + before.fbo + '）');
  ok(renderer.occTex === null && renderer._lutTex === null && renderer.worker === null, 'dispose 后 occ/LUT 纹理与 Worker 引用均清空');

  console.log('\n========================================');
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败');
  if (failures.length) { console.log('失败项：'); failures.forEach(f => console.log('  - ' + f)); }
  console.log('========================================');
  process.exit(fail ? 1 : 0);
}, 300);   // 防抖窗口 160ms，300ms 后一定触发
