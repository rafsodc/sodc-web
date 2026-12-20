#!/usr/bin/env node
/* global window, document, location, requestAnimationFrame, MutationObserver */
import process from 'node:process';
import { createServer } from 'node:http';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium, devices } from '@playwright/test';
import { createDataset } from '../../e2e/performance/home-history/fixture.mjs';
import { installHomeCardTransferTransport, createCallableResponseHandler } from '../../e2e/performance/home-card-transfer/fixture.mjs';
import { assertFreshOutput, reserveReportOutput, scenarios, sha256, sourceSnapshot, summarize, validateAssetBinding } from './home-card-transfer-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const options = {}, args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 2) {
  if (!['--assets', '--output', '--pairs', '--compression', '--profile', '--viewport', '--scenario', '--pilot'].includes(args[index]) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node scripts/performance/home-card-transfer-browser.mjs --assets <built-assets> --output <new.json> [--pairs 5] [--compression gzip|identity] [--profile normal|slow|both] [--viewport desktop|mobile|both] [--scenario small|history|fanout|rich-history|all] [--pilot true|false]');
  if (Object.hasOwn(options, args[index].slice(2))) throw new Error('duplicate-option');
  options[args[index].slice(2)] = args[index + 1];
}
const insist = (ok, code) => { if (!ok) throw new Error(code); };
insist(Number(process.versions.node.split('.')[0]) === 24, 'node-24-required');
insist(options.assets && options.output, 'assets-and-output-required');
insist(options.pilot === undefined || ['true', 'false'].includes(options.pilot), 'invalid-pilot');
const pilot = options.pilot === 'true';
const repetitions = Number(options.pairs ?? (pilot ? 1 : 5));
const compression = options.compression ?? 'gzip';
insist(['gzip', 'identity'].includes(compression), 'invalid-compression');
insist(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 30 && (!pilot || repetitions === 1), 'invalid-pairs');
const profiles = { normal: { latency: 0, downloadThroughput: -1, uploadThroughput: -1, cpu: 1 },
  slow: { latency: 150, downloadThroughput: 200000, uploadThroughput: 93750, cpu: 4 } };
const viewports = { desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: false, isMobile: false },
  mobile: Object.fromEntries(Object.entries(devices['Pixel 7']).filter(([key]) => key !== 'defaultBrowserType')) };
const select = (value, names, all) => !value || all.includes(value) ? [...names] : (insist(names.includes(value), 'invalid-matrix-selector'), [value]);
const selectedProfiles = select(options.profile, Object.keys(profiles), ['all', 'both']);
const selectedViewports = select(options.viewport, Object.keys(viewports), ['all', 'both']);
const selectedScenarios = select(options.scenario, scenarios, ['all']);
const assetsDirectory = path.resolve(options.assets), output = path.resolve(options.output);
assertFreshOutput(root, output);
insist(path.extname(output) === '.json' && !output.startsWith(assetsDirectory + path.sep), 'new-json-report-outside-assets-required');
await reserveReportOutput(root, output, JSON.stringify({ schema: 'sodc-home-card-transfer-browser/v1', status: 'setup', pilot }) + '\n');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const inputFiles = ['scripts/performance/home-card-transfer-build.mjs', 'scripts/performance/home-card-transfer-browser.mjs',
  'scripts/performance/home-card-transfer-model.mjs', 'e2e/performance/home-card-transfer/fixture.mjs',
  'e2e/performance/home-card-transfer/prototype.ts', 'scripts/performance/home-history-model.mjs',
  'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
  'e2e/performance/home-history/fixture.mjs', 'e2e/performance/startup/fixture.mjs'];
