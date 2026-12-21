import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { authSeed, installSyntheticTransport } from '../startup/fixture.mjs';
import { createDataset, installHomeHistoryTransport, listFields } from './fixture.mjs';
import { scenarios, scenarioDefinitions } from '../../../scripts/performance/home-history-model.mjs';

const reference = Date.UTC(2026, 11, 21, 12);
const dataset = createDataset('small', reference);
const connector = 'projects/bundle-measurement/locations/europe-west2/services/sodc-web-service/connectors/api';
const queryUrl = `https://firebasedataconnect.googleapis.com/v1/${connector}:executeQuery?key=bundle-measurement-public-placeholder`;
const callable = 'https://europe-west2-bundle-measurement.cloudfunctions.net';
const query = (operationName, variables) => ({ name: connector, operationName, ...(variables === undefined ? {} : { variables }) });
async function transport(input = dataset, baseOptions) {
  const handlers = [], initializations = [], ledger = { synthetic: [], blocked: [] };
  const context = { addInitScript: async (_fn, args) => { initializations.push(args); },
    route: async (_pattern, handler) => { handlers.unshift(handler); }, routeWebSocket: async () => {},
  };
  if (baseOptions === undefined) await installHomeHistoryTransport(context, 'http://127.0.0.1:1234', ledger, input);
  else await installSyntheticTransport(context, 'http://127.0.0.1:1234', ledger, baseOptions);
  const request = async (url, method = 'POST', data = {}, parseError) => {
    const result = { forwarded: 0, fulfilled: 0, aborted: 0 };
    const invoke = async index => handlers[index]({ request: () => ({ url: () => url, method: () => method,
      postDataJSON: () => { if (parseError) throw parseError; return data; } }),
    continue: async () => { result.forwarded++; }, fulfill: async response => { result.fulfilled++; result.response = response; },
    abort: async () => { result.aborted++; }, fallback: () => invoke(index + 1) });
    await invoke(0);
    return { ...result, ledger, initializations };
  };
  return request;
}

