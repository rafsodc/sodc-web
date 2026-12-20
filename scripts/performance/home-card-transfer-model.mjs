import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { sourceSnapshot as appSnapshot, sha256 } from './event-communications-model.mjs';
import { phases, metrics as historyMetrics, scenarios } from './home-history-model.mjs';
export { phases, scenarios, scenarioDefinitions } from './home-history-model.mjs';
export { assertFreshOutput, reserveReportOutput, resourceTotals, sha256, validateAssetBinding } from './event-communications-model.mjs';

export const variants = Object.freeze(['baseline', 'candidate']);
export const compressions = Object.freeze(['gzip', 'identity']);
export const metrics = Object.freeze([...historyMetrics, 'apiRequests', 'apiJsonBytes', 'apiEncodedBodyBytes', 'apiTransferBytes']);
const apiMetrics = ['apiRequests', 'apiJsonBytes', 'apiEncodedBodyBytes', 'apiTransferBytes'];
const capitalized = name => name[0].toUpperCase() + name.slice(1);
const totalMetrics = ['homeSectionAboutReadyMs', 'allActionsReadyMs',
  ...apiMetrics.map(metric => `phaseAllocated${capitalized(metric)}`), ...apiMetrics.map(metric => `homeSectionAbout${capitalized(metric)}`)];

