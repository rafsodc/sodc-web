#!/usr/bin/env node
/* global window, document, location, requestAnimationFrame */
import process from 'node:process';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { fixture, installSyntheticTransport } from '../../e2e/performance/startup/fixture.mjs';
import { assertFreshOutput, graphGroups, journeys, reserveReportOutput, resourceTotals, sha256, sourceSnapshot, summarize, validateAssetBinding } from './section-intent-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const options = {}, args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 2) {
  if (!['--assets', '--output', '--pairs', '--profile', '--journey'].includes(args[index]) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node scripts/performance/section-intent-browser.mjs --assets <paired-assets> --output <report.json> [--pairs 10] [--profile normal|slow|both] [--journey all|name]');
  options[args[index].slice(2)] = args[index + 1];
}
if (!options.assets || !options.output) throw new Error('assets and output required');
const assets = path.resolve(options.assets), output = path.resolve(options.output), pairs = Number(options.pairs ?? 10);
assertFreshOutput(root, output);
if (path.extname(output) !== '.json' || output.startsWith(assets + path.sep)) throw new Error('report-must-be-new-json-outside-input-assets');
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 50) throw new Error('invalid-pairs');
const profiles = { normal: { latency: 0, downloadThroughput: -1, uploadThroughput: -1, cpu: 1 }, slow: { latency: 150, downloadThroughput: 200000, uploadThroughput: 93750, cpu: 4 } };
const selectedProfiles = !options.profile || options.profile === 'both' ? Object.keys(profiles) : [options.profile];
const selectedJourneys = !options.journey || options.journey === 'all' ? journeys : [options.journey];
if (selectedProfiles.some(name => !profiles[name]) || selectedJourneys.some(name => !journeys.includes(name))) throw new Error('unknown-profile-or-journey');
await reserveReportOutput(root, output, JSON.stringify({ schema: 'sodc-section-intent-browser/v1', status: 'setup', createdAt: new Date().toISOString() }) + '\n');
const inputFiles = ['scripts/performance/section-intent-browser.mjs', 'scripts/performance/section-intent-model.mjs', 'e2e/performance/startup/fixture.mjs'];
const inputBinding = async () => Object.fromEntries(await Promise.all(inputFiles.map(async file => [file, sha256(await readFile(path.join(root, file)))])));
async function inventory(directory, prefix = '') {
  const files = {};
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(files, await inventory(path.join(directory, entry.name), relative));
    else if (entry.isFile()) files[relative] = sha256(await readFile(path.join(directory, entry.name)));
    else throw new Error('nonregular-asset');
  }
  return files;
}
const buildReportBytes = await readFile(path.join(assets, 'build-report.json'));
const buildReport = JSON.parse(buildReportBytes);
if (buildReport.schema !== 'sodc-section-intent-build/v1') throw new Error('unrecognized-build-report');
const binding = { inputs: await inputBinding(), buildReportSha256: sha256(buildReportBytes), variants: {} };
const cache = new Map(), graphs = {};
for (const variant of ['baseline', 'candidate']) {
  const bytes = await readFile(path.join(assets, `${variant}-graph.json`)), graph = JSON.parse(bytes);
  if (sha256(bytes) !== buildReport.variants[variant].graphSha256 || graph.source.sha256 !== buildReport.variants[variant].sourceSha256) throw new Error('graph-build-binding-mismatch');
  const files = await inventory(path.join(assets, variant));
  validateAssetBinding(graph, files);
  graphs[variant] = graph;
  binding.variants[variant] = { graphSha256: sha256(bytes), source: graph.source, files, groups: graphGroups(graph) };
  for (const file of Object.keys(files)) {
    const target = path.join(assets, variant, file), bytes = await readFile(target);
    const gzip = ['.html', '.js', '.css', '.json', '.svg'].includes(path.extname(target)) ? gzipSync(bytes, { level: 9 }) : null;
    cache.set(target, { bytes, gzip });
  }
}
if (sourceSnapshot(root).sha256 !== graphs.candidate.source.sha256) throw new Error('candidate-source-does-not-match-build');
let active = 'baseline';
const server = createServer((request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405).end(); return; }
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  let relative;
  try { relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'; } catch { response.writeHead(400).end(); return; }
  const base = path.join(assets, active);
  let target = path.resolve(base, relative);
  if (!target.startsWith(base + path.sep)) { response.writeHead(400).end(); return; }
  if (!cache.has(target)) {
    if (pathname.startsWith('/assets/') || path.extname(pathname)) { response.writeHead(404).end(); return; }
    target = path.join(base, 'index.html');
  }
  if (!cache.has(target)) { response.writeHead(404).end(); return; }
  const type = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' })[path.extname(target)] ?? 'application/octet-stream';
  const { bytes, gzip } = cache.get(target), compressed = gzip && /\bgzip\b/.test(request.headers['accept-encoding'] ?? ''), body = compressed ? gzip : bytes;
  response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-length': body.length,
    ...(compressed ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}) });
  response.end(request.method === 'HEAD' ? undefined : body);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const sectionPath = `/sections/${fixture.sectionId}`;
