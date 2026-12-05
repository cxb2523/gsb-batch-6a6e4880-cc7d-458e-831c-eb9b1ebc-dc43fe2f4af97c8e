/**
 * Isolation lifecycle regression E2E (real-browser Playwright).
 *
 * Verifies the contract from the Region-volumes isolation work:
 *   1. Run mindmap on the bundled t1_crop sample, isolate a label ->
 *      HUD visible + overlay LUT reduced to that single region.
 *   2. Open Stats while isolated -> exactly one row/button shows the
 *      selected (active) state.
 *   3. Run mindmap-fast -> the previous isolation is gone (HUD hidden,
 *      isolation state cleared) and the new overlay has its complete
 *      palette (full seg.fullLut, many color rows). Re-opening Stats shows
 *      no residual selection.
 *   4. Isolate on the new model, export NATIVE labels while isolated ->
 *      the downloaded NIfTI contains the FULL label histogram (all
 *      regions), identical to seg.labels; isolation never trims export.
 *   5. Replace the base volume (open t1_crop again) -> isolation HUD hidden,
 *      isolation state cleared, Stats has no residual selected row/button.
 *
 * Usage:
 *   node tests/e2e/isolation-lifecycle.mjs
 * Env:
 *   BC_CHROME_PATH  path to a system Chrome/Chromium (otherwise Playwright's
 *                   bundled Chromium is used)
 *   BC_BACKEND      auto | webgpu | webgl2 | cpu (default: auto)
 *   BC_TEST_PORT    preview port (default: 0 = random)
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const backend = process.env.BC_BACKEND || 'auto'
const executablePath = process.env.BC_CHROME_PATH || undefined

function parseNiftiGz(filePath) {
  const rawBuf = fs.readFileSync(filePath)
  const raw = rawBuf[0] === 0x1f && rawBuf[1] === 0x8b ? zlib.gunzipSync(rawBuf) : rawBuf
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  assert.equal(dv.getInt32(0, true), 348, 'Expected little-endian NIfTI-1 header')
  const dims = [dv.getInt16(40, true), dv.getInt16(42, true), dv.getInt16(44, true), dv.getInt16(46, true)]
  const datatype = dv.getInt16(70, true)
  const voxOffset = Math.max(352, Math.round(dv.getFloat32(108, true)))
  const nvox = dims[1] * dims[2] * dims[3]
  const body = raw.subarray(voxOffset)
  let voxels
  if (datatype === 2) voxels = new Uint8Array(body.buffer, body.byteOffset, nvox)
  else if (datatype === 4) voxels = new Int16Array(body.buffer, body.byteOffset, nvox)
  else throw new Error(`Unexpected NIfTI datatype ${datatype}`)
  return { dims, datatype, voxels }
}

const waitTwoFrames = (page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

async function waitForBaseVolume(page) {
  await page.waitForFunction(
    () => window.__brainchop?.nv?.volumes?.length >= 1 && window.__brainchop.nv.volumes[0].img?.length > 0,
    { timeout: 30_000 },
  )
  await waitTwoFrames(page)
}

async function runModel(page, id) {
  await page.evaluate(async (mid) => {
    await window.__brainchop.runModelById(mid)
  }, id)
  await waitTwoFrames(page)
  return page.evaluate(() => ({
    busy: window.__brainchop.busy,
    backend: window.__brainchop.lastRun?.backend,
    segKind: window.__brainchop.seg?.kind,
    volumes: window.__brainchop.nv.volumes.length,
  }))
}

async function pickPresentLabel(page) {
  return page.evaluate(() => {
    const arr = window.__brainchop.seg.labels
    const hist = new Array(256).fill(0)
    for (let i = 0; i < arr.length; i++) hist[arr[i]]++
    let best = -1
    let bestCount = 0
    for (let l = 1; l < 256; l++) {
      if (hist[l] > bestCount) {
        bestCount = hist[l]
        best = l
      }
    }
    return { label: best, count: bestCount, name: window.__brainchop.seg.colormap?.labels?.[best] || `label ${best}`, hist }
  })
}

async function lutSummary(page) {
  return page.evaluate(() => {
    const lut = window.__brainchop.nv.volumes[1]?.colormapLabel?.lut
    if (!lut) return null
    let alphaRows = 0
    for (let i = 0; i < lut.length / 4; i++) if (lut[i * 4 + 3] > 0) alphaRows++
    return { rows: lut.length / 4, alphaRows }
  })
}

const previewServer = await preview({
  root,
  preview: { host: '127.0.0.1', port: Number(process.env.BC_TEST_PORT || 0), strictPort: false },
})
const baseUrl = previewServer.resolvedUrls.local[0].replace(/\/?$/, '/')
console.log(`Isolation lifecycle test server: ${baseUrl} (backend=${backend})`)

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--disable-service-workers'],
})

let page = null
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  await page.goto(`${baseUrl}?backend=${backend}`, { waitUntil: 'domcontentloaded' })
  await waitForBaseVolume(page)
  assert.equal(await page.evaluate(() => window.crossOriginIsolated), true, 'page must be cross-origin isolated')

  // ---- 1. mindmap + isolate ----
  const mm = await runModel(page, 'mindmap')
  assert.equal(mm.segKind, 'labels', `mindmap should produce labels, got ${mm.segKind} (backend=${mm.backend})`)
  assert.equal(mm.volumes, 2, 'mindmap should show base + overlay')
  const mmPick = await pickPresentLabel(page)
  assert.ok(mmPick.hist.filter((c, i) => i > 0 && c > 0).length >= 10, 'mindmap should contain many labels')

  await page.evaluate((l) => window.__brainchop.isolateLabel(l), mmPick.label)
  await waitTwoFrames(page)
  assert.equal(await page.locator('#isoHud').isHidden(), false, 'isolation HUD must be visible')
  const hudText = (await page.locator('#isoHud').textContent()) || ''
  assert.ok(hudText.trim().length > 0, 'HUD must contain region stats')
  const lutIso = await lutSummary(page)
  assert.equal(lutIso.alphaRows, 1, `isolated label LUT must carry exactly one colored row, got ${lutIso?.alphaRows}`)
  assert.deepEqual(await page.evaluate(() => window.__brainchop.isolationState), {
    label: mmPick.label,
    tissue: null,
    hudVisible: true,
  })

  // ---- 2. Stats selection reflects isolation while open ----
  await page.click('#saveStatsBtn')
  await page.waitForSelector('#statsPanel')
  await waitTwoFrames(page)
  const statsIso = await page.evaluate((label) => {
    const rows = [...document.querySelectorAll('#statsRows .stat-row')]
    const target = document.querySelector(`#statsRows .stat-row[data-label="${label}"]`)
    const btn = target?.querySelector('.stat-iso')
    return {
      activeRows: rows.filter((r) => r.classList.contains('is-isolated')).length,
      activeBtns: document.querySelectorAll('.stat-iso.active').length,
      targetRow: target?.classList.contains('is-isolated') || false,
      targetBtn: btn?.classList.contains('active') || false,
      ariaPressed: btn?.getAttribute('aria-pressed'),
    }
  }, mmPick.label)
  assert.equal(statsIso.activeRows, 1, 'exactly one stats row isolated')
  assert.equal(statsIso.activeBtns, 1, 'exactly one isolate button active')
  assert.ok(statsIso.targetRow && statsIso.targetBtn && statsIso.ariaPressed === 'true', 'target row/button must show selected state')
  // Stats modal uses hideClose (footer Close hidden); the X button dismisses it.
  await page.click('#dialogXBtn')
  await page.waitForFunction(() => !document.getElementById('appDialog')?.open)

  // ---- 3. Switch to mindmap-fast: old isolation fully cleared, palette complete ----
  const mf = await runModel(page, 'mindmap-fast')
  assert.equal(mf.segKind, 'labels', `mindmap-fast should produce labels, got ${mf.segKind} (backend=${mf.backend})`)
  assert.equal(await page.locator('#isoHud').isHidden(), true, 'HUD must be hidden after model switch')
  const stateAfterSwitch = await page.evaluate(() => window.__brainchop.isolationState)
  assert.deepEqual(stateAfterSwitch, { label: null, tissue: null, hudVisible: false }, 'isolation state must reset on new result')
  const lutFull = await lutSummary(page)
  assert.ok(lutFull.alphaRows >= 10, `new overlay LUT must be complete (>=10 rows), got ${lutFull?.alphaRows}`)
  assert.equal(
    await page.evaluate(() => window.__brainchop.nv.volumes[1]?.colormapLabel === window.__brainchop.seg?.fullLut),
    true,
    'new overlay must use the new model fullLut, not the old isolated slice',
  )
  const mfPick = await pickPresentLabel(page)

  await page.click('#saveStatsBtn')
  await page.waitForSelector('#statsPanel')
  await waitTwoFrames(page)
  const statsClean = await page.evaluate(() => ({
    rows: document.querySelectorAll('#statsRows .stat-row.is-isolated').length,
    btns: document.querySelectorAll('.stat-iso.active').length,
    pressed: [...document.querySelectorAll('.stat-iso')].filter((b) => b.getAttribute('aria-pressed') === 'true').length,
  }))
  assert.deepEqual(statsClean, { rows: 0, btns: 0, pressed: 0 }, 'Stats must have no residual selection after switch')
  await page.click('#dialogXBtn')
  await page.waitForFunction(() => !document.getElementById('appDialog')?.open)

  // ---- 4. Isolate again, export NATIVE labels: full labels must be in the file ----
  await page.evaluate((l) => window.__brainchop.isolateLabel(l), mfPick.label)
  await waitTwoFrames(page)
  assert.equal(await page.locator('#isoHud').isVisible(), true, 'second isolation HUD visible')
  const lutIso2 = await lutSummary(page)
  assert.equal(lutIso2.alphaRows, 1, 'second isolation LUT is single-region')
  const segHist = await page.evaluate(() => {
    const hist = new Array(256).fill(0)
    const arr = window.__brainchop.seg.labels
    for (let i = 0; i < arr.length; i++) hist[arr[i]]++
    return hist
  })

  await page.click('#saveBtn')
  await page.waitForSelector('.save-sheet')
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    page.click('.save-opt:has-text("Native space")'),
  ])
  await page.waitForFunction(() => !window.__brainchop.busy, { timeout: 120_000 })
  const suggested = download.suggestedFilename()
  assert.match(suggested, /_native\.nii\.gz$/, `unexpected native filename ${suggested}`)
  assert.doesNotMatch(suggested, /fs_|binary_mask/, 'default native export must be plain labels')
  const parsed = parseNiftiGz(await download.path())
  assert.deepEqual(parsed.dims, [3, 256, 256, 256], 'native export keeps the t1_crop 256^3 grid')
  assert.equal(parsed.datatype, 2, 'native labels export as UINT8')
  const exportedHist = new Array(256).fill(0)
  for (let i = 0; i < parsed.voxels.length; i++) exportedHist[parsed.voxels[i]]++
  assert.deepEqual(exportedHist, segHist, 'exported native labels must match the FULL seg.labels histogram while isolated')
  const distinct = exportedHist.reduce((n, c, i) => n + (i > 0 && c > 0 ? 1 : 0), 0)
  assert.ok(distinct >= 10, `export must contain all regions, not just the isolated one (distinct=${distinct})`)

  // ---- 4b. Conformed export while still isolated: same full label content.
  // Exports can dismiss the Save sheet in headless browser setups; close() is
  // a no-op when the dialog is already closed, so this is state-tolerant.
  // Reopen a fresh Save sheet for the second export (matches the real
  // open->export flow and the upstream browser-suite convention).
  await page.evaluate(() => document.getElementById('appDialog')?.close())
  await page.waitForFunction(() => !document.getElementById('appDialog')?.open)
  await page.click('#saveBtn')
  await page.waitForSelector('.save-sheet')
  const [confDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 180_000 }),
    page.click('.save-opt:has-text("Conformed space")'),
  ])
  await page.waitForFunction(() => !window.__brainchop.busy, { timeout: 180_000 })
  const confParsed = parseNiftiGz(await confDownload.path())
  assert.deepEqual(confParsed.dims, [3, 256, 256, 256], 'conformed labels must be on the 256^3 grid')
  assert.equal(confParsed.datatype, 2, 'conformed labels export as UINT8')
  const confHist = new Array(256).fill(0)
  for (let i = 0; i < confParsed.voxels.length; i++) confHist[confParsed.voxels[i]]++
  const confDistinct = confHist.reduce((n, c, i) => n + (i > 0 && c > 0 ? 1 : 0), 0)
  let histBinDiff = 0
  for (let l = 0; l < 256; l++) histBinDiff += Math.abs(confHist[l] - segHist[l])
  assert.ok(confDistinct >= 10, `conformed export must contain all regions (distinct=${confDistinct})`)
  assert.ok(histBinDiff < 5000, `conformed histogram must preserve the full label counts (binDiff=${histBinDiff})`)
  // Exports must not disturb the isolation UI.
  assert.equal(await page.locator('#isoHud').isVisible(), true, 'isolation stays active after exporting')
  // Dismiss the Save sheet before opening the base-replacement flow.
  await page.evaluate(() => document.getElementById('appDialog')?.close())
  await page.waitForFunction(() => !document.getElementById('appDialog')?.open)

  // ---- 5. Replace base volume: HUD + stats selection reset ----
  await page.click('#openBtn')
  await page.waitForSelector('.open-sheet', { timeout: 30_000 })
  // #openInputVolume is a hidden file input wired to the Open card button;
  // setInputFiles works on hidden inputs.
  await page.locator('#openInputVolume').setInputFiles(path.join(root, 'public', 't1_crop.nii.gz'))
  await page.waitForFunction(
    () =>
      !document.getElementById('appDialog')?.open &&
      window.__brainchop.nv.volumes.length === 1 &&
      window.__brainchop.seg === null &&
      !window.__brainchop.busy,
    { timeout: 60_000 },
  )
  await waitTwoFrames(page)
  assert.equal(await page.locator('#isoHud').isHidden(), true, 'HUD hidden after base replacement')
  assert.deepEqual(await page.evaluate(() => window.__brainchop.isolationState), {
    label: null,
    tissue: null,
    hudVisible: false,
  })

  await page.click('#saveStatsBtn')
  await page.waitForSelector('#appDialog')
  await waitTwoFrames(page)
  const statsAfterBase = await page.evaluate(() => ({
    title: document.getElementById('dialogTitle')?.textContent,
    rows: document.querySelectorAll('#statsRows .stat-row').length,
    isolatedRows: document.querySelectorAll('.stat-row.is-isolated').length,
    activeBtns: document.querySelectorAll('.stat-iso.active').length,
    pressed: [...document.querySelectorAll('.stat-iso')].filter((b) => b.getAttribute('aria-pressed') === 'true').length,
  }))
  assert.equal(statsAfterBase.isolatedRows + statsAfterBase.activeBtns + statsAfterBase.pressed, 0,
    `Stats must show no residual isolation selection after base replace: ${JSON.stringify(statsAfterBase)}`)

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`)
  console.log('\nISOLATION LIFECYCLE E2E PASSED')
} catch (error) {
  const shot = path.join(os.tmpdir(), 'isolation-lifecycle-fail.png')
  await page?.screenshot({ path: shot }).catch(() => {})
  console.error(`Isolation lifecycle E2E failed; screenshot: ${shot}`)
  throw error
} finally {
  await browser.close()
  previewServer.httpServer.close()
}
