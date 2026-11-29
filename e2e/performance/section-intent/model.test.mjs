import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertFreshOutput, closure, graphGroups, homeModule, median, owner, reserveReportOutput, resourceTotals, sectionModule, sha256, sourceSnapshot, summarize, validateAssetBinding } from '../../../scripts/performance/section-intent-model.mjs';

const graph = () => ({ entries: ['index.js'], assets: {
  'index.js': { entry: true, sha256: 'entry-hash', imports: ['core.js'], dynamicImports: ['home.js', 'section.js'] },
  'core.js': { sha256: 'core-hash' },
  'home.js': { sha256: 'home-hash', imports: ['core.js'], modules: { [homeModule]: {} } },
  'section.js': { sha256: 'section-hash', imports: ['core.js', 'controls.js'], css: ['section.css'], modules: { [sectionModule]: {} } },
  'controls.js': { sha256: 'controls-hash' }, 'section.css': { sha256: 'css-hash' },
} });
test('static closures exclude dynamic targets and deduplicate shared dependencies', () => {
  assert.deepEqual(closure(graph(), ['index.js']), ['core.js', 'index.js']);
  assert.deepEqual(closure(graph(), ['section.js', 'index.js']), ['controls.js', 'core.js', 'index.js', 'section.css', 'section.js']);
});
test('section payload excludes the already requested Home and entry closure', () => {
  assert.deepEqual(graphGroups(graph()).sectionBeyondHome, ['controls.js', 'section.css', 'section.js']);
});
test('missing static dependency fails closed', () => {
  const value = graph(); delete value.assets['core.js'];
  assert.throws(() => closure(value, ['index.js']), /unresolved-asset/);
});
test('cycles terminate while preserving every dependency', () => {
  const value = graph(); value.assets['core.js'].imports = ['index.js'];
  assert.deepEqual(closure(value, ['index.js']), ['core.js', 'index.js']);
});
test('a missing deferred module owner fails closed', () => {
  const value = graph(); delete value.assets['section.js'].modules;
  assert.throws(() => owner(value, sectionModule), /module-owner:.*:0/);
});
test('ambiguous deferred module ownership fails closed', () => {
  const value = graph(); value.assets['other.js'] = { modules: { [sectionModule]: {} } };
  assert.throws(() => owner(value, sectionModule), /module-owner:.*:2/);
});
test('asset binding accepts exact hashes and rejects substituted bytes', () => {
  const value = graph(), files = Object.fromEntries(Object.entries(value.assets).map(([file, item]) => [file, item.sha256]));
  validateAssetBinding(value, files);
  assert.throws(() => validateAssetBinding(value, { ...files, 'section.js': 'substitution' }), /asset-graph-mismatch:section.js/);
});
test('asset binding rejects missing files and a missing entry', () => {
  const value = graph(), files = Object.fromEntries(Object.entries(value.assets).map(([file, item]) => [file, item.sha256]));
  delete files['section.css']; assert.throws(() => validateAssetBinding(value, files), /asset-graph-mismatch:section.css/);
  value.entries = []; assert.throws(() => validateAssetBinding(value, { ...files, 'section.css': 'css-hash' }), /invalid-entries/);
});
test('resource totals count requests rather than silently removing duplicate transfers', () => {
  const resource = { path: '/assets/a.js', encodedBodySize: 7, decodedBodySize: 10, transferSize: 307 };
  assert.deepEqual(resourceTotals([resource, resource, { ...resource, path: '/backend' }]), {
    requests: 2, uniquePaths: ['/assets/a.js'], encodedBodyBytes: 14, decodedBodyBytes: 20, transferBytes: 614,
  });
});
const sample = (variant, pair, value, status = 'passed') => ({ variant, pair, status, profile: 'slow', journey: 'hover', metrics: { clickToReadyMs: value } });
const summary = samples => summarize(samples, ['slow'], ['hover'])[0];
test('paired statistics join by IDs across opposite execution order', () => {
  const result = summary([sample('candidate', 2, 80), sample('baseline', 1, 200), sample('candidate', 1, 100), sample('baseline', 2, 100)]);
  assert.equal(result.metrics.clickToReadyMs.pairedDifferenceMedian, -60);
  assert.deepEqual(result.metrics.clickToReadyMs.pairedDifferences, [-100, -20]);
  assert.equal(result.pairedSamples, 2);
});
test('failed and missing counterparts stay excluded with honest unmatched counts', () => {
  const result = summary([sample('baseline', 1, 200), sample('candidate', 1, 1, 'failed'), sample('candidate', 2, 10)]);
  assert.equal(result.pairedSamples, 0); assert.equal(result.baselineSamples, 1); assert.equal(result.candidateSamples, 1);
  assert.deepEqual(result.unmatchedPairs, { baseline: [1], candidate: [2] });
  assert.equal(result.metrics.clickToReadyMs.pairedDifferenceMedian, null);
});
test('missing non-navigation metrics never become zero navigation timings', () => {
  const result = summary([sample('baseline', 1, null), sample('candidate', 1, null)]);
  assert.equal(result.metrics.clickToReadyMs.pairedSamples, 0); assert.equal(result.metrics.clickToReadyMs.baselineMedian, null);
});
test('duplicate pair IDs fail closed', () => {
  assert.throws(() => summary([sample('baseline', 1, 20), sample('baseline', 1, 30)]), /duplicate-pair/);
});
test('invalid pair identity and invalid metric values fail closed', () => {
  assert.throws(() => summary([sample('other', 1, 20)]), /invalid-pair/);
  assert.throws(() => summary([sample('baseline', 0, 20)]), /invalid-pair/);
  for (const value of [-1, NaN, Infinity, '20']) assert.throws(() => summary([sample('baseline', 1, value)]), /invalid-metric/);
});
test('median preserves both middle observations for an even cohort', () => {
  assert.equal(median([20, 2, 100, 4]), 12); assert.equal(median([]), null);
});
test('build destination rejects tracked directories, existing output and symlink ancestors', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sodc-intent-output-control-'));
  try {
    mkdirSync(path.join(root, '.firebase'));
    assertFreshOutput(root, path.join(root, '.firebase', 'new-run'));
    assert.throws(() => assertFreshOutput(root, path.join(root, 'src')), /output-must-be-new/);
    mkdirSync(path.join(root, '.firebase', 'existing'));
    assert.throws(() => assertFreshOutput(root, path.join(root, '.firebase', 'existing')), /output-must-be-new/);
    symlinkSync(path.join(root, '.firebase', 'existing'), path.join(root, '.firebase', 'alias'));
    assert.throws(() => assertFreshOutput(root, path.join(root, '.firebase', 'alias', 'new')), /output-ancestor/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('source binding changes with runtime bytes but excludes unit test edits', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sodc-intent-source-control-'));
  try {
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts']) writeFileSync(path.join(root, file), file);
    mkdirSync(path.join(root, 'src')); writeFileSync(path.join(root, 'src', 'app.ts'), 'first');
    const before = sourceSnapshot(root);
    writeFileSync(path.join(root, 'src', 'app.test.ts'), 'test-only'); assert.equal(sourceSnapshot(root).sha256, before.sha256);
    writeFileSync(path.join(root, 'src', 'app.ts'), 'second'); assert.notEqual(sourceSnapshot(root).sha256, before.sha256);
    assert.equal(before.files['src/app.ts'], sha256('first'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('concurrent report reservations allow exactly one writer without overwriting it', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sodc-intent-reservation-control-'));
  const output = path.join(root, '.firebase', 'cohort.json');
  try {
    const result = await Promise.allSettled([reserveReportOutput(root, output, 'first'), reserveReportOutput(root, output, 'second')]);
    assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(result.filter(item => item.status === 'rejected').length, 1);
    assert.equal(result.find(item => item.status === 'rejected').reason.code, 'EEXIST');
    assert.equal(readFileSync(output, 'utf8'), result[0].status === 'fulfilled' ? 'first' : 'second');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