const report = { schema: 'sodc-section-intent-browser/v1', label: 'Real production app; invented local data and intercepted transport; code-only section intent',
  createdAt: new Date().toISOString(), node: process.versions.node, profiles, selectedProfiles, journeys: selectedJourneys, pairs,
  viewport: { width: 1280, height: 800 }, leadMs: 300, shortAbandonMs: 50, afterAbandonObservationMs: 1000, coldIdleMs: 400,
  limitations: ['Loopback Chromium with gzip level 9 and synthetic read responses; not live Firebase, authentication or App Check attestation latency.',
    'Each sample has a fresh context. Strict transport interception disables HTTP cache. Evaluated modules are reused within a sample.',
    'CDP throttling applies to asset requests; intercepted invented backend replies do not model a backend network service.',
    'Hover/focus supply intentional 300 ms lead time, separately reported. A lower click-to-ready time is not an equal reduction in total journey time.',
    'click-only uses HTMLElement.click() without hover, focus or pointerdown and is untrusted; mouse-down and touch use trusted native input without deliberate lead.',
    'Keyboard traverses with real Tab to the first section navigation link, then Enter. Other journeys target the Home section card.',
    'Asset bytes count completed resource encodedBodySize by request start phase, including imports completing after activation; exclude headers, HTML and backend replies.',
    'Abandoned hover cost is observed for 1000 ms then until local assets settle; this is a bounded download window. No mutations or real data reads are allowed.'],
  binding, samples: [] };
