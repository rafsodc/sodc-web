import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { cardFields, callablePrefix, createDataset, createCallableResponseHandler, installHomeCardTransferTransport, projectHomeCards } from './fixture.mjs';

const reference = Date.UTC(2026, 11, 21, 12), origin = 'http://127.0.0.1:1234';
const dataset = createDataset('small', reference);
const sectionId = dataset.identity.sectionId, eventId = dataset.identity.eventId;
function harness({ variant = 'baseline', compression = 'gzip', data = dataset } = {}) {
  const ledger = { calls: [], blocked: [] }, adapter = createCallableResponseHandler({ dataset: data, variant, compression, ledger });
  const request = async (operation, args, options = {}) => {
    const bytes = options.bytes ?? Buffer.from(JSON.stringify({ data: args }));
    const req = Readable.from([bytes]);
    req.method = options.method ?? 'POST'; req.url = options.path ?? `${callablePrefix}${operation}`;
    req.headers = { 'content-type': 'application/json', 'accept-encoding': 'gzip, deflate', ...options.headers };
    const res = new EventEmitter();
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
    res.end = body => { res.body = body; res.emit('finish'); };
    const handled = await adapter.handle(req, res);
    return { handled, ...res, ledger, catalog: adapter.catalog };
  };
  return { request, ledger, catalog: adapter.catalog };
}
const decoded = response => JSON.parse((response.headers['content-encoding'] === 'gzip' ? gunzipSync(response.body) : response.body).toString());

