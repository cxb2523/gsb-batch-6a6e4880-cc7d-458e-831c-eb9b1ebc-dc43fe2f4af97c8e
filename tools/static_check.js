/* static_check.js — 本地静态服务冒烟：启动 HTTP 服务，验证页面与全部脚本资源可加载后自动退出
 * 用法：node tools/static_check.js
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 0;   // 0 = 由操作系统分配空闲端口，避免与残留进程冲突
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
  const p = path.join(ROOT, rel || 'index.html');
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' });
    res.end(d);
  });
});

function get(u, port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: u, headers: { Connection: 'close' } }, (r) => {
      let len = 0;
      r.on('data', c => { len += c.length; });
      r.on('end', () => resolve({ code: r.statusCode, len }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

srv.listen(PORT, '127.0.0.1', async () => {
  const actualPort = srv.address().port;
  const pages = [
    '/', '/index.html', '/css/style.css',
    '/js/i18n.js', '/js/units.js', '/js/colormap.js', '/js/gl-utils.js', '/js/camera.js',
    '/js/atmosphere.js', '/js/mie.js', '/js/radiation.js', '/js/physics.js', '/js/spectrum.js',
    '/js/phases.js', '/js/kessler.js', '/js/operators.js', '/js/timeseries.js', '/js/qc.js',
    '/js/export.js', '/js/validation.js', '/js/batch.js', '/js/recorder.js', '/js/report.js',
    '/js/help.js', '/js/clouds.js', '/js/sliceaxis.js', '/js/monitor.js', '/js/gui.js',
    '/js/integration.js', '/js/main.js',
  ];
  let allOk = true;
  for (const u of pages) {
    try {
      const r = await get(u, actualPort);
      if (r.code !== 200 || r.len === 0) { allOk = false; console.log('  ✗ ' + u + ' → ' + r.code + ' ' + r.len + 'B'); }
    } catch (e) { allOk = false; console.log('  ✗ ' + u + ' → ' + e.message); }
  }
  console.log(allOk ? '✓ 页面与全部 ' + pages.length + ' 个资源经本地 HTTP 正常加载（http://127.0.0.1:' + actualPort + '/）' : '✗ 存在加载失败');
  srv.close(() => process.exit(allOk ? 0 : 1));
});
