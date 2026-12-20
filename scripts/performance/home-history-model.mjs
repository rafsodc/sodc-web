import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sourceSnapshot as appSnapshot, sha256 } from './event-communications-model.mjs';
import { median } from './section-intent-model.mjs';
export { assertFreshOutput, reserveReportOutput, resourceTotals, sha256, validateAssetBinding } from './event-communications-model.mjs';

export const scenarios = Object.freeze(['small', 'history', 'fanout', 'rich-history']);
export const scenarioDefinitions = Object.freeze({
  small: Object.freeze({ sections: 3, upcoming: 2, past: 8, descriptionBytes: 1024 }),
  history: Object.freeze({ sections: 3, upcoming: 2, past: 98, descriptionBytes: 1024 }),
  fanout: Object.freeze({ sections: 10, upcoming: 10, past: 90, descriptionBytes: 1024 }),
  'rich-history': Object.freeze({ sections: 3, upcoming: 2, past: 98, descriptionBytes: 8192 }),
});
export const phases = Object.freeze(['home', 'section', 'about', 'back', 'warmHome', 'warmSection', 'warmAbout', 'past']);
export const metrics = Object.freeze(['actionToFirstCorrectMs', 'actionToConfirmedMs', 'domNodes', 'longTaskDurationMs',
  'longTaskCount', 'layoutShiftScore', 'scriptDurationMs', 'taskDurationMs', 'layoutDurationMs', 'assetRequests',
  'encodedAssetBodyBytes', 'transferAssetBytes', 'applicationReads', 'fixtureJsonBytes', 'fixtureGzip9BytesEstimate',
  'heroToDescriptionMs', 'heapUsedBytes']);

// Bind both the executed app and the source contracts modelled by the transport.
// Browser/build/fixture code is part of this snapshot even though it is not app output.
export function sourceSnapshot(directory) {
  const files = { ...appSnapshot(directory).files };
  for (const file of ['functions/src/sections.ts', 'dataconnect/api/service-queries.gql', 'dataconnect/api/queries.gql',
    'scripts/performance/home-history-model.mjs', 'scripts/performance/home-history-build.mjs',
    'scripts/performance/home-history-browser.mjs', 'e2e/performance/home-history/fixture.mjs',
    'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
    'e2e/performance/startup/fixture.mjs', 'e2e/performance/startup/fixture.d.mts']) {
    files[file] = sha256(readFileSync(path.join(directory, file)));
  }
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  return { sha256: sha256(JSON.stringify(sorted)), files: sorted };
}

const distribution = values => {
  const sorted = values.filter(value => value !== null).sort((a, b) => a - b);
  return { samples: sorted.length, availableSamples: sorted.length, unknownSamples: values.length - sorted.length,
    median: median(sorted), p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    min: sorted[0] ?? null, max: sorted.at(-1) ?? null };
};
function allowedUnknown(sample, phase, metric) {
  if (['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs'].includes(metric)) return phase === 'home';
  if (['longTaskDurationMs', 'longTaskCount'].includes(metric)) return sample.observerSupported?.longtask === false;
  if (metric === 'layoutShiftScore') return sample.observerSupported?.['layout-shift'] === false;
  if (metric === 'heroToDescriptionMs') return !['about', 'warmAbout'].includes(phase);
  if (metric === 'heapUsedBytes') return sample.steps?.[phase]?.afterCounters?.JSHeapUsedSize == null;
  return false;
}
export function summarize(samples, { repetitions = 10 } = {}) {
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 50) throw new Error('invalid-repetitions');
  const seen = new Set();
  for (const sample of samples) {
    if (!scenarios.includes(sample.scenario) || !['desktop', 'mobile'].includes(sample.viewport) ||
        !['normal', 'slow'].includes(sample.profile) || !Number.isInteger(sample.repetition) || sample.repetition < 1 || sample.repetition > repetitions ||
        !['running', 'passed', 'failed'].includes(sample.status)) throw new Error('invalid-sample');
    const key = [sample.scenario, sample.viewport, sample.profile, sample.repetition].join(':');
    if (seen.has(key)) throw new Error('duplicate-sample');
    seen.add(key);
    if (sample.status === 'passed') for (const phase of phases) for (const metric of metrics) {
      const value = sample.metrics?.[phase]?.[metric];
      if (value === null && allowedUnknown(sample, phase, metric)) continue;
      if (!Number.isFinite(value) || value < 0) throw new Error('incomplete-or-invalid-passed-metrics');
    }
  }
  return scenarios.flatMap(scenario => ['desktop', 'mobile'].flatMap(viewport => ['normal', 'slow'].map(profile => {
    const cell = samples.filter(sample => sample.scenario === scenario && sample.viewport === viewport && sample.profile === profile);
    const passed = cell.filter(sample => sample.status === 'passed');
    return { scenario, viewport, profile, expectedSamples: repetitions, passedSamples: passed.length,
      failedSamples: cell.filter(sample => sample.status === 'failed').length, runningSamples: cell.filter(sample => sample.status === 'running').length,
      missingRepetitions: Array.from({ length: repetitions }, (_, index) => index + 1).filter(index => !cell.some(sample => sample.repetition === index)),
      complete: passed.length === repetitions, percentileMethod: 'nearest-rank; ten samples make p95 the maximum',
      metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric =>
        [metric, distribution(passed.map(sample => sample.metrics[phase][metric]))]))])) };
  })));
}
