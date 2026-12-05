// Headless verification of the in-page cloud self-test harness.
// The sandbox blocks Chrome's DevTools endpoint, so this drives headless
// Chrome in --dump-dom mode with a virtual time budget and parses the JSON
// report the harness renders into #selftest.
//
// Usage: node scripts/verify-cloud-runtime.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.argv[2] || 'http://127.0.0.1:5180/';
const TARGET = new URL('/__cloud_selftest', BASE).href;
const profile = mkdtempSync(join(tmpdir(), 'weather-selftest-')).replaceAll('/', '\\');
const stderrFile = join(tmpdir(), 'weather-selftest-stderr.txt');

const run = () =>
  new Promise((resolveRun, rejectRun) => {
    const chunks = [];
    const child = spawn(CHROME, [
      '--headless=new',
      '--no-sandbox',
      '--enable-unsafe-swiftshader',
      '--use-angle=swiftshader',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--virtual-time-budget=30000',
      '--run-all-compositor-stages-before-draw',
      '--dump-dom',
      TARGET,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => writeFileSync(stderrFile, d, { flag: 'a' }));
    child.on('error', rejectRun);
    child.on('close', () => resolveRun(Buffer.concat(chunks).toString('utf8')));
  });

const dom = await run();
const match = /<div[^>]*id="selftest"[^>]*>([\s\S]*?)<\/div>/.exec(dom);
if (!match) {
  console.error('Self-test node not found in dumped DOM.');
  console.error(dom.slice(0, 2000));
  process.exit(1);
}
const jsonText = match[1]
  .replaceAll('&quot;', '"')
  .replaceAll('&amp;', '&')
  .replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>')
  .trim();
let report;
try {
  report = JSON.parse(jsonText);
} catch (err) {
  console.error('Could not parse self-test report:', err);
  console.error(jsonText.slice(0, 2000));
  process.exit(1);
}

let failures = 0;
for (const r of report.results) {
  console.log(`${r.ok ? '  ok -' : 'FAIL -'} ${r.name}${r.ok || !r.detail ? '' : ` (${r.detail})`}`);
  if (!r.ok) failures++;
}
console.log(`\n${report.passed}/${report.total} cloud runtime checks passed.`);
process.exit(failures ? 1 : 0);