for (const scenario of scenarios) test(`${scenario} has exact query rows, dates, ordering, unique varied descriptions and declared sizes`, () => {
  const data = createDataset(scenario, reference), definition = scenarioDefinitions[scenario];
  assert.equal(data.sections.length, definition.sections);
  assert.equal(data.expected.homeEventIds.length, definition.sections * definition.upcoming);
  assert.deepEqual(createDataset(scenario, reference), data);
  const all = Object.values(data.eventsBySection).flat();
  assert.equal(new Set(all.map(event => event.id)).size, all.length);
  assert.equal(new Set(all.map(event => event.details)).size, all.length);
  for (const section of data.sections) {
    const rows = data.eventsBySection[section.id];
    assert.equal(rows.length, definition.upcoming + definition.past);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), [...listFields].sort());
      assert.equal(Buffer.byteLength(row.details), definition.descriptionBytes);
      assert.equal(Object.hasOwn(row, 'ticketTypes'), false);
      assert.equal(Object.hasOwn(row, 'section'), false);
      assert.equal(Object.hasOwn(row, 'updatedAt'), false);
    }
    assert.deepEqual(rows.map(row => row.id), [...rows].sort((a, b) => Date.parse(a.startDateTime) - Date.parse(b.startDateTime)).map(row => row.id));
    assert.equal(rows.filter(row => Date.parse(row.startDateTime) < reference && Date.parse(row.endDateTime) > reference).length, 1);
  }
  const expectedHome = all.filter(row => Date.parse(row.endDateTime) >= reference).sort((a, b) => Date.parse(a.startDateTime) - Date.parse(b.startDateTime)).map(row => row.id);
  assert.deepEqual(data.expected.homeEventIds, expectedHome);
  assert.deepEqual(data.expected.pastEventIds, [...data.eventsBySection[data.identity.sectionId]]
    .filter(row => Date.parse(row.endDateTime) < reference).sort((a, b) => Date.parse(b.endDateTime) - Date.parse(a.endDateTime)).map(row => row.id));
  assert.equal(data.descriptionModel.sentenceTemplates, 7);
});
test('rich-history varies only description text relative to history, keeping all visible card fields and dates', () => {
  const history = createDataset('history', reference), rich = createDataset('rich-history', reference);
  for (const section of history.sections) for (let index = 0; index < history.eventsBySection[section.id].length; index++) {
    const { details: oldDetails, ...oldRow } = history.eventsBySection[section.id][index];
    const { details: newDetails, ...newRow } = rich.eventsBySection[section.id][index];
    assert.deepEqual(oldRow, newRow); assert.notEqual(oldDetails, newDetails);
  }
  assert.deepEqual(history.expected.homeEventIds, rich.expected.homeEventIds);
});
test('list field contract is bound to the real service query and excludes detail-only fields', () => {
  const source = readFileSync(new URL('../../../dataconnect/api/service-queries.gql', import.meta.url), 'utf8');
  const body = /query ServiceGetEventsForSection[\s\S]*?events: events_on_section\([^)]*\)\s*\{([^}]+)\}/.exec(source)[1];
  assert.deepEqual(body.trim().split(/\s+/), [...listFields]);
});
test('reference is explicit and invalid inputs fail instead of silently shifting dates', () => {
  for (const args of [['unknown', reference], ['small'], ['small', NaN], ['small', -Infinity], ['small', 1e18]]) assert.throws(() => createDataset(...args), /invalid-dataset/);
});
test('roles stay ordinary while the shared fixture default remains administrator', async () => {
  const decode = seed => JSON.parse(Buffer.from(seed.stsTokenManager.accessToken.split('.')[1], 'base64url').toString());
  assert.equal(decode(authSeed(reference)).admin, true);
  assert.equal(decode(authSeed(reference, 'measurement', false)).admin, false);
  const result = await (await transport())(`${callable}/getSectionForUser`, 'POST', { data: { sectionId: dataset.identity.sectionId } });
  assert.equal(decode(result.initializations[0].seed).admin, false);
  assert.equal(JSON.parse(result.response.body).data.canModerate, false);
  assert.ok(dataset.sections.every(section => section.purposeLinks.every(link => !link.purposes.includes('MODERATOR'))));
});
test('all section responses use exact envelopes and per-response gzip estimates', async () => {
  const request = await transport();
  for (const section of dataset.sections) {
    const result = await request(`${callable}/getSectionEventsForUser`, 'POST', { data: { sectionId: section.id } });
    assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 1); assert.equal(result.aborted, 0);
    assert.equal(typeof result.response.body, 'string');
    assert.deepEqual(JSON.parse(result.response.body), { data: { events: dataset.eventsBySection[section.id] } });
    const row = result.ledger.synthetic.at(-1), estimate = dataset.payloads.find(item => item.sectionId === section.id);
    assert.equal(row.fixtureJsonBytes, Buffer.byteLength(result.response.body));
    assert.equal(row.fixtureGzip9BytesEstimate, gzipSync(result.response.body, { level: 9 }).length);
    assert.equal(row.fixtureJsonBytes, estimate.actual.jsonBytes);
    assert.equal(row.fixtureGzip9BytesEstimate, estimate.actual.gzip9BytesEstimate);
    const projection = { data: { events: dataset.eventsBySection[section.id].filter(event => Date.parse(event.endDateTime) >= reference)
      .map(event => Object.fromEntries(['id', 'title', 'location', 'startDateTime', 'endDateTime'].map(field => [field, event[field]]))) } };
    assert.equal(estimate.hypotheticalUpcomingFiveFields.gzip9BytesEstimate, gzipSync(JSON.stringify(projection), { level: 9 }).length);
  }
});
test('response bodies are serialized at installation rather than inside timed request handling', async () => {
  const fresh = createDataset('small', reference), request = await transport(fresh);
  const original = fresh.eventDetailsById[fresh.identity.eventId].title;
  fresh.eventDetailsById[fresh.identity.eventId].title = 'MUTATED_AFTER_INSTALLATION';
  const result = await request(`${callable}/getEventForUser`, 'POST', { data: { eventId: fresh.identity.eventId } });
  assert.equal(JSON.parse(result.response.body).data.event.title, original);
});
test('only declared ordinary-member SDK reads and bundled current events are fulfilled', async () => {
  const request = await transport();
  for (const name of ['GetCurrentUser', 'GetSectionsForUser', 'GetUserAccessGroups']) {
    const result = await request(queryUrl, 'POST', query(name));
    assert.equal(result.fulfilled, 1); assert.equal(result.forwarded, 0);
  }
  const result = await request(`${callable}/getSectionForUser`, 'POST', { data: { sectionId: dataset.identity.sectionId, content: 'EVENT', eventId: dataset.identity.eventId } });
  assert.equal(JSON.parse(result.response.body).data.content.event.id, dataset.identity.eventId);
});
for (const [name, url, method, data] of [
  ['extra section argument', `${callable}/getSectionEventsForUser`, 'POST', { data: { sectionId: dataset.identity.sectionId, limit: 10 } }],
  ['wrong section', `${callable}/getSectionEventsForUser`, 'POST', { data: { sectionId: dataset.identity.eventId } }],
  ['mismatched bundled event section', `${callable}/getSectionForUser`, 'POST', { data: { sectionId: dataset.sections[1].id, content: 'EVENT', eventId: dataset.identity.eventId } }],
  ['unknown event', `${callable}/getEventForUser`, 'POST', { data: { eventId: dataset.identity.sectionId } }],
  ['write callable', `${callable}/submitEventBooking`, 'POST', { data: { sectionId: dataset.identity.sectionId } }],
  ['SDK mutation', queryUrl.replace(':executeQuery', ':executeMutation'), 'POST', query('UpdateEvent')],
  ['admin-only SDK query', queryUrl, 'POST', query('GetEventsForSection', { sectionId: dataset.identity.sectionId })],
  ['unknown SDK query', queryUrl, 'POST', query('UnknownRead')],
  ['SDK query extra variables', queryUrl, 'POST', query('GetCurrentUser', { id: dataset.identity.uid })],
  ['SDK query null variables', queryUrl, 'POST', query('GetCurrentUser', null)],
  ['SDK query wrong connector', queryUrl, 'POST', { ...query('GetCurrentUser'), name: connector.replace('bundle-measurement', 'sodc-web-production') }],
  ['SDK query extra envelope', queryUrl, 'POST', { ...query('GetCurrentUser'), extra: true }],
  ['wrong project', queryUrl.replace('bundle-measurement', 'sodc-web-production'), 'POST', query('GetCurrentUser')],
  ['lookalike host', queryUrl.replace('.googleapis.com', '.googleapis.com.invalid'), 'POST', query('GetCurrentUser')],
  ['port', queryUrl.replace('.googleapis.com', '.googleapis.com:444'), 'POST', query('GetCurrentUser')],
  ['userinfo', queryUrl.replace('https://', 'https://someone@'), 'POST', query('GetCurrentUser')],
  ['wrong method', queryUrl, 'GET', query('GetCurrentUser')],
  ['loopback write', 'http://127.0.0.1:1234/app', 'POST', {}],
]) test(`${name} is blocked and recorded without forwarding or fulfillment`, async () => {
  const result = await (await transport())(url, method, data);
  assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 1);
  assert.equal(result.ledger.blocked.length, 1);
});
test('malformed JSON records a fixed reason without copying request contents', async () => {
  const result = await (await transport())(queryUrl, 'POST', {}, new Error('DO_NOT_RETAIN_REQUEST_MARKER'));
  assert.equal(result.aborted, 1); assert.equal(result.ledger.blocked[0].reason, 'malformed-fixture-read');
  assert.ok(!JSON.stringify(result.ledger).includes('DO_NOT_RETAIN_REQUEST_MARKER'));
});

