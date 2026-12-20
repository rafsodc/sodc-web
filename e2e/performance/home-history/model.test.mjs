import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { metrics, phases, summarize, sourceSnapshot } from '../../../scripts/performance/home-history-model.mjs';

const sample = (repetition = 1, value = 1) => ({ scenario: 'small', viewport: 'desktop', profile: 'normal', repetition, status: 'passed',
  observerSupported: { longtask: true, 'layout-shift': true },
  metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric => [metric, value]))])) });

test('every matrix cell is present and incomplete/missing or failed samples never become complete', () => {
  const failed = { ...sample(2), status: 'failed', metrics: {} };
  const summary = summarize([sample(), failed], { repetitions: 3 });
  assert.equal(summary.length, 16);
  assert.deepEqual(summary[0].missingRepetitions, [3]);
  assert.equal(summary[0].passedSamples, 1); assert.equal(summary[0].failedSamples, 1); assert.equal(summary[0].complete, false);
  assert.equal(summary[0].metrics.home.actionToConfirmedMs.samples, 1);
  assert.equal(summary[1].metrics.home.actionToConfirmedMs.median, null);
});
test('median/p95/min/max use complete successful observations and explicitly labelled nearest-rank', () => {
  const summary = summarize(Array.from({ length: 10 }, (_, index) => sample(index + 1, index + 1)))[0];
  assert.equal(summary.complete, true);
  assert.deepEqual(summary.metrics.about.actionToConfirmedMs, { samples: 10, availableSamples: 10, unknownSamples: 0, median: 5.5, p95: 10, min: 1, max: 10 });
  assert.match(summary.percentileMethod, /nearest-rank/);
});
test('duplicate identities, unknown cells, out-of-range repetitions and invalid metrics fail closed', () => {
  assert.throws(() => summarize([sample(), sample()]), /duplicate-sample/);
  assert.throws(() => summarize([{ ...sample(), scenario: 'other' }]), /invalid-sample/);
  assert.throws(() => summarize([sample(0)]), /invalid-sample/);
  for (const bad of [NaN, Infinity, -1, null, undefined]) {
    const changed = sample(); changed.metrics.section.actionToConfirmedMs = bad;
    assert.throws(() => summarize([changed]), /invalid-passed-metrics/);
  }
});
test('a passed sample cannot omit a phase or required per-phase metric', () => {
  const missingPhase = sample(); delete missingPhase.metrics.past;
  const missingMetric = sample(); delete missingMetric.metrics.warmHome.fixtureJsonBytes;
  assert.throws(() => summarize([missingPhase]), /incomplete/);
  assert.throws(() => summarize([missingMetric]), /incomplete/);
});
test('cold cross-document CPU is unknown, not zero; warm CPU must be observed', () => {
  const unknown = sample();
  for (const metric of ['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs']) unknown.metrics.home[metric] = null;
  const result = summarize([unknown])[0];
  assert.deepEqual(result.metrics.home.scriptDurationMs, { samples: 0, availableSamples: 0, unknownSamples: 1, median: null, p95: null, min: null, max: null });
  for (const metric of ['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs']) {
    const invalid = sample(); invalid.metrics.section[metric] = null;
    assert.throws(() => summarize([invalid]), /invalid-passed-metrics/);
  }
});
test('observer metrics may be unknown only with unsupported metadata, and About gaps remain required', () => {
  const unknown = sample(); unknown.observerSupported = { longtask: false, 'layout-shift': false };
  for (const phase of phases) {
    for (const metric of ['longTaskCount', 'longTaskDurationMs', 'layoutShiftScore']) unknown.metrics[phase][metric] = null;
    if (!['about', 'warmAbout'].includes(phase)) unknown.metrics[phase].heroToDescriptionMs = null;
    unknown.metrics[phase].heapUsedBytes = null;
  }
  assert.equal(summarize([unknown])[0].metrics.section.longTaskCount.unknownSamples, 1);
  const invalid = sample(); invalid.metrics.section.longTaskCount = null;
  assert.throws(() => summarize([invalid]), /invalid-passed-metrics/);
  const noAbout = sample(); noAbout.metrics.about.heroToDescriptionMs = null;
  assert.throws(() => summarize([noAbout]), /invalid-passed-metrics/);
});
test('source snapshot binds backend list projection and measurement code changes', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'home-history-bindings-'));
  const write = (file, value) => { mkdirSync(path.dirname(path.join(directory, file)), { recursive: true }); writeFileSync(path.join(directory, file), value); };
  try {
    mkdirSync(path.join(directory, 'public'));
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'src/entry.ts',
      'functions/src/shared/attendeeFilters.ts', 'functions/src/sections.ts', 'dataconnect/api/service-queries.gql', 'dataconnect/api/queries.gql',
      'scripts/performance/home-history-model.mjs', 'scripts/performance/home-history-build.mjs', 'scripts/performance/home-history-browser.mjs',
      'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
      'e2e/performance/home-history/fixture.mjs', 'e2e/performance/startup/fixture.mjs', 'e2e/performance/startup/fixture.d.mts']) write(file, file);
    const before = sourceSnapshot(directory);
    write('dataconnect/api/service-queries.gql', 'projection changed');
    const afterQuery = sourceSnapshot(directory);
    assert.notEqual(afterQuery.sha256, before.sha256);
    write('e2e/performance/home-history/fixture.mjs', 'fixture changed');
    assert.notEqual(sourceSnapshot(directory).sha256, afterQuery.sha256);
    assert.equal(before.files['functions/src/sections.ts'].length, 64);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