export function sourceSnapshot(directory) {
  const files = { ...appSnapshot(directory).files };
  const paths = ['functions/src/sections.ts', 'dataconnect/api/service-queries.gql', 'dataconnect/api/queries.gql',
    'scripts/performance/home-card-transfer-model.mjs', 'scripts/performance/home-card-transfer-build.mjs',
    'scripts/performance/home-card-transfer-browser.mjs', 'scripts/performance/home-history-model.mjs',
    'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
    'e2e/performance/home-history/fixture.mjs', 'e2e/performance/startup/fixture.mjs', 'e2e/performance/startup/fixture.d.mts'];
  for (const entry of readdirSync(path.join(directory, 'e2e/performance/home-card-transfer'), { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('nonregular-transfer-fixture-input');
    if (entry.isFile() && !/\.(test|spec)\./.test(entry.name)) paths.push(`e2e/performance/home-card-transfer/${entry.name}`);
  }
  for (const file of paths) files[file] = sha256(readFileSync(path.join(directory, file)));
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  return { sha256: sha256(JSON.stringify(sorted)), files: sorted };
}

function stats(values) {
  const observed = values.filter(value => value !== null).sort((a, b) => a - b), size = observed.length;
  return { samples: size, availableSamples: size, unknownSamples: values.length - size,
    median: size ? size % 2 ? observed[(size - 1) / 2] : (observed[size / 2 - 1] + observed[size / 2]) / 2 : null,
    p95: size ? observed[Math.ceil(size * 0.95) - 1] : null, min: observed[0] ?? null, max: observed.at(-1) ?? null };
}
function nullable(sample, phase, metric) {
  if (['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs'].includes(metric)) return phase === 'home';
  if (['longTaskDurationMs', 'longTaskCount'].includes(metric)) return sample.observerSupported?.longtask === false;
  if (metric === 'layoutShiftScore') return sample.observerSupported?.['layout-shift'] === false;
  if (metric === 'heroToDescriptionMs') return !['about', 'warmAbout'].includes(phase);
  if (metric === 'heapUsedBytes') return sample.steps?.[phase]?.afterCounters?.JSHeapUsedSize == null;
  return false;
}
function totals(sample) {
  const add = (names, metric) => names.reduce((sum, phase) => sum + sample.metrics[phase][metric], 0);
  return { homeSectionAboutReadyMs: add(['home', 'section', 'about'], 'actionToConfirmedMs'),
    allActionsReadyMs: add(phases, 'actionToConfirmedMs'),
    ...Object.fromEntries(apiMetrics.map(metric => [`phaseAllocated${capitalized(metric)}`, add(phases, metric)])),
    ...Object.fromEntries(apiMetrics.map(metric => [`homeSectionAbout${capitalized(metric)}`, add(['home', 'section', 'about'], metric)])) };
}

/** Match by pair identity; never shift a surviving sample into another pair. */
export function summarize(samples, { pairs = 5, compression = 'gzip' } = {}) {
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > 50 || !compressions.includes(compression)) throw new Error('invalid-summary-options');
  const seen = new Set();
  const pairFor = sample => sample.pair ?? sample.repetition;
  for (const sample of samples) {
    const pair = pairFor(sample);
    if (!scenarios.includes(sample.scenario) || !['desktop', 'mobile'].includes(sample.viewport) || !['normal', 'slow'].includes(sample.profile) ||
        !variants.includes(sample.variant) || sample.compression !== compression || !Number.isInteger(pair) || pair < 1 || pair > pairs ||
        sample.repetition !== undefined && sample.repetition !== pair || !['running', 'passed', 'failed'].includes(sample.status)) throw new Error('invalid-transfer-sample');
    const key = [sample.scenario, sample.viewport, sample.profile, sample.variant, pair].join(':');
    if (seen.has(key)) throw new Error('duplicate-transfer-sample');
    seen.add(key);
    if (sample.status === 'passed') for (const phase of phases) for (const metric of metrics) {
      const value = sample.metrics?.[phase]?.[metric];
      if (value === null && nullable(sample, phase, metric)) continue;
      if (!Number.isFinite(value) || value < 0) throw new Error('incomplete-or-invalid-transfer-metric');
    }
  }
  const cells = [], paired = [];
  for (const scenario of scenarios) for (const viewport of ['desktop', 'mobile']) for (const profile of ['normal', 'slow']) {
    const cell = samples.filter(sample => sample.scenario === scenario && sample.viewport === viewport && sample.profile === profile);
    const maps = {};
    for (const variant of variants) {
      const attempted = cell.filter(sample => sample.variant === variant), passed = attempted.filter(sample => sample.status === 'passed');
      maps[variant] = new Map(passed.map(sample => [pairFor(sample), sample]));
      cells.push({ scenario, viewport, profile, variant, compression, expectedSamples: pairs, passedSamples: passed.length,
        failedSamples: attempted.filter(sample => sample.status === 'failed').length,
        runningSamples: attempted.filter(sample => sample.status === 'running').length,
        missingPairs: Array.from({ length: pairs }, (_, index) => index + 1).filter(pair => !attempted.some(sample => pairFor(sample) === pair)),
        complete: passed.length === pairs, percentileMethod: 'nearest-rank; p95 equals maximum for n<=10',
        metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric => [metric, stats(passed.map(sample => sample.metrics[phase][metric]))]))])),
        totals: Object.fromEntries(totalMetrics.map(metric => [metric, stats(passed.map(sample => totals(sample)[metric]))])) });
    }
    const ids = [...maps.baseline.keys()].filter(pair => maps.candidate.has(pair)).sort((a, b) => a - b);
    const difference = (pair, phase, metric) => {
      const before = maps.baseline.get(pair).metrics[phase][metric], after = maps.candidate.get(pair).metrics[phase][metric];
      return before === null || after === null ? null : after - before;
    };
    paired.push({ scenario, viewport, profile, compression, pairIds: ids, matchedPairs: ids.length, complete: ids.length === pairs,
      unmatchedPairs: Object.fromEntries(variants.map(variant => [variant, [...maps[variant].keys()].filter(pair => !ids.includes(pair))])),
      meaning: 'candidate minus baseline, matched by pair; readiness totals sum action intervals, phaseAllocated API totals cover only measured phase windows, and neither represents whole journey accounting',
      metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric => [metric, stats(ids.map(pair => difference(pair, phase, metric)))]))])),
      totals: Object.fromEntries(totalMetrics.map(metric => [metric,
        stats(ids.map(pair => totals(maps.candidate.get(pair))[metric] - totals(maps.baseline.get(pair))[metric]))])) });
  }
  return { cells, paired };
}
