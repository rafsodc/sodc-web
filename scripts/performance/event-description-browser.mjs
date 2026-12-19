#!/usr/bin/env node
/* global window, document, location, requestAnimationFrame, MutationObserver */
import process from 'node:process';
import { createServer } from 'node:http';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { fixture, event, installSyntheticTransport } from '../../e2e/performance/startup/fixture.mjs';
import { assertFreshOutput, description, graphGroups, reserveReportOutput, sha256, sourceSnapshot, summarize, validateAssetBinding } from './event-description-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const options = {}, args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 2) {
  if (!['--assets', '--output', '--pairs', '--profile'].includes(args[index]) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node scripts/performance/event-description-browser.mjs --assets <paired-assets> --output <report.json> [--pairs 10] [--profile normal|slow|both]');
  options[args[index].slice(2)] = args[index + 1];
}
if (!options.assets || !options.output) throw new Error('assets and output required');
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('node-24-required');
const assetsDirectory = path.resolve(options.assets), output = path.resolve(options.output), pairs = Number(options.pairs ?? 10);
const insist = (condition, code) => { if (!condition) throw new Error(code); };
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
assertFreshOutput(root, output);
insist(path.extname(output) === '.json' && !output.startsWith(assetsDirectory + path.sep), 'report-must-be-new-json-outside-assets');
insist(Number.isInteger(pairs) && pairs >= 1 && pairs <= 50, 'invalid-pairs');
const profiles = { normal: { latency: 0, downloadThroughput: -1, uploadThroughput: -1, cpu: 1 }, slow: { latency: 150, downloadThroughput: 200000, uploadThroughput: 93750, cpu: 4 } };
const selectedProfiles = !options.profile || options.profile === 'both' ? Object.keys(profiles) : [options.profile];
insist(selectedProfiles.every(name => Object.hasOwn(profiles, name)), 'unknown-profile');
const variants = ['baseline', 'candidate'];
await reserveReportOutput(root, output, JSON.stringify({ schema: 'sodc-event-description-browser/v1', status: 'setup', createdAt: new Date().toISOString() }) + '\n');
const inputFiles = ['scripts/performance/event-description-browser.mjs', 'scripts/performance/event-description-model.mjs', 'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs', 'e2e/performance/startup/fixture.mjs'];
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
const buildReportBytes = await readFile(path.join(assetsDirectory, 'build-report.json'));
const buildReport = JSON.parse(buildReportBytes);
if (buildReport.schema !== 'sodc-event-description-build/v1') throw new Error('unrecognized-build-report');
const binding = { inputs: await inputBinding(), buildReportSha256: sha256(buildReportBytes), variants: {} };
const cache = new Map(), graphs = {};
for (const variant of ['baseline', 'candidate']) {
  const bytes = await readFile(path.join(assetsDirectory, `${variant}-graph.json`)), graph = JSON.parse(bytes);
  if (sha256(bytes) !== buildReport.variants[variant].graphSha256 || graph.source.sha256 !== buildReport.variants[variant].sourceSha256) throw new Error('graph-build-binding-mismatch');
  const files = await inventory(path.join(assetsDirectory, variant));
  validateAssetBinding(graph, files);
  graphs[variant] = graph;
  binding.variants[variant] = { graphSha256: sha256(bytes), source: graph.source, files, groups: graphGroups(graph) };
  for (const file of Object.keys(files)) {
    const target = path.join(assetsDirectory, variant, file), bytes = await readFile(target);
    const gzip = ['.html', '.js', '.css', '.json', '.svg'].includes(path.extname(target)) ? gzipSync(bytes, { level: 9 }) : null;
    cache.set(target, { bytes, gzip });
  }
}
if (sourceSnapshot(root).sha256 !== graphs.candidate.source.sha256) throw new Error('candidate-source-does-not-match-build');
event.details = description;
event.bookingStartDateTime = '2020-01-01T00:00:00.000Z';
event.bookingEndDateTime = '2020-01-02T00:00:00.000Z';
event.maxGuestsWithoutModeratorApproval = 0;
event.ticketTypes = [];
const parts = description.split(/\n\s*\n/);
const expectedDescription = { heading: parts[0].replace(/^#\s+/, ''), paragraphs: parts.slice(1).map(text => text.replace(/\s+/g, ' ').trim()) };
insist(Buffer.byteLength(description) === 1023 && expectedDescription.paragraphs.length === 2, 'expected-synthetic-description');
let activeVariant = 'baseline';
const serverRequests = [];
const server = createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  const record = { method: request.method, path: pathname, variant: activeVariant, status: null };
  serverRequests.push(record);
  const end = (status, body = '') => { record.status = status; response.writeHead(status).end(body); };
  if (!['GET', 'HEAD'].includes(request.method)) { end(405); return; }
  let relative;
  try { relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'; } catch { end(400); return; }
  const base = path.join(assetsDirectory, activeVariant);
  let target = path.resolve(base, relative);
  if (!target.startsWith(base + path.sep)) { end(400); return; }
  if (!cache.has(target)) {
    if (pathname.startsWith('/assets/') || path.extname(pathname)) { end(404); return; }
    target = path.join(base, 'index.html');
  }
  if (!cache.has(target)) { end(404); return; }
  const { bytes, gzip } = cache.get(target);
  const compressed = gzip && /\bgzip\b/.test(request.headers['accept-encoding'] ?? '');
  const body = compressed ? gzip : bytes;
  const type = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' })[path.extname(target)] ?? 'application/octet-stream';
  record.status = 200;
  response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-length': body.length,
    ...(compressed ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}) });
  response.end(request.method === 'HEAD' ? undefined : body);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const sectionPath = `/sections/${fixture.sectionId}`;
