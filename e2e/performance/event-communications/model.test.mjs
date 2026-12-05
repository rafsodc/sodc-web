import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixture } from '../startup/fixture.mjs';
import { communicationsReads, installCommunicationsTransport } from '../../../scripts/performance/event-communications-fixture.mjs';
import { graphGroups, modules, summarize, sourceSnapshot, validateAssetBinding } from '../../../scripts/performance/event-communications-model.mjs';
import { auditGraph } from '../../../scripts/performance/event-communications-graph.mjs';

async function transport() {
  const handlers = [], ledger = { synthetic: [], blocked: [] };
  await installCommunicationsTransport({ addInitScript: async () => {}, routeWebSocket: async () => {},
    route: async (_pattern, handler) => { handlers.unshift(handler); },
  }, 'http://127.0.0.1:1234', ledger);
  return async (url, method = 'POST', data = {}) => {
    const result = { forwarded: 0, fulfilled: 0, aborted: 0 };
    const invoke = async index => handlers[index]({ request: () => ({ url: () => url, method: () => method, postDataJSON: () => data }),
      fallback: () => invoke(index + 1), continue: async () => { result.forwarded++; },
      fulfill: async () => { result.fulfilled++; }, abort: async () => { result.aborted++; } });
    await invoke(0); return { ...result, ledger };
  };
}
const origin = 'https://europe-west2-bundle-measurement.cloudfunctions.net';
for (const operation of communicationsReads) test(`${operation} is fulfilled locally with no forwarding`, async () => {
  const result = await (await transport())(`${origin}/${operation}`, 'POST', { data: { sectionId: fixture.sectionId } });
  assert.equal(result.fulfilled, 1); assert.equal(result.forwarded, 0); assert.equal(result.aborted, 0);
  assert.equal(result.ledger.synthetic[0].operation, operation);
});
const query = 'https://firebasedataconnect.googleapis.com/v1/projects/bundle-measurement/locations/europe-west2/services/sodc-web-service/connectors/api:executeQuery';
for (const [name, url, method, data] of [
  ['send', `${origin}/sendSectionAnnouncement`, 'POST', { data: { sectionId: fixture.sectionId } }],
  ['replay', `${origin}/retryAnnouncementPreparation`, 'POST', { data: { sectionId: fixture.sectionId } }],
  ['wrong project', origin.replace('bundle-measurement', 'sodc-web-production') + '/getAnnouncementTemplates', 'POST', { data: { sectionId: fixture.sectionId } }],
  ['wrong section', `${origin}/getAnnouncementTemplates`, 'POST', { data: { sectionId: fixture.eventId } }],
  ['extra arguments', `${origin}/getAnnouncementTemplates`, 'POST', { data: { sectionId: fixture.sectionId, send: true } }],
  ['lookalike host', origin + '.invalid/getAnnouncementTemplates', 'POST', { data: { sectionId: fixture.sectionId } }],
  ['nonstandard port', origin + ':444/getAnnouncementTemplates', 'POST', { data: { sectionId: fixture.sectionId } }],
  ['userinfo', origin.replace('https://', 'https://unused@') + '/getAnnouncementTemplates', 'POST', { data: { sectionId: fixture.sectionId } }],
  ['wrong method', `${origin}/getAnnouncementTemplates`, 'GET', {}],
  ['mutation', query.replace(':executeQuery', ':executeMutation'), 'POST', { operationName: 'UpdateEvent' }],
  ['wrong event', query, 'POST', { operationName: 'ListEventBookingsForAdmin', variables: { eventId: fixture.sectionId } }],
  ['loopback write', 'http://127.0.0.1:1234/any', 'POST', {}],
]) test(`${name} is refused with no forwarding`, async () => {
  const result = await (await transport())(url, method, data);
  assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 1);
  assert.equal(result.ledger.blocked.length, 1);
});
for (const [name, url, data] of [
  ['bookings', query + '?key=bundle-measurement-public-placeholder', { operationName: 'ListEventBookingsForAdmin', variables: { eventId: fixture.eventId } }],
  ['guests', `${origin}/getOrganiserGuestList`, { data: { eventId: fixture.eventId } }],
]) test(`${name} summary is invented locally`, async () => {
  const result = await (await transport())(url, 'POST', data);
  assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 1); assert.equal(result.aborted, 0);
});
test('cold management graph retains shared Markdown but excludes the deferred composer', () => {
  const assets = { entry: { imports: ['route'] }, route: { imports: ['manager'], modules: { [modules.route]: {} } },
    manager: { imports: ['markdown'], modules: { [modules.manager]: {} } }, markdown: { modules: { [modules.markdown]: {} } },
    composer: { imports: ['markdown'], modules: { [modules.composer]: {}, [modules.editor]: {}, [modules.history]: {} } } };
  const groups = graphGroups({ entries: ['entry'], assets });
  assert.deepEqual(groups.communicationsBeyondManagement, ['composer']);
  assert.ok(groups.initial.includes('markdown')); assert.ok(!groups.initial.includes('composer'));
  assert.deepEqual(groups.moduleOwners.inactiveManager, []);
});
test('pairing joins successful samples by identity and never shifts after a missing sample', () => {
  const sample = (variant, pair, coldReadyMs) => ({ variant, pair, profile: 'slow', journey: 'cold-list', status: 'passed', metrics: { coldReadyMs } });
  const result = summarize([sample('baseline', 1, 100), sample('baseline', 2, 300), sample('candidate', 2, 310)], ['slow'], ['cold-list'])[0];
  assert.deepEqual(result.pairIds, [2]); assert.deepEqual(result.unmatchedPairs.baseline, [1]);
  assert.equal(result.metrics.coldReadyMs.pairedDifferenceMedian, 10);
});
test('no complete pair has a null difference, and duplicate pairs are rejected', () => {
  assert.equal(summarize([], ['normal'], ['cold-list'])[0].metrics.coldReadyMs.pairedDifferenceMedian, null);
  const sample = { variant: 'baseline', pair: 1, profile: 'normal', journey: 'cold-list', status: 'passed', metrics: {} };
  assert.throws(() => summarize([sample, sample], ['normal'], ['cold-list']), /duplicate-pair/);
});
test('graph ownership rejects duplicate or missing composer owners', () => {
  const assets = { entry: {}, route: { modules: { [modules.route]: {} } }, manager: { modules: { [modules.manager]: {} } } };
  assert.throws(() => graphGroups({ entries: ['entry'], assets }), /module-owner:.*SendAnnouncementPage.*:0/);
  assets.one = { modules: { [modules.composer]: {} } }; assets.two = { modules: { [modules.composer]: {} } };
  assert.throws(() => graphGroups({ entries: ['entry'], assets }), /module-owner:.*SendAnnouncementPage.*:2/);
});
test('asset binding rejects changed bytes and unresolved static dependencies', () => {
  const graph = { entries: ['entry'], assets: { entry: { entry: true, sha256: 'expected', imports: [] } } };
  assert.throws(() => validateAssetBinding(graph, { entry: 'modified' }), /asset-graph-mismatch/);
  graph.assets.entry.imports.push('missing');
  assert.throws(() => validateAssetBinding(graph, { entry: 'expected' }), /unresolved-asset:missing/);
});
test('source binding changes when measured production input changes', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'communications-binding-test-'));
  try {
    mkdirSync(path.join(directory, 'src'));
    mkdirSync(path.join(directory, 'public'));
    mkdirSync(path.join(directory, 'functions/src/shared'), { recursive: true });
    writeFileSync(path.join(directory, 'functions/src/shared/attendeeFilters.ts'), 'export const filter = {};');
    writeFileSync(path.join(directory, 'public/favicon.ico'), 'synthetic icon');
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts']) writeFileSync(path.join(directory, file), file);
    writeFileSync(path.join(directory, 'src', 'entry.ts'), 'export const value = 1;');
    const first = sourceSnapshot(directory);
    assert.equal(sourceSnapshot(directory).sha256, first.sha256);
    writeFileSync(path.join(directory, 'src', 'entry.ts'), 'export const value = 2;');
    assert.notEqual(sourceSnapshot(directory).sha256, first.sha256);
    const second = sourceSnapshot(directory);
    writeFileSync(path.join(directory, 'functions/src/shared/attendeeFilters.ts'), 'export const filter = { changed: true };');
    assert.notEqual(sourceSnapshot(directory).sha256, second.sha256);
    const third = sourceSnapshot(directory);
    writeFileSync(path.join(directory, 'public/favicon.ico'), 'changed synthetic icon');
    assert.notEqual(sourceSnapshot(directory).sha256, third.sha256);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('independent graph audit rejects a static cycle without relying on Rollup diagnostics', () => {
  assert.throws(() => auditGraph({ assets: { one: { imports: ['two'] }, two: { imports: ['one'] } } }), /static-cycle:one->two->one/);
});
test('independent graph audit rejects duplicate normalized module ownership', () => {
  assert.throws(() => auditGraph({ assets: { one: { modules: { 'src/same.ts': {} } }, two: { modules: { 'src/same.ts': {} } } } }), /duplicate-module-owner:src\/same.ts/);
});