const inputBinding = async () => Object.fromEntries(await Promise.all(inputFiles.map(async file => [file, sha256(await readFile(path.join(root, file)))])));
async function inventory(directory, prefix = '') {
  const files = {};
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(files, await inventory(path.join(directory, entry.name), name));
    else if (entry.isFile()) files[name] = sha256(await readFile(path.join(directory, entry.name)));
    else throw new Error('nonregular-asset');
  }
  return files;
}
const buildBytes = await readFile(path.join(assetsDirectory, 'build-report.json'));
const build = JSON.parse(buildBytes);
insist(build.schema === 'sodc-home-card-transfer-build/v1' && build.status === 'built' && build.appBase === '6ec8bce28feb9888a63d40fa066b36f01b8f696d', 'unrecognized-build');
for (const file of Object.keys(build.harness)) if (!inputFiles.includes(file)) inputFiles.push(file);
const binding = { inputs: await inputBinding(), buildReportSha256: sha256(buildBytes), source: build.source, variants: {} };
for (const [file, expected] of Object.entries(build.harness)) insist(binding.inputs[file] === expected, 'build-harness-binding-mismatch:' + file);
const caches = {};
for (const variant of ['baseline', 'candidate']) {
  const bytes = await readFile(path.join(assetsDirectory, `${variant}-graph.json`)), graph = JSON.parse(bytes);
  const files = await inventory(path.join(assetsDirectory, variant));
  insist(build.variants[variant].graphSha256 === sha256(bytes) && build.variants[variant].sourceSha256 === graph.source.sha256 &&
    graph.source.sha256 === build.source.sha256, 'graph-binding-mismatch');
  validateAssetBinding(graph, files);
  binding.variants[variant] = { graphSha256: sha256(bytes), sourceSha256: graph.source.sha256, files };
  caches[variant] = new Map();
  for (const name of Object.keys(files)) {
    const body = await readFile(path.join(assetsDirectory, variant, name));
    caches[variant].set(name, { bytes: body, gzip: ['.html', '.js', '.css', '.json', '.svg'].includes(path.extname(name)) ? gzipSync(body, { level: 9 }) : null });
  }
}
insist(sourceSnapshot(root).sha256 === build.source.sha256, 'source-does-not-match-build');
async function createSampleServer(dataset, variant, ledger) {
  const callable = createCallableResponseHandler({ dataset, variant, ledger, compression });
  const cache = caches[variant], requests = [];
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const row = { method: request.method, path: pathname, status: null }; requests.push(row);
    response.on('finish', () => { row.status = response.statusCode; });
    try {
      if (await callable.handle(request, response)) return;
      const end = (status, body = '') => { row.status = status; response.writeHead(status).end(body); };
      if (!['GET', 'HEAD'].includes(request.method)) { end(405); return; }
      let name;
      try { name = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'; } catch { end(400); return; }
      if (name.split('/').some(part => part === '..' || part === '.') || name.includes('\\')) { end(400); return; }
      if (!cache.has(name)) {
        if (pathname.startsWith('/assets/') || path.extname(pathname)) { end(404); return; }
        name = 'index.html';
      }
      const asset = cache.get(name);
      if (!asset) { end(404); return; }
      const compressed = asset.gzip && /\bgzip\b/.test(request.headers['accept-encoding'] ?? '');
      const body = compressed ? asset.gzip : asset.bytes;
      const type = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' })[path.extname(name)] ?? 'application/octet-stream';
      row.status = 200;
      response.writeHead(200, { 'content-type': type, 'content-length': body.length, 'cache-control': 'no-store',
        ...(compressed ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}) });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch { response.destroy(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, server, requests, catalog: callable.catalog };
}
const cohortReferenceMs = Date.now(); // Dates only: never freeze Date, timers, Auth or the 30-second freshness clock.
const datasets = Object.fromEntries(selectedScenarios.map(name => [name, createDataset(name, cohortReferenceMs)]));
const report = { schema: 'sodc-home-card-transfer-browser/v1', complete: false, mode: pilot ? 'pilot' : 'paired-comparison',
  createdAt: new Date().toISOString(), cohortReferenceMs, appBase: build.appBase, node: process.versions.node, pairs: repetitions, compression,
  profiles, viewports, selectedProfiles, selectedViewports, selectedScenarios, binding,
  plannedSamples: repetitions * selectedProfiles.length * selectedViewports.length * selectedScenarios.length * 2,
  fixtures: Object.fromEntries(Object.entries(datasets).map(([name, dataset]) => [name, { definition: dataset.definition,
    datasetSha256: sha256(JSON.stringify(dataset)), role: dataset.role, payloads: dataset.payloads,
    descriptionModel: dataset.descriptionModel, expected: { homeEventIds: dataset.expected.homeEventIds,
      homeSectionIds: dataset.expected.homeSectionIds, upcomingEventIds: dataset.expected.upcomingEventIds,
      pastEventIds: dataset.expected.pastEventIds, descriptionUtf8Bytes: dataset.expected.description.utf8Bytes,
      descriptionSha256: sha256(dataset.expected.description.details) } }])),
  limitations: [
    'Paired optimized full-App builds with shared build-only Functions emulator URL wiring. Candidate changes only the Home loader/cache path through a build-plugin prototype; no production source or backend is deployed.',
    'Pixel 7 is Chromium viewport/DPR/user-agent/touch emulation on this Mac, not physical Android, iOS or Safari.',
    'Measured callable JSON uses native SDK POST to the same loopback HTTP/1.1 server as assets, with actual gzip or identity bodies and pre-navigation CDP shaping. This models local bandwidth/latency, not cloud execution, TLS, CORS preflight, HTTP2/3 or production networking.',
    'Auth/App Check/Data Connect bootstrap and mobile GAPI iframe initialization remain offline synthetic fulfillment. Their network cost, OAuth correctness and real authentication are not measured; measured callables are never fulfilled by Playwright.',
    'Fresh context and an immutable per-sample local server per variant/cell; HTTP cache disabled. Warm phases reuse one document. All data is invented and every unlisted external request is blocked.',
    'Readiness requires all expected card IDs in exact order/count and complete current event Markdown on consecutive frames. Laid-out below-fold text counts; this is DOM readiness, not physical paint.',
    'Same-document CDP Script/Task/Layout deltas span before-arming through post-readiness asset settlement and tool probes; this differs from action-to-ready resource/long-task windows and includes browser/library/observer/automation work, not isolated React CPU. Cold deltas are null; raw post-Home cumulative counters are retained separately.',
    'Long-task and layout-shift observations are browser-supported diagnostics; warm cache/read behavior is observed with actual elapsed times, not assumed inside the 30-second freshness window.'
  ], samples: [] };
const persist = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
const applicationRows = ledger => ledger.synthetic.filter(row => typeof row.fixtureJsonBytes === 'number');
const operationCounts = rows => Object.fromEntries([...new Set(rows.map(row => row.operation))].sort().map(name => [name, rows.filter(row => row.operation === name).length]));
const performanceCounters = response => Object.fromEntries(response.metrics.filter(row => ['ScriptDuration', 'TaskDuration', 'LayoutDuration', 'RecalcStyleDuration', 'JSHeapUsedSize', 'Nodes', 'LayoutCount'].includes(row.name)).map(row => [row.name, row.value]));
let browser;
const apiPrefix = '/bundle-measurement/europe-west2/';
const bodySet = rows => JSON.stringify(rows.map(row => [row.path ?? apiPrefix + row.operation, row.jsonBytes, row.encodedBodyBytes])
  .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
async function runSample(variant, scenario, viewport, profile, repetition, position) {
  const dataset = datasets[scenario], { identity, expected } = dataset;
  const sectionPath = `/sections/${identity.sectionId}`, eventPath = `${sectionPath}/events/${identity.eventId}`;
  const sample = { variant, compression, scenario, viewport, profile, pair: repetition, repetition, position, status: 'running', startedAt: new Date().toISOString(),
    inputMode: viewport === 'mobile' ? 'trusted-touch-tap' : 'trusted-mouse-click', ledger: { synthetic: [], blocked: [] }, errors: [], consoleErrors: [], steps: {}, metrics: {} };
  const serverLedger = { calls: [], blocked: [] };
  let context, page, local, origin;
  const apiNetwork = [], apiById = new Map();
  try {
    local = await createSampleServer(dataset, variant, serverLedger); origin = local.origin;
    context = await browser.newContext({ ...viewports[viewport], locale: 'en-GB', timezoneId: 'Europe/London', colorScheme: 'light', serviceWorkers: 'block' });
    await installHomeCardTransferTransport(context, origin, sample.ledger, dataset, { variant });
    const expectedTitles = Object.fromEntries(Object.entries(dataset.eventDetailsById).map(([id, event]) => [id, event.title]));
    await context.addInitScript(({ identity, expected, sectionPath, eventPath, expectedTitles, expectedGuestOfHonour }) => {
      performance.setResourceTimingBufferSize(5000);
      const state = window.__homeHistory = { phases: {}, active: 'home', longTasks: [], shifts: [], supported: {}, dropped: { longTasks: 0, shifts: 0 }, resourceBufferFull: false };
      performance.addEventListener('resourcetimingbufferfull', () => { state.resourceBufferFull = true; });
      state.phases.home = { kind: 'home', armedAt: 0, action: { at: 0, trusted: true, type: 'document' } };
      window.__homeHistoryArm = (name, kind, path) => { state.active = name; state.phases[name] = { kind, armedAt: performance.now(), expectedPath: path, action: null }; };
      const visible = element => !!element && !element.closest('[hidden],[aria-hidden="true"]') && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
      const normalize = value => value.replaceAll('-', '').toLowerCase();
      const equal = (left, right) => left.length === right.length && left.every((id, index) => normalize(id) === normalize(right[index]));
      const normText = value => value.replace(/\s+/g, ' ').trim();
      const eventLinks = root => [...root.querySelectorAll('a[href]')].filter(link => visible(link) && /^\/sections\/[^/]+\/events\/[^/]+$/.test(new URL(link.href).pathname));
      const ids = links => links.map(link => new URL(link.href).pathname.split('/').at(-1));
      const cardsCorrect = (links, target) => equal(ids(links), target) && links.every((link, index) => link.textContent.includes(expectedTitles[target[index]]));
      const ready = (phase, field, correct, now) => {
        if (phase[field]) return;
        phase.first ??= {};
        if (!correct) delete phase.first[field];
        else if (phase.first[field] !== undefined) phase[field] = { firstCorrectAt: phase.first[field], confirmedAt: now, domNodes: document.querySelectorAll('*').length };
        else phase.first[field] = now;
      };
      document.addEventListener('click', event => {
        const phase = state.phases[state.active], control = event.target.closest?.('a[href],button');
        if (!phase || phase.action || !event.isTrusted || !control) return;
        const target = control.matches('a[href]') ? new URL(control.href) : null;
        if (phase.kind === 'home' ? control.getAttribute('aria-label') === 'Go to home'
          : target?.origin === location.origin && target.pathname === phase.expectedPath) {
          phase.action = { at: performance.now(), trusted: true, type: 'click', path: target?.pathname ?? '/' };
          schedule();
        }
      }, true);
      for (const [type, target] of [['longtask', 'longTasks'], ['layout-shift', 'shifts']]) {
        try { new PerformanceObserver(list => { for (const entry of list.getEntries()) {
          if (state[target].length >= 10000) { state.dropped[target]++; continue; }
          state[target].push({ startTime: entry.startTime, duration: entry.duration, value: entry.value ?? null, hadRecentInput: entry.hadRecentInput ?? null });
        } }).observe({ type, buffered: true }); state.supported[type] = true; }
        catch { state.supported[type] = false; }
      }
      let scheduled = false;
      const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(check); } };
      const check = () => {
        scheduled = false;
        const phase = state.phases[state.active];
        if (!phase?.action || phase.ready) return;
        const now = performance.now(), account = !!document.querySelector('#account-menu-button');
        let correct = false;
        if (phase.kind === 'home') {
          const heading = [...document.querySelectorAll('h1')].find(element => visible(element) && /^Welcome,/.test(element.textContent));
          const root = heading?.parentElement;
          if (location.pathname === '/' && root && account) {
            const links = eventLinks(root), sections = [...root.querySelectorAll('a[href]')].filter(link => visible(link) && /^\/sections\/[^/]+$/.test(new URL(link.href).pathname));
            phase.observedCards = { events: ids(links), sections: sections.map(link => new URL(link.href).pathname.split('/').at(-1)) };
            correct = cardsCorrect(links, expected.homeEventIds) && equal(phase.observedCards.sections, expected.homeSectionIds) && !root.querySelector('[role="progressbar"]');
          }
        } else if (phase.kind === 'section' || phase.kind === 'past') {
          const heading = [...document.querySelectorAll('.page-header h4')].find(element => visible(element) && element.textContent === identity.sectionName);
          const root = heading?.closest('.page-container');
          const past = new URLSearchParams(location.search).get('view') === 'past';
          if (location.pathname === sectionPath && root && account && past === (phase.kind === 'past')) {
            const links = eventLinks(root), target = past ? expected.pastEventIds : expected.upcomingEventIds;
            phase.observedCards = { events: ids(links) };
            correct = cardsCorrect(links, target) && !root.querySelector('[role="progressbar"]');
          }
        } else if (phase.kind === 'about') {
          const tab = [...document.querySelectorAll('[role="tab"]')].find(element => visible(element) && element.textContent === 'About');
          const panel = tab && document.getElementById(tab.getAttribute('aria-controls'));
          const current = location.pathname === eventPath && ['', 'about'].includes(new URLSearchParams(location.search).get('tab') ?? '') && tab?.getAttribute('aria-selected') === 'true';
          const information = panel?.querySelector('[aria-label="Event information"]');
          const hero = current && visible(panel) && account && [...panel.querySelectorAll('h2')].some(element => element.textContent === identity.eventTitle) &&
            information && (!expectedGuestOfHonour || information.textContent.includes(expectedGuestOfHonour));
          ready(phase, 'hero', hero, now);
          correct = hero && [...panel.querySelectorAll('h2')].some(element => element.textContent === 'Event details') &&
            [...panel.querySelectorAll('h3')].some(element => element.textContent === expected.description.heading) &&
            expected.description.paragraphs.every(text => [...panel.querySelectorAll('p')].some(element => visible(element) && normText(element.textContent) === normText(text))) &&
            !panel.querySelector('[role="progressbar"]');
        }
        ready(phase, 'ready', correct, now);
        if (correct && !phase.ready) schedule();
      };
      new MutationObserver(schedule).observe(document, { subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ['hidden', 'aria-hidden', 'aria-selected', 'class'] });
      // Arming is independent of later DOM mutations, including fully warm views.
      const arm = window.__homeHistoryArm;
      window.__homeHistoryArm = (...values) => { arm(...values); schedule(); };
      schedule();
    }, { identity, expected, sectionPath, eventPath, expectedTitles, expectedGuestOfHonour: dataset.eventDetailsById[identity.eventId].guestOfHonour });
    page = await context.newPage();
    page.on('pageerror', error => sample.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') sample.consoleErrors.push(message.text().slice(0, 1000)); });
    const inflight = new Set();
    page.on('request', request => { if (request.url().startsWith(origin + '/assets/')) inflight.add(request); });
    page.on('requestfinished', request => inflight.delete(request));
    page.on('requestfailed', request => { inflight.delete(request); if (request.url().startsWith(origin + '/assets/')) sample.errors.push('asset-request-failed:' + new URL(request.url()).pathname); });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: profiles[profile].latency,
      downloadThroughput: profiles[profile].downloadThroughput, uploadThroughput: profiles[profile].uploadThroughput });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profiles[profile].cpu }); await cdp.send('Performance.enable');
    cdp.on('Network.requestWillBeSent', event => {
      const url = new URL(event.request.url);
      if (url.origin !== origin || !url.pathname.startsWith(apiPrefix) || event.request.method !== 'POST') return;
      const row = { index: apiNetwork.length + 1, operation: url.pathname.slice(apiPrefix.length), path: url.pathname,
        startWallMs: event.wallTime * 1000, networkTimestamp: event.timestamp, decodedDataBytes: 0, encodedDataEventBytes: 0,
        transferBytes: null, finished: false, failed: false, fromCache: false };
      apiNetwork.push(row); apiById.set(event.requestId, row);
    });
    cdp.on('Network.responseReceived', event => {
      const row = apiById.get(event.requestId); if (!row) return;
      row.status = event.response.status; row.protocol = event.response.protocol;
      row.fromCache = Boolean(event.response.fromDiskCache || event.response.fromServiceWorker || event.response.fromPrefetchCache);
      row.remoteAddress = event.response.remoteIPAddress; row.remotePort = event.response.remotePort;
      row.responseTimestamp = event.timestamp;
    });
    cdp.on('Network.dataReceived', event => { const row = apiById.get(event.requestId); if (row) { row.decodedDataBytes += event.dataLength; row.encodedDataEventBytes += event.encodedDataLength; } });
    cdp.on('Network.loadingFinished', event => { const row = apiById.get(event.requestId); if (row) { row.transferBytes = event.encodedDataLength; row.finishTimestamp = event.timestamp; row.finished = true; } });
    cdp.on('Network.loadingFailed', event => { const row = apiById.get(event.requestId); if (row) { row.failed = true; row.cancelled = Boolean(event.canceled); } });
    cdp.on('Network.requestServedFromCache', event => { const row = apiById.get(event.requestId); if (row) row.fromCache = true; });

    const readCounters = async () => performanceCounters(await cdp.send('Performance.getMetrics'));
    const settleAssets = async () => { const deadline = Date.now() + 45000; while (inflight.size) { insist(Date.now() < deadline, 'asset-settlement-timeout'); await pause(25); } };
    const activate = locator => viewport === 'mobile' ? locator.tap() : locator.click();
    let documentOrigin;
    async function phase(name, kind, expectedPath, action) {
      const ledgerStart = sample.ledger.synthetic.length, apiStart = serverLedger.calls.length, before = name === 'home' ? null : await readCounters();
      const beforeProbeAtMs = before ? await page.evaluate(() => performance.now()) : null;
      if (name !== 'home') await page.evaluate(({ name, kind, expectedPath }) => window.__homeHistoryArm(name, kind, expectedPath), { name, kind, expectedPath });
      await action();
      const handle = await page.waitForFunction(name => window.__homeHistory?.phases[name]?.ready, name, { polling: 'raf', timeout: 45000 }); await handle.dispose();
      const observation = await page.evaluate(name => ({ timeOrigin: performance.timeOrigin, phase: window.__homeHistory.phases[name], capturedAt: performance.now() }), name);
      documentOrigin ??= observation.timeOrigin; insist(documentOrigin === observation.timeOrigin, 'journey-replaced-document');
      await settleAssets();
      const after = await readCounters(), afterProbeAtMs = await page.evaluate(() => performance.now());
      const adminLinks = await page.evaluate(() => [...document.querySelectorAll('a[href]')]
        .map(link => new URL(link.href).pathname).filter(path => /^\/admin(?:\/|$)/.test(path) || /^\/sections\/[^/]+\/manage(?:\/|$)/.test(path)));
      insist(adminLinks.length === 0, 'ordinary-member-must-not-have-administration-links');
      const rows = applicationRows({ synthetic: sample.ledger.synthetic.slice(ledgerStart) }), nativeRows = serverLedger.calls.slice(apiStart);
      if (name === 'home') {
        const homeOperation = variant === 'baseline' ? 'getSectionEventsForUser' : 'getHomeEventCardsForUser';
        insist(nativeRows.length === dataset.sections.length && nativeRows.every(row => row.operation === homeOperation) &&
          JSON.stringify(nativeRows.map(row => row.sectionId).sort()) === JSON.stringify(dataset.sections.map(section => section.id).sort()),
        'cold-home-must-use-one-native-call-per-event-section');
      }
      const state = observation.phase, start = state.action.at, end = state.ready.confirmedAt;
      insist(state.action.trusted && end >= start, 'trusted-action-and-monotonic-phase-required');
      sample.steps[name] = { ...observation, beforeCounters: before, afterCounters: after, ordinaryMemberAdminLinkCount: adminLinks.length,
        counterWindow: { beforeProbeAtMs, afterProbeAtMs, policy: 'Counters bracket arming/action, readiness, asset settlement and tool probes; probe timestamps are observations, not atomic counter timestamps.' }, applicationOperations: operationCounts(rows),
        fixtureJsonBytes: rows.reduce((sum, row) => sum + row.fixtureJsonBytes, 0), fixtureGzip9BytesEstimate: rows.reduce((sum, row) => sum + row.fixtureGzip9BytesEstimate, 0),
        nativeApiRange: [apiStart, serverLedger.calls.length], nativeApiCalls: nativeRows, applicationReadCount: rows.length + nativeRows.length, ledgerRange: [ledgerStart, sample.ledger.synthetic.length] };
      sample.metrics[name] = { actionToFirstCorrectMs: state.ready.firstCorrectAt - start, actionToConfirmedMs: end - start,
        heroToDescriptionMs: state.hero ? state.ready.firstCorrectAt - state.hero.firstCorrectAt : null, domNodes: state.ready.domNodes,
        scriptDurationMs: before ? (after.ScriptDuration - before.ScriptDuration) * 1000 : null,
        taskDurationMs: before ? (after.TaskDuration - before.TaskDuration) * 1000 : null,
        layoutDurationMs: before ? (after.LayoutDuration - before.LayoutDuration) * 1000 : null,
        heapUsedBytes: after.JSHeapUsedSize ?? null, applicationReads: rows.length + nativeRows.length,
        apiRequests: nativeRows.length, apiJsonBytes: nativeRows.reduce((sum, row) => sum + row.jsonBytes, 0),
        apiEncodedBodyBytes: nativeRows.reduce((sum, row) => sum + row.encodedBodyBytes, 0), apiTransferBytes: null,
        fixtureJsonBytes: sample.steps[name].fixtureJsonBytes, fixtureGzip9BytesEstimate: sample.steps[name].fixtureGzip9BytesEstimate };
    }
    const homeSection = () => page.getByRole('heading', { name: /^Welcome,/ }).locator('..').locator(`a[href="${sectionPath}"]`).first();
    const currentEvent = () => page.locator(`a[href="${eventPath}"]`).first();
    await phase('home', 'home', '/', () => page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 }));
    await phase('section', 'section', sectionPath, () => activate(homeSection()));
    await phase('about', 'about', eventPath, () => activate(currentEvent()));
    await phase('back', 'section', sectionPath, () => activate(page.getByRole('link', { name: 'Back to events', exact: true })));
    await phase('warmHome', 'home', '/', () => activate(page.getByRole('button', { name: 'Go to home', exact: true })));
    await phase('warmSection', 'section', sectionPath, () => activate(homeSection()));
    await phase('warmAbout', 'about', eventPath, () => activate(currentEvent()));
    // History rendering follows all primary warm measurements, so it cannot warm them.
    await activate(page.getByRole('link', { name: 'Back to events', exact: true }));
    await page.getByRole('link', { name: 'View past events', exact: true }).waitFor({ state: 'visible' });
    await phase('past', 'past', sectionPath, () => activate(page.getByRole('link', { name: 'View past events', exact: true })));
    const snapshot = await page.evaluate(() => ({ timeOrigin: performance.timeOrigin, nowMs: performance.now(),
      longTasks: window.__homeHistory.longTasks, shifts: window.__homeHistory.shifts, observerSupported: window.__homeHistory.supported, observerDropped: window.__homeHistory.dropped,
      resourceBufferFull: window.__homeHistory.resourceBufferFull,
      resources: performance.getEntriesByType('resource').map(entry => ({ origin: new URL(entry.name).origin, path: new URL(entry.name).pathname,
        startTime: entry.startTime, responseEnd: entry.responseEnd, duration: entry.duration, transferSize: entry.transferSize,
        encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize })) }));
    Object.assign(sample, snapshot);
    sample.serverLedger = serverLedger; sample.apiNetwork = apiNetwork; sample.callableCatalog = local.catalog;
    for (const [name, step] of Object.entries(sample.steps)) {
      const start = step.phase.action.at, end = step.phase.ready.confirmedAt;
      const assets = snapshot.resources.filter(resource => resource.origin === origin && resource.path.startsWith('/assets/') && resource.startTime >= start && resource.startTime <= end);
      const preActionAssets = snapshot.resources.filter(resource => resource.origin === origin && resource.path.startsWith('/assets/') && resource.startTime >= step.phase.armedAt && resource.startTime < start);
      const tasks = snapshot.longTasks.filter(task => task.startTime < end && task.startTime + task.duration > start);
      const apiResources = snapshot.resources.filter(resource => resource.origin === origin && resource.path.startsWith(apiPrefix) && resource.startTime >= start && resource.startTime <= end);
      insist(bodySet(step.nativeApiCalls) === bodySet(apiResources.map(resource => ({ path: resource.path,
        jsonBytes: resource.decodedBodySize, encodedBodyBytes: resource.encodedBodySize }))), 'phase-native-api-body-accounting-mismatch:' + name);
      sample.steps[name].apiResourceTiming = apiResources;
      sample.steps[name].nativeApiBodyMultisetsMatch = true;
      sample.metrics[name].apiTransferBytes = apiResources.reduce((sum, resource) => sum + resource.transferSize, 0);
      Object.assign(sample.metrics[name], { assetRequests: assets.length, encodedAssetBodyBytes: assets.reduce((sum, asset) => sum + asset.encodedBodySize, 0),
        preActionAssetRequests: preActionAssets.length, preActionEncodedAssetBodyBytes: preActionAssets.reduce((sum, asset) => sum + asset.encodedBodySize, 0),
        transferAssetBytes: assets.reduce((sum, asset) => sum + asset.transferSize, 0), longTaskCount: snapshot.observerSupported.longtask ? tasks.length : null,
        longTaskDurationMs: snapshot.observerSupported.longtask ? tasks.reduce((sum, task) => sum + Math.max(0, Math.min(end, task.startTime + task.duration) - Math.max(start, task.startTime)), 0) : null,
        layoutShiftScore: snapshot.observerSupported['layout-shift'] ? snapshot.shifts.filter(shift => shift.startTime >= start && shift.startTime <= end && !shift.hadRecentInput).reduce((sum, shift) => sum + shift.value, 0) : null });
    }
    const allAssets = snapshot.resources.filter(resource => resource.origin === origin && resource.path.startsWith('/assets/'));
    const outsideWindows = allAssets.filter(resource => !Object.values(sample.steps).some(step => resource.startTime >= step.phase.armedAt && resource.startTime <= step.phase.ready.confirmedAt));
    sample.assetAccounting = { allAssetRequests: allAssets.length, allEncodedAssetBodyBytes: allAssets.reduce((sum, asset) => sum + asset.encodedBodySize, 0),
      allTransferAssetBytes: allAssets.reduce((sum, asset) => sum + asset.transferSize, 0), outsidePhaseAssetRequests: outsideWindows.length,
      outsidePhaseEncodedAssetBodyBytes: outsideWindows.reduce((sum, asset) => sum + asset.encodedBodySize, 0), outsidePhaseAssets: outsideWindows,
      policy: 'Full resource list retained. Pre-action hover/intent work and resources outside action/readiness windows remain explicit rather than discarded.' };
    sample.warmElapsed = { homeSinceColdConfirmedMs: sample.steps.warmHome.phase.action.at - sample.steps.home.phase.ready.confirmedAt,
      sectionSinceFirstConfirmedMs: sample.steps.warmSection.phase.action.at - sample.steps.section.phase.ready.confirmedAt,
      aboutSinceFirstConfirmedMs: sample.steps.warmAbout.phase.action.at - sample.steps.about.phase.ready.confirmedAt,
      summaryFreshnessWindowMs: 30000, interpretation: 'Observed ages only; read counts below determine whether cache was reused or revalidated.' };
    sample.syntheticBootstrapOperationCounts = operationCounts(applicationRows(sample.ledger));
    sample.applicationOperationCounts = operationCounts([...applicationRows(sample.ledger), ...serverLedger.calls]);
    sample.serverRequests = local.requests;
    sample.apiResources = snapshot.resources.filter(resource => resource.origin === origin && resource.path.startsWith(apiPrefix));
    const timingSet = sample.apiResources.map(row => ({ path: row.path, jsonBytes: row.decodedBodySize, encodedBodyBytes: row.encodedBodySize }));
    insist(bodySet(serverLedger.calls) === bodySet(timingSet), 'native-api-server-and-resource-body-accounting-mismatch');
    insist(apiNetwork.length === serverLedger.calls.length && apiNetwork.every(row => row.finished && !row.failed && !row.fromCache && row.status === 200 && row.transferBytes > 0 &&
      ['127.0.0.1', '[::ffff:127.0.0.1]', '::ffff:127.0.0.1'].includes(row.remoteAddress) && row.remotePort === Number(new URL(origin).port)), 'native-api-network-incomplete-or-not-loopback');
    sample.apiAccounting = { requests: sample.apiResources.length,
      serverJsonBytes: serverLedger.calls.reduce((sum, row) => sum + row.jsonBytes, 0), serverEncodedBodyBytes: serverLedger.calls.reduce((sum, row) => sum + row.encodedBodyBytes, 0),
      resourceDecodedBodyBytes: sample.apiResources.reduce((sum, row) => sum + row.decodedBodySize, 0), resourceEncodedBodyBytes: sample.apiResources.reduce((sum, row) => sum + row.encodedBodySize, 0),
      resourceTransferBytes: sample.apiResources.reduce((sum, row) => sum + row.transferSize, 0), cdpLoadingFinishedEncodedBytes: apiNetwork.reduce((sum, row) => sum + row.transferBytes, 0),
      cdpDecodedDataEventBytes: apiNetwork.reduce((sum, row) => sum + row.decodedDataBytes, 0), cdpEncodedDataEventBytes: apiNetwork.reduce((sum, row) => sum + row.encodedDataEventBytes, 0),
      outsidePhaseResources: sample.apiResources.filter(resource => !Object.values(sample.steps).some(step => resource.startTime >= step.phase.action.at && resource.startTime <= step.phase.ready.confirmedAt)),
      bodyMultisetsMatch: true, nativeCdpAndServerCountsMatch: true,
      policy: 'Server exact body lengths equal ResourceTiming encoded/decoded body lengths. ResourceTiming transferSize and CDP loadingFinished encodedDataLength retain their separate browser accounting definitions; neither is a TCP/TLS packet capture.' };
    sample.apiAccounting.outsidePhaseResourceCount = sample.apiAccounting.outsidePhaseResources.length;
    sample.apiAccounting.outsidePhaseEncodedBodyBytes = sample.apiAccounting.outsidePhaseResources.reduce((sum, resource) => sum + resource.encodedBodySize, 0);
    insist(serverLedger.blocked.length === 0 && serverLedger.calls.every(row => row.finished && row.status === 200), 'native-server-refused-or-unfinished-call');
    insist(sample.ledger.blocked.length === 0 && sample.errors.length === 0 && sample.consoleErrors.length === 0, 'unexpected-traffic-or-browser-error');
    insist(sample.serverRequests.every(request => (['GET', 'HEAD'].includes(request.method) || request.method === 'POST' && request.path.startsWith(apiPrefix)) && request.status === 200), 'unexpected-loopback-request');
    insist(Object.values(snapshot.observerDropped).every(value => value === 0), 'observer-records-dropped');
    insist(!snapshot.resourceBufferFull, 'resource-timing-buffer-overflow');
    sample.status = 'passed';
  } catch (error) {
    sample.status = 'failed'; sample.failure = error.message;
    if (page) {
      sample.failurePage = await page.locator('body').innerText().catch(() => 'unavailable');
      sample.failureObservations = await page.evaluate(() => ({ path: location.pathname, search: location.search, observer: window.__homeHistory })).catch(() => null);
    }
  } finally {
    sample.finishedAt = new Date().toISOString();
    try { if (context) await context.close(); } catch (error) { sample.status = 'failed'; sample.teardownFailure = error.message; }
    finally { if (local) { local.server.closeAllConnections(); await new Promise(resolve => local.server.close(resolve)); } }
    report.samples.push(sample); await persist();
  }
  process.stdout.write(`${variant} ${scenario} ${viewport} ${profile} pair ${repetition} position ${position}: ${sample.status}${sample.failure ? ' (' + sample.failure + ')' : ''}\n`);
  return sample.status === 'passed';
}
try {
  await persist(); browser = await chromium.launch({ channel: 'chromium', headless: true }); report.browser = browser.version();
  const cells = selectedScenarios.flatMap(scenario => selectedViewports.flatMap(viewport => selectedProfiles.map(profile => ({ scenario, viewport, profile }))));
  report.executionOrder = [];
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    const offset = ((repetition - 1) * 5) % cells.length;
    const rotated = [...cells.slice(offset), ...cells.slice(0, offset)];
    if (repetition % 2 === 0) rotated.reverse();
    for (let index = 0; index < rotated.length; index++) {
      const cell = rotated[index], variants = (repetition + index) % 2 ? ['baseline','candidate'] : ['candidate','baseline'];
      for (const variant of variants) {
        report.executionOrder.push({ pair: repetition, position: index + 1, variant, ...cell });
        if (!(await runSample(variant, cell.scenario, cell.viewport, cell.profile, repetition, index + 1))) throw new Error('sample-failed-see-retained-report');
      }
    }
  }
  for (const variant of ['baseline','candidate']) {
    insist(JSON.stringify(await inventory(path.join(assetsDirectory, variant))) === JSON.stringify(binding.variants[variant].files), 'served-assets-changed');
    insist(sha256(await readFile(path.join(assetsDirectory, `${variant}-graph.json`))) === binding.variants[variant].graphSha256, 'graph-changed');
  }
  insist(sha256(await readFile(path.join(assetsDirectory, 'build-report.json'))) === binding.buildReportSha256, 'build-report-changed');
  insist(JSON.stringify(await inputBinding()) === JSON.stringify(binding.inputs) && sourceSnapshot(root).sha256 === build.source.sha256, 'source-or-harness-changed');
  report.summary = summarize(report.samples, { pairs: repetitions, compression });
  report.complete = report.samples.length === report.plannedSamples && report.samples.every(sample => sample.status === 'passed');
  insist(report.complete, 'incomplete-cohort');
  report.integrity = 'Source, build/model/browser/fixture input hashes, graph, build report and served file hashes unchanged before and after.';
  report.completedAt = new Date().toISOString(); await persist();
} catch (error) {
  report.failure = error.message; report.complete = false;
  try { report.summary = summarize(report.samples, { pairs: repetitions, compression }); }
  catch (summaryError) { report.summary = []; report.summaryFailure = summaryError.message; report.summaryStatus = 'unavailable-invalid-metrics'; }
  await persist(); process.exitCode = 1;
} finally {
  if (browser) await browser.close();
}
