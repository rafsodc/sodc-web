import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { metrics, phases, summarize, sourceSnapshot } from '../../../scripts/performance/home-card-transfer-model.mjs';

const sample = (variant = 'baseline', pair = 1, value = 10) => ({ scenario: 'small', viewport: 'desktop', profile: 'normal', variant,
  pair, repetition: pair, compression: 'gzip', status: 'passed', observerSupported: { longtask: true, 'layout-shift': true },
  metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric => [metric, value]))])) });
test('matrix completeness retains missing, failed and running sample identities', () => {
  const failed = { ...sample('candidate', 2), status: 'failed', metrics: {} };
  const summary = summarize([sample(), sample('candidate'), failed, { ...sample('baseline', 2), status: 'running', metrics: {} }], { pairs: 3 });
  assert.equal(summary.cells.length, 32); assert.equal(summary.paired.length, 16);
  assert.equal(summary.cells[0].runningSamples, 1); assert.deepEqual(summary.cells[0].missingPairs, [3]);
  assert.equal(summary.cells[1].failedSamples, 1); assert.equal(summary.cells[1].complete, false);
  assert.deepEqual(summary.paired[0].pairIds, [1]); assert.equal(summary.paired[0].complete, false);
  assert.equal(summary.cells[2].metrics.home.actionToConfirmedMs.median, null);
});
test('paired differences match identity, preserve negative changes and sum action intervals explicitly', () => {
  const summary = summarize([sample('candidate', 2, 29), sample('baseline', 1, 100), sample('baseline', 2, 20), sample('candidate', 1, 90)], { pairs: 2 });
  const paired = summary.paired[0];
  assert.deepEqual(paired.pairIds, [1, 2]); assert.equal(paired.complete, true);
  assert.deepEqual(paired.metrics.home.actionToConfirmedMs, { samples: 2, availableSamples: 2, unknownSamples: 0, median: -0.5, p95: 9, min: -10, max: 9 });
  assert.equal(paired.totals.homeSectionAboutReadyMs.median, -1.5);
  assert.equal(paired.totals.allActionsReadyMs.median, -4);
  assert.equal(paired.totals.phaseAllocatedApiEncodedBodyBytes.median, -4);
  assert.equal(paired.totals.homeSectionAboutApiEncodedBodyBytes.median, -1.5);
  assert.match(paired.meaning, /neither represents whole journey/);
});
test('a failed counterpart cannot shift the next successful pair or enter delta statistics', () => {
  const report = summarize([sample('baseline', 1, 100), { ...sample('candidate', 1), status: 'failed' }, sample('candidate', 2, 1)], { pairs: 2 });
  assert.deepEqual(report.paired[0].pairIds, []);
  assert.deepEqual(report.paired[0].unmatchedPairs, { baseline: [1], candidate: [2] });
  assert.equal(report.paired[0].metrics.home.actionToConfirmedMs.median, null);
});
test('identity compression must be explicitly separated from the primary gzip cohort', () => {
  const identity = { ...sample(), compression: 'identity' };
  assert.throws(() => summarize([identity]), /invalid-transfer-sample/);
  assert.equal(summarize([identity], { compression: 'identity' }).cells[0].compression, 'identity');
});
test('duplicate identities, mismatching pair aliases and incomplete metrics fail closed', () => {
  assert.throws(() => summarize([sample(), sample()]), /duplicate-transfer-sample/);
  for (const changed of [{ ...sample(), pair: 0 }, { ...sample(), pair: 2, repetition: 1 }, { ...sample(), variant: 'other' }]) {
    assert.throws(() => summarize([changed]), /invalid-transfer-sample/);
  }
  const missingPhase = sample(); delete missingPhase.metrics.past;
  const missingMetric = sample(); delete missingMetric.metrics.home.apiEncodedBodyBytes;
  for (const changed of [missingPhase, missingMetric]) assert.throws(() => summarize([changed]), /incomplete-or-invalid/);
  for (const value of [NaN, Infinity, -1, null, undefined]) {
    const changed = sample(); changed.metrics.section.apiTransferBytes = value;
    assert.throws(() => summarize([changed]), /incomplete-or-invalid/);
  }
});
test('cold cross-document CPU remains unknown, while warm CPU and About readiness are required', () => {
  const unknown = sample();
  for (const metric of ['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs']) unknown.metrics.home[metric] = null;
  const stats = summarize([unknown]).cells[0].metrics.home.scriptDurationMs;
  assert.deepEqual(stats, { samples: 0, availableSamples: 0, unknownSamples: 1, median: null, p95: null, min: null, max: null });
  for (const metric of ['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs', 'heroToDescriptionMs']) {
    const changed = sample(); changed.metrics.about[metric] = null;
    assert.throws(() => summarize([changed]), /incomplete-or-invalid/);
  }
});
test('unsupported observer and heap statistics retain unknown counts and never invent zero', () => {
  const unknown = sample(); unknown.observerSupported = { longtask: false, 'layout-shift': false };
  for (const phase of phases) {
    for (const metric of ['longTaskCount', 'longTaskDurationMs', 'layoutShiftScore', 'heapUsedBytes']) unknown.metrics[phase][metric] = null;
    if (!['about', 'warmAbout'].includes(phase)) unknown.metrics[phase].heroToDescriptionMs = null;
  }
  assert.equal(summarize([unknown]).cells[0].metrics.section.longTaskCount.unknownSamples, 1);
  const invalid = sample(); invalid.metrics.section.longTaskCount = null;
  assert.throws(() => summarize([invalid]), /incomplete-or-invalid/);
});
test('source binding includes real query contracts and all non-test build-only candidate modules', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'home-card-bindings-'));
  const write = (file, value) => { mkdirSync(path.dirname(path.join(directory, file)), { recursive: true }); writeFileSync(path.join(directory, file), value); };
  try {
    mkdirSync(path.join(directory, 'public'));
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'src/entry.ts', 'functions/src/shared/attendeeFilters.ts',
      'functions/src/sections.ts', 'dataconnect/api/service-queries.gql', 'dataconnect/api/queries.gql',
      'scripts/performance/home-card-transfer-model.mjs', 'scripts/performance/home-card-transfer-build.mjs', 'scripts/performance/home-card-transfer-browser.mjs',
      'scripts/performance/home-history-model.mjs', 'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
      'e2e/performance/home-history/fixture.mjs', 'e2e/performance/startup/fixture.mjs', 'e2e/performance/startup/fixture.d.mts',
      'e2e/performance/home-card-transfer/fixture.mjs', 'e2e/performance/home-card-transfer/prototype.ts']) write(file, file);
    const before = sourceSnapshot(directory);
    write('dataconnect/api/service-queries.gql', 'query changed');
    const changedQuery = sourceSnapshot(directory); assert.notEqual(changedQuery.sha256, before.sha256);
    write('e2e/performance/home-card-transfer/prototype.ts', 'prototype changed');
    const changedPrototype = sourceSnapshot(directory); assert.notEqual(changedPrototype.sha256, changedQuery.sha256);
    write('e2e/performance/home-card-transfer/fixture.test.mjs', 'test only');
    assert.equal(sourceSnapshot(directory).sha256, changedPrototype.sha256);
    assert.equal(before.files['functions/src/sections.ts'].length, 64);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
