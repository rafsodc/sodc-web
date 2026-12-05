#!/usr/bin/env node
/* global window, document, location, requestAnimationFrame, getComputedStyle */
import process from 'node:process';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { fixture } from '../../e2e/performance/startup/fixture.mjs';
import { communicationsReads, installCommunicationsTransport } from './event-communications-fixture.mjs';
import { assertFreshOutput, graphGroups, journeys, reserveReportOutput, resourceTotals, sha256, sourceSnapshot, summarize, validateAssetBinding } from './event-communications-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const options = {}, args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 2) {
  if (!['--assets', '--output', '--pairs', '--profile', '--journey'].includes(args[index]) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node scripts/performance/event-communications-browser.mjs --assets <paired-assets> --output <report.json> [--pairs 10] [--profile normal|slow|both] [--journey all|name]');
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
await reserveReportOutput(root, output, JSON.stringify({ schema: 'sodc-event-communications-browser/v1', status: 'setup', createdAt: new Date().toISOString() }) + '\n');
const inputFiles = ['scripts/performance/event-communications-browser.mjs', 'scripts/performance/event-communications-model.mjs', 'scripts/performance/event-communications-fixture.mjs', 'scripts/performance/section-intent-model.mjs', 'e2e/performance/startup/fixture.mjs'];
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
if (buildReport.schema !== 'sodc-event-communications-build/v1') throw new Error('unrecognized-build-report');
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
const listPath = `/sections/${fixture.sectionId}/manage/events`;
const workspacePath = `${listPath}/${fixture.eventId}`;
const report = { schema: 'sodc-event-communications-browser/v1', label: 'Full production app; invented signed-in administrator and local read transport',
  createdAt: new Date().toISOString(), node: process.versions.node, profiles, selectedProfiles, journeys: selectedJourneys, pairs,
  viewport: { width: 1280, height: 800 }, coldIdleMs: 400,
  limitations: ['Loopback HTTP/1.1 Chromium, gzip level 9 and invented read replies; no live authentication, App Check, Firebase, Notify or database latency.',
    'Fresh browser context per sample; request interception disables the HTTP cache. Evaluated modules are reused after the first navigation within a sample.',
    'Network and CPU throttles are applied before navigation. Intercepted backend reads do not model remote service latency.',
    'Readiness requires the correct route, populated UI and two consecutive animation frames. First Communications is a real trusted click, measured at capture phase with no deliberate preload lead.',
    'Asset bytes are completed resource encodedBodySize, grouped by request start before/after the click. They exclude HTML, HTTP headers and synthetic API replies.',
    'No form is submitted, template selected, recipient preview requested, or send invoked. Unexpected external traffic is blocked and fails the sample.'],
  binding, samples: [] };
let browser;
const persist = async () => { await mkdir(path.dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n'); };
async function run(variant, profile, journey, pair, position) {
  active = variant;
  const context = await browser.newContext({ viewport: report.viewport, serviceWorkers: 'block' });
  const ledger = { synthetic: [], blocked: [] }, errors = [], inflight = new Set();
  const sample = { variant, profile, journey, pair, position, status: 'running', ledger, errors, metrics: {} };
  await installCommunicationsTransport(context, origin, ledger);
  await context.addInitScript(({ listPath, workspacePath, fixture, journey }) => {
    window.__communicationsReadiness = {};
    document.addEventListener('click', event => {
      if (event.target.closest?.('[role="tab"]')?.textContent === 'Communications') {
        window.__communicationsClick = { at: performance.now(), trusted: event.isTrusted };
      }
    }, true);
    const first = {};
    const observe = () => {
      const hasHeading = (tag, text) => [...document.querySelectorAll(tag)].some(el => el.textContent === text);
      const workspace = location.pathname === workspacePath && hasHeading('h1', fixture.eventTitle) && document.querySelector('#account-menu-button');
      const selected = document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
      const noBusy = !document.querySelector('[role="progressbar"]');
      const styled = element => element && element.getBoundingClientRect().height > 10 && getComputedStyle(element).fontFamily.includes('Roboto');
      const predicates = {
        list: location.pathname === listPath && hasHeading('.page-header h4', `Events: ${fixture.sectionName}`) &&
          document.querySelector('#account-menu-button') && document.body.innerText.includes(fixture.eventTitle) &&
          [...document.querySelectorAll('button,a')].some(el => el.textContent === 'Add event') && noBusy,
        overview: workspace && selected === 'Overview' && hasHeading('h2', 'Overview') &&
          document.body.innerText.includes('No pending revisions or outstanding payments in the current summaries.') && noBusy,
        communications: workspace && selected === 'Communications' && hasHeading('h2', 'Communications') &&
          hasHeading('h3', 'New announcement') && hasHeading('h3', 'Section send history') &&
          styled(document.querySelector('[role="combobox"][aria-labelledby*="template-select-label"]')) &&
          document.body.innerText.includes('SIMULATION') && document.body.innerText.includes('No announcements have been sent yet.') && noBusy,
      };
      for (const [name, correct] of Object.entries(predicates)) {
        if (window.__communicationsReadiness[name]) continue;
        if (!correct) delete first[name];
        else if (first[name] !== undefined) window.__communicationsReadiness[name] = { firstCorrectAt: first[name], confirmedAt: performance.now() };
        else first[name] = performance.now();
      }
      if (!(journey === 'cold-list' ? window.__communicationsReadiness.list : window.__communicationsReadiness.communications)) requestAnimationFrame(observe);
    };
    requestAnimationFrame(observe);
  }, { listPath, workspacePath, fixture, journey });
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
    do {
      while (inflight.size) { if (Date.now() > deadline) throw new Error('asset-settle-timeout'); await page.waitForTimeout(50); }
      await page.waitForTimeout(100);
    } while (inflight.size);
  };
  const ready = async name => {
    const handle = await page.waitForFunction(name => window.__communicationsReadiness[name], name, { polling: 'raf', timeout: 45000 });
    const result = await handle.jsonValue(); await handle.dispose(); return result;
  };
  try {
    const direct = journey === 'direct-communications';
    await page.goto(origin + (journey === 'cold-list' ? listPath : workspacePath + (direct ? '?task=communications' : '')), { waitUntil: 'domcontentloaded' });
    sample.coldReady = await ready(journey === 'cold-list' ? 'list' : direct ? 'communications' : 'overview');
    await page.waitForTimeout(report.coldIdleMs); await settle();
    sample.coldCheckpointAt = await page.evaluate(() => performance.now());
    sample.beforeActivationOperations = [...ledger.synthetic];
    if (!direct && ledger.synthetic.some(item => communicationsReads.includes(item.operation))) throw new Error('communications-data-read-before-activation');
    const coldPaths = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname));
    if (!direct && variant === 'candidate' && coldPaths.includes('/' + graphs[variant].groups.communicationsOwner)) throw new Error('communications-code-fetched-before-activation');
    if (journey === 'overview-to-communications') {
      await page.getByRole('tab', { name: 'Communications', exact: true }).click();
      sample.communicationsReady = await ready('communications');
      sample.activation = await page.evaluate(() => window.__communicationsClick);
      if (!sample.activation?.trusted) throw new Error('missing-trusted-communications-click');
      await settle();
    }
    sample.resources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => ({ path: new URL(entry.name).pathname,
      startTime: entry.startTime, responseEnd: entry.responseEnd, duration: entry.duration, transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize })));
    const boundary = sample.activation?.at ?? sample.coldCheckpointAt;
    sample.totals = { cold: resourceTotals(sample.resources.filter(item => item.startTime < boundary)), activation: resourceTotals(sample.resources.filter(item => item.startTime >= boundary)), total: resourceTotals(sample.resources) };
    sample.metrics = { coldReadyMs: sample.coldReady.confirmedAt, clickToReadyMs: sample.activation ? sample.communicationsReady.confirmedAt - sample.activation.at : null,
      totalJourneyReadyMs: (sample.communicationsReady ?? sample.coldReady).confirmedAt,
      coldAssetBytes: sample.totals.cold.encodedBodyBytes, activationAssetBytes: sample.totals.activation.encodedBodyBytes, totalAssetBytes: sample.totals.total.encodedBodyBytes,
      coldAssetRequests: sample.totals.cold.requests, activationAssetRequests: sample.totals.activation.requests };
    if (journey !== 'cold-list') {
      for (const name of communicationsReads) if (!ledger.synthetic.some(item => item.operation === name)) throw new Error('missing-communications-read:' + name);
      if (!sample.totals.total.uniquePaths.includes('/' + graphs[variant].groups.communicationsOwner)) throw new Error('composer-code-not-observed');
    }
    if (ledger.blocked.length || errors.length) throw new Error('unexpected-traffic-or-browser-error');
    sample.status = 'passed';
  } catch (error) {
    sample.status = 'failed'; sample.failure = error.message;
    sample.finalView = await page.locator('body').innerText().catch(() => 'unavailable');
  } finally { await context.close(); }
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