test('the optional mobile Auth loader is local, calls the installed callback and supports only initialization', async () => {
  const result = await (await transport())('https://apis.google.com/js/api.js?onload=__iframefcb123', 'GET');
  assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 1); assert.equal(result.aborted, 0);
  assert.equal(result.ledger.synthetic.at(-1).operation, 'synthetic-gapi-auth-iframe-loader');
  const window = {}; let loads = 0, context, authEvents = 0;
  window.__iframefcb123 = () => window.gapi.load('gapi.iframes', { callback() { loads++; context = window.gapi.iframes.getContext(); } });
  runInNewContext(result.response.body, { window, URL, Promise });
  assert.equal(loads, 1);
  const filter = window.gapi.iframes.CROSS_ORIGIN_IFRAMES_FILTER;
  const options = { url: 'https://bundle-measurement.invalid/__/auth/iframe?apiKey=bundle-measurement-public-placeholder&appName=%5BDEFAULT%5D&v=12.15.0',
    messageHandlersFilter: filter };
  const iframe = await context.open(options, async value => {
    await value.restyle({ setHideOnLeave: false });
    await new Promise(resolve => value.ping(resolve));
    value.register('authEvent', () => { authEvents++; }, filter);
    let storage;
    value.send('webStorageSupport', { type: 'webStorageSupport' }, response => { storage = response[0].webStorageSupport; }, filter);
    assert.equal(storage, true);
    return value;
  });
  assert.equal(authEvents, 0);
  assert.throws(() => window.gapi.load('unlisted-module', { callback() {} }), /unlisted-synthetic/);
  assert.throws(() => iframe.send('authEvent', {}, () => {}, filter), /unlisted-synthetic/);
  assert.throws(() => context.open({ ...options, url: options.url.replace('bundle-measurement.invalid', 'sodc-web-production.firebaseapp.com') }, () => {}), /unlisted-synthetic/);
});
test('shared fixture defaults still refuse the mobile GAPI loader', async () => {
  const result = await (await transport(dataset, {}))('https://apis.google.com/js/api.js?onload=__iframefcb123', 'GET');
  assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 1);
});
for (const [name, url, method] of [
  ['wrong callback', 'https://apis.google.com/js/api.js?onload=not_the_sdk_callback', 'GET'],
  ['extra query', 'https://apis.google.com/js/api.js?onload=__iframefcb123&other=1', 'GET'],
  ['duplicate callback', 'https://apis.google.com/js/api.js?onload=__iframefcb123&onload=__iframefcb124', 'GET'],
  ['oversized callback number', 'https://apis.google.com/js/api.js?onload=__iframefcb1000000', 'GET'],
  ['callback path injection', 'https://apis.google.com/js/api.js?onload=__iframefcb123.someCall', 'GET'],
  ['lookalike origin', 'https://apis.google.com.invalid/js/api.js?onload=__iframefcb123', 'GET'],
  ['different path', 'https://apis.google.com/js/other.js?onload=__iframefcb123', 'GET'],
  ['insecure origin', 'http://apis.google.com/js/api.js?onload=__iframefcb123', 'GET'],
  ['nonstandard port', 'https://apis.google.com:444/js/api.js?onload=__iframefcb123', 'GET'],
  ['wrong method', 'https://apis.google.com/js/api.js?onload=__iframefcb123', 'POST'],
]) test(`mobile Auth loader ${name} remains blocked without forwarding`, async () => {
  const result = await (await transport())(url, method);
  assert.equal(result.forwarded, 0); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 1);
  assert.equal(result.ledger.blocked.length, 1);
});
test('offline iframe mode cannot be enabled for another role/deployment/journey', async () => {
  for (const options of [{ administrator: true }, { administrator: false, deployment: 'recovery' },
    { administrator: false, journey: 'admin' }, { administrator: false, journey: 'public' }]) {
    let initialized = false;
    await assert.rejects(installSyntheticTransport({ addInitScript: async () => { initialized = true; } }, 'http://127.0.0.1:1234',
      { synthetic: [], blocked: [] }, { offlineAuthIframe: true, ...options }), /unlisted-synthetic-auth-iframe-profile/);
    assert.equal(initialized, false);
  }
});
