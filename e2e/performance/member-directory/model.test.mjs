import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { metrics, phases, summarize, sourceSnapshot } from '../../../scripts/performance/member-directory-model.mjs';
const sample = (repetition = 1, value = 1) => ({ scenario: 'small', viewport: 'desktop', profile: 'normal', repetition, compression: 'identity', status: 'passed',
  observerSupported: { longtask: true, 'layout-shift': true }, metrics: Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(metrics.map(metric => [metric, value]))])) });
test('all twelve cells retain failed/running/missing identities and never imply completion', () => {
  const result = summarize([sample(), { ...sample(2), status: 'failed', metrics: {} }, { ...sample(3), status: 'running', metrics: {} }], { repetitions: 4 });
  assert.equal(result.length, 12); assert.equal(result[0].passedSamples, 1); assert.equal(result[0].failedSamples, 1); assert.equal(result[0].runningSamples, 1);
  assert.deepEqual(result[0].missingRepetitions, [4]); assert.equal(result[0].complete, false); assert.equal(result[1].metrics.home.actionToConfirmedMs.median, null);
});
test('distributions preserve nearest-rank p95 and successful sample counts', () => {
  const result = summarize(Array.from({ length: 10 }, (_, index) => sample(index + 1, index + 1)))[0];
  assert.equal(result.complete, true);
  assert.deepEqual(result.metrics.refresh.apiEncodedBodyBytes, { samples: 10, availableSamples: 10, unknownSamples: 0, median: 5.5, p95: 10, min: 1, max: 10 });
});
test('duplicate identities, foreign cells/encoding and incomplete required metrics fail closed', () => {
  assert.throws(() => summarize([sample(), sample()]), /duplicate-directory-sample/);
  for (const invalid of [{ ...sample(), scenario: 'other' }, { ...sample(), repetition: 0 }, { ...sample(), compression: 'gzip' }]) assert.throws(() => summarize([invalid]), /invalid-directory-sample/);
  const missingPhase = sample(); delete missingPhase.metrics.refresh;
  const missingMetric = sample(); delete missingMetric.metrics.directory.apiJsonBytes;
  for (const invalid of [missingPhase, missingMetric]) assert.throws(() => summarize([invalid]), /incomplete-or-invalid/);
  for (const value of [null, undefined, NaN, Infinity, -1]) {
    const invalid = sample(); invalid.metrics.directory.actionToConfirmedMs = value;
    assert.throws(() => summarize([invalid]), /incomplete-or-invalid/);
  }
});
test('gzip sensitivity is explicitly separate from the identity primary cohort', () => {
  assert.equal(summarize([{ ...sample(), compression: 'gzip' }], { compression: 'gzip' })[0].compression, 'gzip');
});
test('cold CPU and unsupported observers remain unknown while warm counters stay required', () => {
  const unknown = sample();
  for (const metric of ['scriptDurationMs', 'taskDurationMs', 'layoutDurationMs']) unknown.metrics.home[metric] = null;
  const result = summarize([unknown])[0];
  assert.deepEqual(result.metrics.home.scriptDurationMs, { samples: 0, availableSamples: 0, unknownSamples: 1, median: null, p95: null, min: null, max: null });
  const invalid = sample(); invalid.metrics.directory.scriptDurationMs = null;
  assert.throws(() => summarize([invalid]), /incomplete-or-invalid/);
  unknown.observerSupported = { longtask: false, 'layout-shift': false };
  for (const phase of phases) for (const metric of ['longTaskCount', 'longTaskDurationMs', 'layoutShiftScore', 'heapUsedBytes']) unknown.metrics[phase][metric] = null;
  assert.equal(summarize([unknown])[0].metrics.directory.longTaskCount.unknownSamples, 1);
});
test('body-transfer timing is unknown only for phases without a native request, never invented zero', () => {
  const unknown = sample(); unknown.metrics.page2.apiRequests = 0;
  for (const metric of ['apiWaitMs', 'apiBodyTransferMs', 'dataBodyEndToFirstCorrectMs', 'dataBodyEndToConfirmedMs']) unknown.metrics.page2[metric] = null;
  const result = summarize([unknown])[0]; assert.equal(result.metrics.page2.apiWaitMs.unknownSamples, 1); assert.equal(result.metrics.page2.apiWaitMs.median, null);
  const invalid = sample(); invalid.metrics.refresh.apiBodyTransferMs = null;
  assert.throws(() => summarize([invalid]), /incomplete-or-invalid/);
});
test('source snapshot binds privacy/batching/query contracts and the actual measurement code', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'member-directory-binding-'));
  const write = (file, value) => { mkdirSync(path.dirname(path.join(directory, file)), { recursive: true }); writeFileSync(path.join(directory, file), value); };
  try {
    mkdirSync(path.join(directory, 'public'));
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'src/entry.ts', 'functions/src/shared/attendeeFilters.ts',
      'functions/src/sections.ts', 'functions/src/memberReviewRules.ts', 'dataconnect/api/service-queries.gql', 'dataconnect/api/queries.gql',
      'scripts/performance/member-directory-model.mjs', 'scripts/performance/member-directory-build.mjs', 'scripts/performance/member-directory-browser.mjs',
      'scripts/performance/home-history-model.mjs', 'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
      'e2e/performance/member-directory/fixture.mjs', 'e2e/performance/startup/fixture.mjs', 'e2e/performance/startup/fixture.d.mts']) write(file, file);
    const before = sourceSnapshot(directory);
    write('functions/src/memberReviewRules.ts', 'privacy changed'); const privacy = sourceSnapshot(directory);
    assert.notEqual(privacy.sha256, before.sha256);
    write('e2e/performance/startup/fixture.mjs', 'bootstrap changed'); assert.notEqual(sourceSnapshot(directory).sha256, privacy.sha256);
    assert.equal(before.files['functions/src/sections.ts'].length, 64);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