let browser;
const persist = async () => { await mkdir(path.dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n'); };
async function run(variant, profile, journey, pair, position) {
  active = variant;
  const context = await browser.newContext({ viewport: report.viewport, serviceWorkers: 'block', hasTouch: true });
  const ledger = { synthetic: [], blocked: [] }, errors = [], inflight = new Set();
  const sample = { variant, profile, journey, pair, position, status: 'running', ledger, errors, metrics: {} };
  await installSyntheticTransport(context, origin, ledger, { journey: 'member' });
  await context.addInitScript(({ sectionPath }) => {
    window.__sectionIntentEvents = [];
    for (const name of ['pointerover', 'pointerout', 'pointerdown', 'focusin', 'click', 'keydown']) document.addEventListener(name, event => {
      const anchor = event.target.closest?.('a');
      if (['pointerover', 'pointerout'].includes(name) && event.relatedTarget?.closest?.('a') === anchor) return;
      if (anchor?.getAttribute('href') === sectionPath) window.__sectionIntentEvents.push({ name, at: performance.now(), trusted: event.isTrusted,
        pointerType: event.pointerType ?? null, button: event.button ?? null, key: event.key ?? null });
    }, true);
  }, { sectionPath });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().startsWith(origin + '/assets/')) inflight.add(request); });
  const finished = request => inflight.delete(request);
  page.on('requestfinished', finished); page.on('requestfailed', finished);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: profiles[profile].latency, downloadThroughput: profiles[profile].downloadThroughput, uploadThroughput: profiles[profile].uploadThroughput });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: profiles[profile].cpu });
  const settle = async () => {
    const deadline = Date.now() + 45000;
    while (inflight.size) { if (Date.now() > deadline) throw new Error('asset-settle-timeout'); await page.waitForTimeout(50); }
    await page.waitForTimeout(100);
    if (inflight.size) return settle();
  };
  try {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    const cold = await page.waitForFunction(() => window.__startupColdReady, undefined, { timeout: 45000 });
    sample.coldReady = await cold.jsonValue(); await cold.dispose();
    await page.waitForTimeout(report.coldIdleMs); await settle();
    sample.coldCheckpointAt = await page.evaluate(() => performance.now());
    const coldResources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => ({ path: new URL(entry.name).pathname })));
    const sectionFiles = binding.variants[variant].groups.sectionBeyondHome.map(file => '/' + file);
    if (coldResources.some(item => sectionFiles.includes(item.path))) throw new Error('cold-home-speculated-section');
    const target = journey === 'keyboard-focus' ? page.locator(`a[href="${sectionPath}"]`).first() : page.locator(`a[href="${sectionPath}"]`).last();
    sample.target = journey === 'keyboard-focus' ? 'first-section-navigation-link' : 'home-section-card';
    let intentAt = null, activationAt = null;
    const beforeIntentLedger = ledger.synthetic.length;
    const checkpoint = await page.evaluate(() => performance.now());
    const events = async () => page.evaluate(checkpoint => window.__sectionIntentEvents.filter(item => item.at >= checkpoint), checkpoint);
    if (['hover', 'abandon-short', 'abandon-long'].includes(journey)) {
      await target.hover();
      intentAt = (await events()).find(item => item.name === 'pointerover')?.at;
      if (intentAt == null) throw new Error('missing-pointer-intent');
      await page.waitForTimeout(journey === 'abandon-short' ? report.shortAbandonMs : report.leadMs);
      if (journey.startsWith('abandon')) { await page.mouse.move(1270, 790); await page.waitForTimeout(report.afterAbandonObservationMs); await settle(); }
    } else if (journey === 'keyboard-focus') {
      for (let index = 0; index < 30 && !(await target.evaluate(element => document.activeElement === element)); index++) await page.keyboard.press('Tab');
      if (!(await target.evaluate(element => document.activeElement === element))) throw new Error('keyboard-target-not-reached');
      intentAt = (await events()).find(item => item.name === 'focusin')?.at;
      if (intentAt == null) throw new Error('missing-keyboard-intent');
      await page.waitForTimeout(report.leadMs);
    } else if (journey === 'cold-idle') { await page.waitForTimeout(report.leadMs + report.afterAbandonObservationMs); await settle(); }
    sample.beforeActivationOperations = ledger.synthetic.slice(beforeIntentLedger);
    if (sample.beforeActivationOperations.length) throw new Error('intent-fetched-data');
    if (['hover', 'keyboard-focus', 'click-only', 'mouse-down', 'touch'].includes(journey)) {
      await page.evaluate(({ sectionPath }) => {
        let first;
        const observe = () => {
          const correct = location.pathname === sectionPath && !!document.querySelector('.page-header') &&
            [...document.querySelectorAll('a')].some(element => element.textContent.includes('Synthetic startup symposium')) && !document.querySelector('[role="progressbar"]');
          if (!correct) first = undefined;
          else if (first !== undefined) { window.__sectionIntentReady = { firstCorrectAt: first, confirmedAt: performance.now() }; return; }
          else first = performance.now();
          requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
      }, { sectionPath });
      if (journey === 'keyboard-focus') await page.keyboard.press('Enter');
      else if (journey === 'click-only') await target.evaluate(element => element.click());
      else if (journey === 'touch') {
        const box = await target.boundingBox();
        if (!box) throw new Error('missing-touch-target');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else if (journey === 'mouse-down') {
        const box = await target.boundingBox();
        if (!box) throw new Error('missing-mouse-target');
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down(); await page.mouse.up();
      } else await target.click();
      const handle = await page.waitForFunction(() => window.__sectionIntentReady, undefined, { polling: 'raf', timeout: 45000 });
      sample.sectionReady = await handle.jsonValue(); await handle.dispose();
      const actionEvents = await events();
      activationAt = actionEvents.find(item => item.name === 'click')?.at;
      if (activationAt == null) throw new Error('missing-activation-event');
      if (['mouse-down', 'touch'].includes(journey)) {
        intentAt = actionEvents.find(item => item.name === 'pointerdown')?.at;
        if (intentAt == null || !actionEvents.some(item => item.name === 'pointerdown' && item.trusted && item.pointerType === (journey === 'touch' ? 'touch' : 'mouse'))) throw new Error('missing-trusted-pointer-intent');
        const over = actionEvents.find(item => item.name === 'pointerover');
        if (over && intentAt - over.at >= 100) throw new Error('unexpected-hover-lead');
      }
      await settle();
    }
    sample.events = await events();
    if (journey.startsWith('abandon')) {
      sample.observedHoverMs = sample.events.find(item => item.name === 'pointerout')?.at - intentAt;
      if (!Number.isFinite(sample.observedHoverMs) || (journey === 'abandon-short' && sample.observedHoverMs >= 100)) throw new Error('abandon-dwell-outside-defined-window');
    }
    sample.intentAt = intentAt; sample.activationAt = activationAt;
    sample.resources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => ({ path: new URL(entry.name).pathname,
      startTime: entry.startTime, responseEnd: entry.responseEnd, duration: entry.duration, transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize })));
    const boundary = intentAt ?? activationAt ?? sample.coldCheckpointAt;
    sample.totals = { cold: resourceTotals(sample.resources.filter(item => item.startTime < boundary)),
      intent: resourceTotals(sample.resources.filter(item => item.startTime >= boundary && (activationAt == null || item.startTime < activationAt))),
      activation: resourceTotals(sample.resources.filter(item => activationAt != null && item.startTime >= activationAt)), total: resourceTotals(sample.resources) };
    sample.metrics = { coldReadyMs: sample.coldReady.confirmedAt, clickToReadyMs: activationAt == null ? null : sample.sectionReady.confirmedAt - activationAt,
      intentToReadyMs: intentAt == null || !sample.sectionReady ? null : sample.sectionReady.confirmedAt - intentAt,
      observedLeadMs: intentAt == null || activationAt == null ? null : activationAt - intentAt,
      coldAssetBytes: sample.totals.cold.encodedBodyBytes, intentAssetBytes: sample.totals.intent.encodedBodyBytes,
      activationAssetBytes: sample.totals.activation.encodedBodyBytes, totalAssetBytes: sample.totals.total.encodedBodyBytes, intentAssetRequests: sample.totals.intent.requests };
    if (journey === 'cold-idle' && sample.resources.some(item => sectionFiles.includes(item.path))) throw new Error('idle-speculated-section');
    if (journey === 'abandon-short' && variant === 'candidate' && sample.resources.some(item => sectionFiles.includes(item.path))) throw new Error('short-abandon-speculated-section');
    if (journey.startsWith('abandon') && new URL(page.url()).pathname !== '/') throw new Error('abandon-navigated');
    const unrelatedModules = ['src/features/admin/components/SectionAdminPage.tsx', 'src/features/sections/components/EventBookingWizard.tsx', 'src/features/sections/components/EventAttendees.tsx', 'src/shared/components/SafeMarkdown.tsx'];
    const unrelatedFiles = Object.keys(graphs[variant].assets).filter(file => unrelatedModules.some(module => Object.hasOwn(graphs[variant].assets[file].modules ?? {}, module)));
    if (sample.resources.some(item => unrelatedFiles.includes(item.path.slice(1)))) throw new Error('unrelated-task-download');
    if (errors.length || ledger.blocked.length) throw new Error('unexpected-network-or-browser-error');
    sample.status = 'passed';
  } catch (error) { sample.status = 'failed'; sample.failure = error.message; }
  finally { await context.close(); }
  report.samples.push(sample); await persist();
  process.stdout.write(`${profile} ${journey} pair ${pair} ${variant}: ${sample.status}${sample.failure ? ` (${sample.failure})` : ''}\n`);
  return sample.status === 'passed';
}
try {
  await persist();
  browser = await chromium.launch({ channel: 'chromium', headless: true });
  report.browser = browser.version();
  for (const profile of selectedProfiles) for (const journey of selectedJourneys) for (let pair = 1; pair <= pairs; pair++) {
    const order = pair % 2 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
    for (let index = 0; index < order.length; index++) if (!(await run(order[index], profile, journey, pair, index + 1))) throw new Error('sample-failed-see-retained-report');
  }
  for (const variant of ['baseline', 'candidate']) {
    if (JSON.stringify(await inventory(path.join(assets, variant))) !== JSON.stringify(binding.variants[variant].files)) throw new Error('assets-changed-during-measurement');
    if (sha256(await readFile(path.join(assets, `${variant}-graph.json`))) !== binding.variants[variant].graphSha256) throw new Error('graph-changed-during-measurement');
  }
  if (sha256(await readFile(path.join(assets, 'build-report.json'))) !== binding.buildReportSha256 || JSON.stringify(await inputBinding()) !== JSON.stringify(binding.inputs)) throw new Error('measurement-input-changed');
  if (sourceSnapshot(root).sha256 !== graphs.candidate.source.sha256) throw new Error('candidate-source-changed-during-measurement');
  report.completedAt = new Date().toISOString(); report.complete = report.samples.length === pairs * 2 * selectedProfiles.length * selectedJourneys.length && report.samples.every(sample => sample.status === 'passed');
  report.integrity = 'All asset, graph, build-report, candidate source and browser/fixture/model hashes unchanged after full cohort';
  report.summary = summarize(report.samples, selectedProfiles, selectedJourneys); await persist();
} catch (error) { report.complete = false; report.failure = error.message; await persist(); process.exitCode = 1; }
finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
