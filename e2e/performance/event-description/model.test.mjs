import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { description, graphGroups, modules, summarize } from '../../../scripts/performance/event-description-model.mjs';

const sample = (variant, pair, value, status = 'passed') => ({ variant, pair, profile: 'normal', status,
  metrics: { first: { heroToDescriptionFirstCorrectMs: value }, warm: { heroToDescriptionFirstCorrectMs: 0 } } });
test('paired differences join identities rather than shifting after a failed sample', () => {
  const summary = summarize([sample('baseline', 1, 300), sample('candidate', 1, 2, 'failed'),
    sample('baseline', 2, 200), sample('candidate', 2, 10)], ['normal']);
  assert.deepEqual(summary[0].pairIds, [2]);
  assert.deepEqual(summary[0].unmatchedPairs, { baseline: [1], candidate: [] });
  assert.deepEqual(summary[0].metrics.heroToDescriptionFirstCorrectMs.differences, [-190]);
  assert.equal(summary[0].metrics.heroToDescriptionFirstCorrectMs.pairedDifferenceMedian, -190);
  assert.equal(summary[1].metrics.heroToDescriptionFirstCorrectMs.pairedDifferenceMedian, 0);
});
test('no complete pair has a null difference and duplicate or invalid identities fail', () => {
  assert.equal(summarize([sample('baseline', 1, 300)], ['normal'])[0].metrics.heroToDescriptionFirstCorrectMs.pairedDifferenceMedian, null);
  assert.throws(() => summarize([sample('baseline', 1, 300), sample('baseline', 1, 301)], ['normal']), /duplicate-pair/);
  assert.throws(() => summarize([sample('other', 1, 300)], ['normal']), /duplicate-pair/);
  assert.throws(() => summarize([sample('baseline', 0, 300)], ['normal']), /duplicate-pair/);
});
test('invalid observations fail instead of silently producing a misleading timing', () => {
  for (const value of [-1, NaN, Infinity]) assert.throws(() => summarize([sample('baseline', 1, value)], ['normal']), /invalid-metric/);
});
test('the complete synthetic Markdown is fixed at the measured populated size', () => {
  assert.equal(Buffer.byteLength(description), 1023);
  assert.equal(description.split(/\n\s*\n/).length, 3);
  assert.ok(description.endsWith('End of synthetic event details.'));
});
test('the graph separates description-only dependencies from the already loaded section', () => {
  const graph = { entries: ['entry'], assets: {
    entry: { imports: ['core'] }, core: {}, section: { imports: ['core'], modules: { [modules.section]: {} } },
    details: { imports: ['core', 'markdown'], modules: { [modules.description]: {} } }, markdown: {},
  } };
  assert.deepEqual(graphGroups(graph), { startup: ['core', 'entry'], section: ['core', 'entry', 'section'],
    descriptionOwner: 'details', fullDescription: ['core', 'details', 'entry', 'markdown', 'section'], descriptionBeyondSection: ['details', 'markdown'] });
  delete graph.assets.details;
  assert.throws(() => graphGroups(graph), /module-owner:.*:0/);
});
test('multiple description owners and an unresolved import fail', () => {
  const graph = { entries: ['entry'], assets: { entry: {}, section: { modules: { [modules.section]: {} } },
    first: { modules: { [modules.description]: {} } }, second: { modules: { [modules.description]: {} } } } };
  assert.throws(() => graphGroups(graph), /module-owner:.*:2/);
  delete graph.assets.second;
  graph.assets.first.imports = ['missing'];
  assert.throws(() => graphGroups(graph), /unresolved-asset:missing/);
});