test('the distinct Home projection has exactly six fields and preserves ongoing events, boundary equality and stable ties', () => {
  const rows = dataset.eventsBySection[sectionId];
  const projected = projectHomeCards(rows, reference);
  assert.deepEqual(projected.map(row => row.id), dataset.expected.upcomingEventIds);
  assert.ok(projected.some(row => Date.parse(row.startDateTime) < reference));
  for (const row of projected) assert.deepEqual(Object.keys(row), [...cardFields]);
  const first = rows[0], equalStart = new Date(reference).toISOString();
  const edge = [
    { ...first, id: 'expired', startDateTime: equalStart, endDateTime: new Date(reference - 1).toISOString() },
    { ...first, id: 'first-tie', startDateTime: equalStart, endDateTime: equalStart },
    { ...first, id: 'second-tie', startDateTime: equalStart, endDateTime: new Date(reference + 1).toISOString() },
  ];
  assert.deepEqual(projectHomeCards(edge, reference).map(row => row.id), ['first-tie', 'second-tie']);
  assert.deepEqual(edge.map(row => row.id), ['expired', 'first-tie', 'second-tie']);
  assert.throws(() => projectHomeCards([{ ...first, endDateTime: 'invalid' }], reference), /INVALID_CARD_EVENT/);
});
for (const compression of ['gzip', 'identity']) test(`${compression} native replies exactly match bytes, envelope and completed server ledger`, async () => {
  const { request, catalog } = harness({ compression });
  const result = await request('getSectionEventsForUser', { sectionId });
  assert.equal(result.handled, true); assert.equal(result.status, 200);
  assert.deepEqual(decoded(result), { data: { events: dataset.eventsBySection[sectionId] } });
  const row = result.ledger.calls[0], json = Buffer.from(JSON.stringify(decoded(result)));
  assert.equal(row.method, 'POST'); assert.equal(row.path, `${callablePrefix}getSectionEventsForUser`);
  assert.equal(row.jsonBytes, json.length); assert.equal(row.encodedBodyBytes, result.body.length);
  assert.equal(Number(result.headers['content-length']), result.body.length);
  assert.equal(row.encodedBodyBytes, compression === 'gzip' ? gzipSync(json, { level: 9 }).length : json.length);
  assert.equal(row.contentEncoding, compression); assert.equal(row.finished, true);
  assert.ok(row.finishedNodeEpochMs >= row.receivedNodeEpochMs);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.headers.location, undefined); assert.equal(result.ledger.blocked.length, 0);
  assert.equal(catalog.preSerialized, true);
  assert.equal(catalog.homeResponses[0].jsonBytes, row.jsonBytes);
  assert.equal(catalog.homeResponses[0].encodedSha256, row.encodedSha256);
  assert.ok(!JSON.stringify(catalog).includes('details'));
});
test('candidate Home uses its own endpoint and keeps full Section/Event replies unchanged', async () => {
  const candidate = harness({ variant: 'candidate' }), baseline = harness();
  const home = await candidate.request('getHomeEventCardsForUser', { sectionId });
  assert.deepEqual(decoded(home).data.events, projectHomeCards(dataset.eventsBySection[sectionId], reference));
  assert.equal(home.ledger.calls[0].operation, 'getHomeEventCardsForUser');
  assert.ok(home.ledger.calls[0].jsonBytes < (await baseline.request('getSectionEventsForUser', { sectionId })).ledger.calls[0].jsonBytes);
  for (const [operation, args] of [
    ['getSectionForUser', { sectionId }], ['getSectionForUser', { sectionId, content: 'SECTION' }],
    ['getSectionForUser', { sectionId, content: 'EVENT', eventId }], ['getEventForUser', { eventId }],
  ]) assert.deepEqual(decoded(await candidate.request(operation, args)), decoded(await baseline.request(operation, args)));
  const bundle = decoded(await candidate.request('getSectionForUser', { sectionId, content: 'SECTION' })).data;
  assert.equal(bundle.canModerate, false); assert.deepEqual(bundle.content.events, dataset.eventsBySection[sectionId]);
});
test('all callable serialization and compression happen before request handling', async () => {
  const data = createDataset('small', reference), { request } = harness({ data });
  const originalTitle = data.eventDetailsById[eventId].title;
  data.eventDetailsById[eventId].title = 'MUTATED_AFTER_INSTALLATION';
  data.eventsBySection[sectionId][0].details = 'MUTATED_AFTER_INSTALLATION';
  assert.equal(decoded(await request('getEventForUser', { eventId })).data.event.title, originalTitle);
  assert.ok(!decoded(await request('getSectionEventsForUser', { sectionId })).data.events.some(row => row.details === 'MUTATED_AFTER_INSTALLATION'));
});
for (const [name, operation, args, options, status, reason] of [
  ['unknown endpoint', 'submitEventBooking', { sectionId }, {}, 404, 'UNLISTED_CALLABLE_ENDPOINT'],
  ['baseline candidate endpoint', 'getHomeEventCardsForUser', { sectionId }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['extra arguments', 'getSectionEventsForUser', { sectionId, limit: 1 }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['unknown ID', 'getSectionEventsForUser', { sectionId: eventId }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['cross-section event', 'getSectionForUser', { sectionId: dataset.sections[1].id, content: 'EVENT', eventId }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['wrong method', 'getSectionEventsForUser', { sectionId }, { method: 'GET' }, 405, 'CALLABLE_POST_REQUIRED'],
  ['query string', 'getSectionEventsForUser', { sectionId }, { path: `${callablePrefix}getSectionEventsForUser?x=1` }, 400, 'EXACT_CALLABLE_PATH_REQUIRED'],
  ['dot path', 'getSectionEventsForUser', { sectionId }, { path: `${callablePrefix}../getSectionEventsForUser` }, 400, 'EXACT_CALLABLE_PATH_REQUIRED'],
  ['JSON type', 'getSectionEventsForUser', { sectionId }, { headers: { 'content-type': 'text/plain' } }, 415, 'CALLABLE_JSON_TYPE_REQUIRED'],
  ['missing gzip', 'getSectionEventsForUser', { sectionId }, { headers: { 'accept-encoding': 'identity' } }, 406, 'GZIP_CAPABILITY_REQUIRED'],
  ['malformed body', 'getSectionEventsForUser', {}, { bytes: Buffer.from('PRIVATE_REQUEST_MARKER') }, 400, 'MALFORMED_CALLABLE_JSON'],
  ['extra envelope', 'getSectionEventsForUser', {}, { bytes: Buffer.from(JSON.stringify({ data: { sectionId }, extra: true })) }, 400, 'INVALID_CALLABLE_ENVELOPE'],
  ['oversized body', 'getSectionEventsForUser', {}, { bytes: Buffer.alloc(16385, 32) }, 413, 'CALLABLE_BODY_TOO_LARGE'],
]) test(`server blocks ${name} without recording request contents`, async () => {
  const result = await harness().request(operation, args, options);
  assert.equal(result.handled, true); assert.equal(result.status, status);
  assert.equal(result.ledger.calls.length, 0); assert.equal(result.ledger.blocked[0].reason, reason);
  assert.ok(!JSON.stringify(result.ledger).includes('PRIVATE_REQUEST_MARKER'));
  assert.equal(result.headers.location, undefined);
});
test('static GET/HEAD falls through; unexpected loopback writes do not', async () => {
  for (const method of ['GET', 'HEAD']) assert.equal((await harness().request('', {}, { method, path: '/app/assets/app.js' })).handled, false);
  assert.equal((await harness().request('', {}, { path: '/app/write' })).status, 404);
});

async function browserTransport(variant = 'baseline') {
  const handlers = [], initialized = [], ledger = { synthetic: [], calls: [], blocked: [] };
  const context = { route: async (_glob, handler) => { handlers.unshift(handler); },
    addInitScript: async (_fn, args) => { initialized.push(args); }, routeWebSocket: async () => {} };
  await installHomeCardTransferTransport(context, origin, ledger, dataset, { variant });
  return async (url, method = 'POST', data = { data: { sectionId } }, malformed = false) => {
    const result = { continued: 0, fulfilled: 0, aborted: 0 };
    const run = index => handlers[index]({ request: () => ({ url: () => url, method: () => method,
      postDataJSON: () => { if (malformed) throw new Error('PRIVATE_REQUEST_MARKER'); return data; } }),
    continue: async () => { result.continued++; }, fulfill: async () => { result.fulfilled++; },
    abort: async () => { result.aborted++; }, fallback: () => run(index + 1) });
    await run(0); return { ...result, ledger, initialized };
  };
}
test('browser allows exact native POST only and ordinary claims are preserved', async () => {
  const result = await (await browserTransport())(`${origin}${callablePrefix}getSectionEventsForUser`);
  assert.equal(result.continued, 1); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 0);
  const claims = JSON.parse(Buffer.from(result.initialized[0].seed.stsTokenManager.accessToken.split('.')[1], 'base64url').toString());
  assert.equal(claims.admin, false);
  assert.equal(result.ledger.calls.length, 0); // Native server, not the route fixture, must record the reply.
});
for (const [name, url, method, data, malformed] of [
  ['remote former callable', 'https://europe-west2-bundle-measurement.cloudfunctions.net/getSectionEventsForUser', 'POST'],
  ['local write', `${origin}${callablePrefix}submitEventBooking`, 'POST'],
  ['candidate endpoint on baseline', `${origin}${callablePrefix}getHomeEventCardsForUser`, 'POST'],
  ['query suffix', `${origin}${callablePrefix}getSectionEventsForUser?x=1`, 'POST'],
  ['wrong method', `${origin}${callablePrefix}getSectionEventsForUser`, 'GET'],
  ['malformed JSON', `${origin}${callablePrefix}getSectionEventsForUser`, 'POST', undefined, true],
  ['extra arguments', `${origin}${callablePrefix}getSectionEventsForUser`, 'POST', { data: { sectionId, limit: 1 } }],
  ['unknown remote', 'https://unlisted.invalid/service', 'GET'],
]) test(`browser blocks ${name} without fallback fulfillment or network continuation`, async () => {
  const result = await (await browserTransport())(url, method, data, malformed);
  assert.equal(result.continued, 0); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 1);
  assert.equal(result.ledger.blocked.length, 1);
  assert.ok(!JSON.stringify(result.ledger).includes('PRIVATE_REQUEST_MARKER'));
});
test('candidate native endpoint is allowed only with its exact declared arguments', async () => {
  const result = await (await browserTransport('candidate'))(`${origin}${callablePrefix}getHomeEventCardsForUser`);
  assert.equal(result.continued, 1); assert.equal(result.fulfilled, 0);
});