const eventPath = `${sectionPath}/events/${fixture.eventId}`;
const operationCounts = ledger => {
  const names = ledger.synthetic.filter(entry => entry.origin === 'https://firebasedataconnect.googleapis.com' || entry.origin.endsWith('.cloudfunctions.net'))
    .map(entry => entry.operation);
  return Object.fromEntries([...new Set(names)].sort().map(name => [name, names.filter(value => value === name).length]));
};
const report = {
  schema: 'sodc-event-description-browser/v1', createdAt: new Date().toISOString(), complete: false,
  label: 'Uninstrumented optimized full App; synthetic read-only Home → section → About → Back → warm About',
  node: process.versions.node, pairs, profiles, selectedProfiles, variants,
  viewport: { width: 1280, height: 800 }, locale: 'en-GB', timezone: 'Europe/London', apiPauseMs: 250,
  binding, description: { utf8Bytes: Buffer.byteLength(description), sha256: sha256(description) },
  limitations: [
    'Loopback gzip HTTP/1.1 Chromium with synthetic Firebase Auth, App Check and allowlisted replies; no live network, database, authentication or delivery is measured.',
    'Fresh context per sample; interception and CDP disable HTTP cache. Warm About reuses evaluated modules in the same document.',
    'Profiles are installed before navigation. The two exact event-read call shapes are held 250 ms; other replies do not model server latency or UUID alias remounts.',
    'Hero and complete description must match the current About route on two consecutive frames. Laid-out text below the fold counts; DOM readiness is not physical paint.',
    'No application/vendor instrumentation or dependency changes. Resource responseEnd is network completion, not module evaluation.',
    'No form submissions, application writes or remote requests. Unexpected external traffic or unequal paired read counts fail the run.'
  ], samples: []
};
const persist = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
let browser;
const countReferences = new Map();
async function runSample(variant, profile, pair, position) {
  activeVariant = variant;
  const sample = { variant, profile, pair, position, status: 'running', startedAt: new Date().toISOString(),
    ledger: { synthetic: [], blocked: [], eventReads: [] }, errors: [], consoleErrors: [], steps: {} };
  const firstServerRequest = serverRequests.length;
  let context;
  let page;
  try {
    context = await browser.newContext({ viewport: report.viewport, locale: report.locale, timezoneId: report.timezone,
      colorScheme: 'light', serviceWorkers: 'block' });
    await installSyntheticTransport(context, origin, sample.ledger, { journey: 'member', deployment: 'measurement' });
    const callableOrigin = `https://europe-west2-${fixture.projectId}.cloudfunctions.net`;
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const operation = url.pathname.slice(1);
      if (url.origin !== callableOrigin || !['getSectionForUser', 'getEventForUser'].includes(operation)) { await route.fallback(); return; }
      if (url.username || url.password || url.port || url.search || request.method() !== 'POST') {
        sample.ledger.blocked.push({ method: request.method(), origin: url.origin, path: url.pathname, operation, reason: 'unexpected-delayed-read-transport' });
        await route.abort('blockedbyclient'); return;
      }
      const body = request.postDataJSON();
      const data = body?.data;
      if (operation === 'getSectionForUser' && data?.content !== 'EVENT') { await route.fallback(); return; }
      const correctArguments = data?.eventId === fixture.eventId && (operation === 'getEventForUser'
        ? Object.keys(data).join() === 'eventId'
        : data.sectionId === fixture.sectionId && Object.keys(data).sort().join() === ['content', 'eventId', 'sectionId'].join());
      if (Object.keys(body).length !== 1 || !correctArguments) {
        sample.ledger.blocked.push({ method: 'POST', origin: url.origin, path: url.pathname, operation, reason: 'unexpected-delayed-event-read-arguments' });
        await route.abort('blockedbyclient'); return;
      }
      const timing = request.timing();
      const marker = { operation, eventId: fixture.eventId, ...(operation === 'getSectionForUser' ? { content: 'EVENT', sectionId: fixture.sectionId } : {}), requestEpochMs: timing.startTime,
        interceptedNodeEpochMs: Date.now(), requestedPauseMs: report.apiPauseMs };
      sample.ledger.eventReads.push(marker);
      await pause(report.apiPauseMs);
      marker.releasedToBaseNodeEpochMs = Date.now();
      marker.actualHoldMs = marker.releasedToBaseNodeEpochMs - marker.interceptedNodeEpochMs;
      await route.fallback();
      marker.baseFixtureHandledNodeEpochMs = Date.now();
      // These are adapter hand-off times, not fabricated browser responseEnd.
    });
    await context.addInitScript(({ sectionPath, eventPath, fixture, description, event }) => {
      const state = window.__descriptionGap = { phases: {}, active: 'home' };
      state.phases.home = { kind: 'home', armedAt: performance.now(), action: null, fallbackIntervals: [] };
      window.__descriptionArm = (name, kind, expectedPath) => {
        state.active = name;
        state.phases[name] = { kind, expectedPath, armedAt: performance.now(), action: null, fallbackIntervals: [] };
      };
      const visible = element => element && !element.closest('[hidden]') && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
      const normalize = text => text.replace(/\s+/g, ' ').trim();
      const aboutPanel = () => {
        const tab = document.querySelector('[role="tab"][aria-selected="true"]');
        if (location.pathname !== eventPath || !['', 'about'].includes(new URLSearchParams(location.search).get('tab') ?? '') || tab?.textContent !== 'About') return null;
        const controlled = tab.getAttribute('aria-controls');
        const panel = controlled && document.getElementById(controlled);
        return panel?.getAttribute('role') === 'tabpanel' && !panel.hidden ? panel : null;
      };
      const updateFallback = () => {
        const phase = state.phases[state.active];
        if (phase?.kind !== 'about' || !phase.action) return;
        const panel = aboutPanel();
        const loading = panel?.querySelector('[role="progressbar"][aria-label="Loading event details"]');
        const active = phase.fallbackIntervals.at(-1);
        if (loading && (!active || active.removedAt !== undefined)) phase.fallbackIntervals.push({ firstSeenAt: performance.now() });
        else if (!loading && active && active.removedAt === undefined) active.removedAt = performance.now();
      };
      document.addEventListener('click', click => {
        const phase = state.phases[state.active];
        const link = click.target.closest?.('a');
        if (!phase || !link || !phase.expectedPath) return;
        const destination = new URL(link.href, location.href);
        if (destination.origin === location.origin && destination.pathname === phase.expectedPath) {
          phase.action = { at: performance.now(), trusted: click.isTrusted, path: destination.pathname, search: destination.search };
        }
      }, true);
      new MutationObserver(updateFallback).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'aria-selected'] });
      const confirm = (phase, name, correct, now) => {
        if (phase[name]) return;
        phase.first ??= {};
        if (!correct) delete phase.first[name];
        else if (phase.first[name] !== undefined) phase[name] = { firstCorrectAt: phase.first[name], confirmedAt: now };
        else phase.first[name] = now;
      };
      const observe = () => {
        const phase = state.phases[state.active];
        const now = performance.now();
        if (phase?.kind === 'home') {
          confirm(phase, 'ready', location.pathname === '/' && document.querySelector('#account-menu-button') &&
            document.querySelector('h1')?.textContent.includes('Welcome, Synthetic') &&
            [...document.querySelectorAll('h2')].some(element => element.textContent === 'Your sections') &&
            [...document.querySelectorAll(`a[href="${eventPath}"]`)].some(element => element.textContent.includes(fixture.eventTitle)) &&
            document.querySelector(`a[href="${sectionPath}"]`) && !document.querySelector('[role="progressbar"]'), now);
        } else if (phase?.action && phase.kind === 'section') {
          confirm(phase, 'ready', location.pathname === sectionPath && document.querySelector('#account-menu-button') &&
            [...document.querySelectorAll('.page-header h4')].some(element => element.textContent === fixture.sectionName) &&
            [...document.querySelectorAll(`a[href="${eventPath}"]`)].some(element => element.textContent.includes(fixture.eventTitle)) &&
            !document.querySelector('[role="progressbar"]'), now);
        } else if (phase?.action && phase.kind === 'about') {
          const panel = aboutPanel();
          const info = panel?.querySelector('[aria-label="Event information"]');
          const hero = panel && document.querySelector('#account-menu-button') &&
            [...panel.querySelectorAll('h2')].some(element => element.textContent === fixture.eventTitle && visible(element)) &&
            info && ['Date', 'Time', 'Location', 'Booking window', 'Guest bookings'].every(label =>
              [...info.querySelectorAll('div')].some(element => element.textContent === label)) && info.textContent.includes(event.location) &&
            [...info.querySelectorAll('div')].some(element => element.textContent.includes('2030'));
          confirm(phase, 'hero', hero, now);
          const complete = hero && [...panel.querySelectorAll('h2')].some(element => element.textContent === 'Event details' && visible(element)) &&
            [...panel.querySelectorAll('h3')].some(element => element.textContent === description.heading && visible(element)) &&
            description.paragraphs.every(expected => [...panel.querySelectorAll('p')].some(element => normalize(element.textContent) === expected && visible(element))) &&
            !panel.querySelector('[role="progressbar"][aria-label="Loading event details"]');
          confirm(phase, 'description', complete, now);
          updateFallback();
        }
        requestAnimationFrame(observe);
      };
      requestAnimationFrame(observe);
    }, { sectionPath, eventPath, fixture, description: expectedDescription, event: { location: event.location } });
    page = await context.newPage();
    page.on('pageerror', error => sample.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') sample.consoleErrors.push(message.text().slice(0, 1000)); });
    const inflight = new Set();
    page.on('request', request => { if (request.url().startsWith(origin + '/assets/')) inflight.add(request); });
    page.on('requestfinished', request => inflight.delete(request));
    page.on('requestfailed', request => { inflight.delete(request); if (request.url().startsWith(origin + '/assets/')) sample.errors.push('asset-request-failed:' + new URL(request.url()).pathname); });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: profiles[profile].latency,
      downloadThroughput: profiles[profile].downloadThroughput, uploadThroughput: profiles[profile].uploadThroughput });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profiles[profile].cpu });
    const ready = async (phase, field = 'ready') => {
      const handle = await page.waitForFunction(({ phase, field }) => window.__descriptionGap?.phases[phase]?.[field], { phase, field }, { polling: 'raf', timeout: 45000 });
      const value = await handle.jsonValue(); await handle.dispose(); return value;
    };
    const settle = async () => {
      const deadline = Date.now() + 45000;
      do {
        while (inflight.size) { insist(Date.now() < deadline, 'ASSET_SETTLE_TIMEOUT'); await pause(25); }
        await pause(100);
      } while (inflight.size);
    };
    const arm = (name, kind, expectedPath) => page.evaluate(({ name, kind, expectedPath }) => window.__descriptionArm(name, kind, expectedPath), { name, kind, expectedPath });
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    sample.steps.home = await ready('home');
    await settle();
    await arm('first-section', 'section', sectionPath);
    await page.locator(`a[href="${sectionPath}"]`).last().click();
    sample.steps.firstSection = await ready('first-section');
    await settle();
    await arm('first-about', 'about', eventPath);
    await page.locator(`a[href="${eventPath}"]`).first().click();
    sample.steps.firstHero = await ready('first-about', 'hero');
    sample.steps.firstDescription = await ready('first-about', 'description');
    await settle();
    await arm('return-section', 'section', sectionPath);
    await page.getByRole('link', { name: 'Back to events', exact: true }).click();
    sample.steps.returnSection = await ready('return-section');
    await settle();
    await arm('warm-about', 'about', eventPath);
    await page.locator(`a[href="${eventPath}"]`).first().click();
    sample.steps.warmHero = await ready('warm-about', 'hero');
    sample.steps.warmDescription = await ready('warm-about', 'description');
    await settle();
    const snapshot = await page.evaluate(() => ({
      timeOrigin: performance.timeOrigin, phases: window.__descriptionGap.phases,
      resources: performance.getEntriesByType('resource').map(entry => ({ origin: new URL(entry.name).origin, path: new URL(entry.name).pathname,
        startTime: entry.startTime, fetchStart: entry.fetchStart, responseStart: entry.responseStart, responseEnd: entry.responseEnd, duration: entry.duration,
        transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize })),
    }));
    Object.assign(sample, snapshot);
    const descriptionPaths = binding.variants[variant].groups.descriptionBeyondSection.map(file => '/' + file);
    sample.descriptionResources = sample.resources.filter(resource => resource.origin === origin && descriptionPaths.includes(resource.path));
    const metricFor = name => {
      const phase = sample.phases[name];
      insist(phase?.action?.trusted, 'TRUSTED_ACTION_REQUIRED:' + name);
      const end = phase.description.confirmedAt;
      const assets = sample.descriptionResources.filter(resource => resource.startTime >= phase.action.at && resource.startTime < end);
      const lastAsset = assets.length ? Math.max(...assets.map(resource => resource.responseEnd)) : null;
      return { clickAt: phase.action.at, clickToHeroFirstCorrectMs: phase.hero.firstCorrectAt - phase.action.at,
        clickToHeroConfirmedMs: phase.hero.confirmedAt - phase.action.at,
        clickToDescriptionFirstCorrectMs: phase.description.firstCorrectAt - phase.action.at,
        clickToDescriptionConfirmedMs: end - phase.action.at, heroToDescriptionFirstCorrectMs: phase.description.firstCorrectAt - phase.hero.firstCorrectAt,
        lastDescriptionAssetResponseEndAt: lastAsset,
        lastAssetToDescriptionFirstCorrectMs: lastAsset === null ? null : phase.description.firstCorrectAt - lastAsset,
        fallbackIntervals: phase.fallbackIntervals, fallbackVisibleMs: phase.fallbackIntervals.length
          ? phase.fallbackIntervals.reduce((total, interval) => total + (interval.removedAt ?? end) - interval.firstSeenAt, 0) : null,
        descriptionAssetRequests: assets.length, descriptionEncodedBodyBytes: assets.reduce((total, resource) => total + resource.encodedBodySize, 0) };
    };
    sample.metrics = { coldHomeConfirmedMs: sample.steps.home.confirmedAt,
      firstSectionClickToConfirmedMs: sample.phases['first-section'].ready.confirmedAt - sample.phases['first-section'].action.at,
      first: metricFor('first-about'), warm: metricFor('warm-about') };
    sample.applicationOperationCounts = operationCounts(sample.ledger);
    sample.serverRequests = serverRequests.slice(firstServerRequest);
    insist(sample.ledger.eventReads.length > 0, 'EXACT_DELAYED_EVENT_READ_NOT_OBSERVED');
    insist(sample.descriptionResources.length > 0 && sample.descriptionResources.every(resource => resource.startTime >= sample.phases['first-about'].action.at), 'DESCRIPTION_CODE_BEFORE_ABOUT_OR_NOT_OBSERVED');
    insist(sample.metrics.warm.descriptionAssetRequests === 0, 'WARM_DESCRIPTION_CODE_REQUESTED');
    insist(sample.ledger.blocked.length === 0 && sample.errors.length === 0 && sample.consoleErrors.length === 0, 'UNEXPECTED_TRAFFIC_OR_BROWSER_ERROR');
    insist(sample.serverRequests.every(request => ['GET', 'HEAD'].includes(request.method) && request.status === 200), 'UNEXPECTED_LOCAL_REQUEST');
    const referenceKey = `${profile}:${pair}`;
    const counts = JSON.stringify(sample.applicationOperationCounts);
    if (countReferences.has(referenceKey)) insist(countReferences.get(referenceKey).counts === counts, 'APPLICATION_OPERATION_COUNTS_DIFFER_BETWEEN_VARIANTS');
    else countReferences.set(referenceKey, { variant, counts });
    sample.status = 'passed';
  } catch (error) {
    sample.status = 'failed'; sample.failure = error.message;
    if (page) {
      sample.failureUrl = page.url().replace(origin, '<loopback>');
      sample.failurePage = await page.locator('body').innerText().catch(() => 'unavailable');
      sample.failureObservations = await page.evaluate(() => ({ timeOrigin: performance.timeOrigin, phases: window.__descriptionGap?.phases })).catch(() => null);
    }
  } finally {
    sample.finishedAt = new Date().toISOString();
    try { if (context) await context.close(); }
    catch (error) { sample.status = 'failed'; sample.teardownFailure = error.message; }
    report.samples.push(sample); await persist();
  }
  process.stdout.write(`${profile} pair ${pair} position ${position} ${variant}: ${sample.status}${sample.failure ? ' (' + sample.failure + ')' : ''}\n`);
  return sample.status === 'passed';
}
try {
  await persist();
  browser = await chromium.launch({ channel: 'chromium', headless: true });
  report.browser = browser.version();
  for (const profile of selectedProfiles) for (let pair = 1; pair <= pairs; pair++) {
    const order = pair % 2 ? variants : [...variants].reverse();
    for (let position = 0; position < order.length; position++) if (!(await runSample(order[position], profile, pair, position + 1))) throw new Error('sample-failed-see-retained-report');
  }
  for (const variant of variants) {
    insist(JSON.stringify(await inventory(path.join(assetsDirectory, variant))) === JSON.stringify(binding.variants[variant].files), 'assets-changed-during-measurement');
    insist(sha256(await readFile(path.join(assetsDirectory, `${variant}-graph.json`))) === binding.variants[variant].graphSha256, 'graph-changed-during-measurement');
  }
  insist(sha256(await readFile(path.join(assetsDirectory, 'build-report.json'))) === binding.buildReportSha256 && JSON.stringify(await inputBinding()) === JSON.stringify(binding.inputs), 'measurement-input-changed');
  insist(sourceSnapshot(root).sha256 === graphs.candidate.source.sha256, 'candidate-source-changed-during-measurement');
  report.complete = report.samples.length === pairs * selectedProfiles.length * variants.length && report.samples.every(sample => sample.status === 'passed');
  insist(report.complete, 'incomplete-cohort');
  report.summary = summarize(report.samples, selectedProfiles);
  report.operationCountReferences = Object.fromEntries([...countReferences].map(([key, value]) => [key, { variant: value.variant, counts: JSON.parse(value.counts) }]));
  report.integrity = 'Asset, graph, build-report, candidate source, fixture/model/browser input hashes unchanged; identical application read counts within every profile/pair';
  report.completedAt = new Date().toISOString(); await persist();
} catch (error) { report.failure = error.message; report.complete = false; report.summary = summarize(report.samples, selectedProfiles); await persist(); process.exitCode = 1; }
finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
