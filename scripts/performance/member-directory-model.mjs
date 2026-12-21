import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sourceSnapshot as appSnapshot, sha256 } from './event-communications-model.mjs';
import { metrics as historyMetrics } from './home-history-model.mjs';
export { assertFreshOutput, reserveReportOutput, resourceTotals, sha256, validateAssetBinding } from './event-communications-model.mjs';

export const scenarios = Object.freeze(['small', 'medium', 'large']);
export const scenarioDefinitions = Object.freeze({ small: Object.freeze({ members: 50 }), medium: Object.freeze({ members: 250 }), large: Object.freeze({ members: 1000 }) });
export const phases = Object.freeze(['home', 'directory', 'page2', 'nameSearch', 'emailSearch', 'noMatch', 'restoreSearch', 'list', 'card', 'warmHome', 'warmDirectory', 'refresh']);
const timingMetrics = ['apiWaitMs', 'apiBodyTransferMs', 'dataBodyEndToFirstCorrectMs', 'dataBodyEndToConfirmedMs'];
export const metrics = Object.freeze([...historyMetrics.filter(metric => metric !== 'heroToDescriptionMs'),
  'apiRequests', 'apiJsonBytes', 'apiEncodedBodyBytes', 'apiTransferBytes', ...timingMetrics]);

export function sourceSnapshot(directory) {
  const files = { ...appSnapshot(directory).files };
  for (const file of ['functions/src/sections.ts', 'functions/src/memberReviewRules.ts', 'dataconnect/api/service-queries.gql', 'dataconnect/api/queries.gql',
    'scripts/performance/member-directory-model.mjs', 'scripts/performance/member-directory-build.mjs', 'scripts/performance/member-directory-browser.mjs',
    'scripts/performance/home-history-model.mjs', 'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
    'e2e/performance/member-directory/fixture.mjs', 'e2e/performance/startup/fixture.mjs', 'e2e/performance/startup/fixture.d.mts']) files[file] = sha256(readFileSync(path.join(directory, file)));
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  return { sha256: sha256(JSON.stringify(sorted)), files: sorted };
}
function stats(values) {
  const sorted = values.filter(value => value !== null).sort((a, b) => a - b), size = sorted.length;
  return { samples: size, availableSamples: size, unknownSamples: values.length - size,
    median: size ? size % 2 ? sorted[(size - 1) / 2] : (sorted[size / 2 - 1] + sorted[size / 2]) / 2 : null,
    p95: size ? sorted[Math.ceil(size * 0.95) - 1] : null, min: sorted[0] ?? null, max: sorted.at(-1) ?? null };
}
function unknownAllowed(sample, phase, metric) {
  if (['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs'].includes(metric)) return phase === 'home';
  if (['longTaskDurationMs', 'longTaskCount'].includes(metric)) return sample.observerSupported?.longtask === false;
  if (metric === 'layoutShiftScore') return sample.observerSupported?.['layout-shift'] === false;
  if (metric === 'heapUsedBytes') return sample.steps?.[phase]?.afterCounters?.JSHeapUsedSize == null;
  if (timingMetrics.includes(metric)) return sample.metrics?.[phase]?.apiRequests === 0;
  return false;
}
export function summarize(samples, { repetitions = 10, compression = 'identity' } = {}) {
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 50 || !['gzip', 'identity'].includes(compression)) throw new Error('invalid-directory-summary-options');
  const seen = new Set();
  for (const sample of samples) {
    if (!scenarios.includes(sample.scenario) || !['desktop', 'mobile'].includes(sample.viewport) || !['normal', 'slow'].includes(sample.profile) ||
      sample.compression !== compression || !Number.isInteger(sample.repetition) || sample.repetition < 1 || sample.repetition > repetitions ||
      !['running', 'passed', 'failed'].includes(sample.status)) throw new Error('invalid-directory-sample');
    const key = [sample.scenario, sample.viewport, sample.profile, sample.repetition].join(':');
    if (seen.has(key)) throw new Error('duplicate-directory-sample');
    seen.add(key);
    if (sample.status === 'passed') for (const phase of phases) for (const metric of metrics) {
      const value = sample.metrics?.[phase]?.[metric];
      if (value === null && unknownAllowed(sample, phase, metric)) continue;
      if (!Number.isFinite(value) || value < 0) throw new Error('incomplete-or-invalid-directory-metric');
    }
  }
  return scenarios.flatMap(scenario => ['desktop', 'mobile'].flatMap(viewport => ['normal', 'slow'].map(profile => {
    const cell = samples.filter(sample => sample.scenario === scenario && sample.viewport === viewport && sample.profile === profile);
    const passed = cell.filter(sample => sample.status === 'passed');
    return { scenario, viewport, profile, compression, expectedSamples: repetitions, passedSamples: passed.length,
      failedSamples: cell.filter(sample => sample.status === 'failed').length, runningSamples: cell.filter(sample => sample.status === 'running').length,
      missingRepetitions: Array.from({ length: repetitions }, (_, index) => index + 1).filter(repetition => !cell.some(sample => sample.repetition === repetition)),
      complete: passed.length === repetitions, percentileMethod: 'nearest-rank; p95 equals maximum for n<=10',
      metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric => [metric, stats(passed.map(sample => sample.metrics[phase][metric]))]))])) };
  })));
}
