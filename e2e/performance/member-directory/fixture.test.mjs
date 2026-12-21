import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { memberFields, pageSize, callablePrefix, createDataset, filterMembers, createCallableResponseHandler, installMemberDirectoryTransport } from './fixture.mjs';

const reference = Date.UTC(2026, 11, 21, 12), origin = 'http://127.0.0.1:1234';
const dataset = createDataset('small', reference), sectionId = dataset.identity.sectionId;
function harness({ data = dataset, compression = 'gzip' } = {}) {
  const ledger = { calls: [], blocked: [] }, adapter = createCallableResponseHandler({ dataset: data, ledger, compression });
  return { catalog: adapter.catalog, request: async (operation = 'getSectionForUser', args = { sectionId, content: 'SECTION' }, options = {}) => {
    const req = Readable.from([options.bytes ?? Buffer.from(JSON.stringify({ data: args }))]);
    req.method = options.method ?? 'POST'; req.url = options.path ?? callablePrefix + operation;
    req.headers = { 'content-type': 'application/json; charset=utf-8', 'accept-encoding': 'gzip, deflate', ...options.headers };
    const res = new EventEmitter(); res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
    res.end = body => { res.body = body; res.emit('finish'); };
    const handled = await adapter.handle(req, res); return { handled, ...res, ledger };
  } };
}
const decode = response => JSON.parse((response.headers['content-encoding'] === 'gzip' ? gunzipSync(response.body) : response.body).toString());

test('fixture field and page-size contracts match the actual server DTO and client constant', () => {
  const server = readFileSync(new URL('../../../functions/src/sections.ts', import.meta.url), 'utf8');
  const contract = /export interface SectionMemberResponse \{([\s\S]*?)\n\}/.exec(server)[1];
  assert.deepEqual([...contract.matchAll(/^\s*(\w+):/gm)].map(match => match[1]), [...memberFields]);
  const client = readFileSync(new URL('../../../src/constants/index.ts', import.meta.url), 'utf8');
  assert.equal(Number(/export const ITEMS_PER_PAGE = (\d+)/.exec(client)[1]), pageSize);
});

for (const [scenario, size] of [['small', 50], ['medium', 250], ['large', 1000]]) test(`${scenario} represents ${size} returned DTOs with exact privacy fields and independent page/search oracles`, () => {
  const data = createDataset(scenario, reference);
  assert.deepEqual(data, createDataset(scenario, reference)); assert.equal(data.members.length, size);
  assert.equal(new Set(data.members.map(member => member.id)).size, size);
  assert.equal(Object.keys(data.expected.displayNameToId).length, size);
  assert.equal(pageSize, 25); assert.equal(data.expected.firstPageIds.length, 25); assert.equal(data.expected.page2Ids.length, 25);
  assert.deepEqual(data.role, { administrator: false, canModerate: false }); assert.equal(data.section.type, 'MEMBERS');
  assert.deepEqual(data.section.purposeLinks[0].purposes, ['ACCESS', 'MEMBER']);
  for (const member of data.members) {
    assert.deepEqual(Object.keys(member), [...memberFields]);
    if (!member.sharesContactInfo) { assert.equal(member.email, null); assert.equal(member.mobileNumber, null); }
    else assert.match(member.email, /@example\.invalid$/);
  }
  const sorted = [...data.members].sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
  assert.deepEqual(data.expected.orderedMemberIds, sorted.map(member => member.id));
  assert.deepEqual(data.expected.page2Ids, sorted.slice(25, 50).map(member => member.id));
  assert.equal(data.expected.nameSearch.ids.length, size / 10);
  assert.deepEqual(data.expected.emailSearch.ids, [data.expected.sharedMember.id]);
  assert.deepEqual(filterMembers(data.members, data.expected.noMatch.query), []);
  const leakedPrivate = data.members.map(member => member.id === data.expected.privateMember.id ? { ...member, email: data.expected.noMatch.query } : member);
  assert.deepEqual(filterMembers(leakedPrivate, data.expected.noMatch.query).map(member => member.id), [data.expected.privateMember.id]);
  assert.ok(!JSON.stringify(data.members).includes(data.expected.noMatch.query));
  assert.equal(data.privacyModel.private, data.expected.privateIds.length);
  assert.equal(data.privacyModel.shared + data.privacyModel.private, size);
});
test('filtering matches source name/email substring behavior, trims/folds case, excludes rank and mobile, and does not mutate', () => {
  const row = dataset.members[0], rows = [
    { ...row, id: 'a', firstName: 'Alice', lastName: 'Jones', email: 'target@example.invalid', rank: 'secret-rank', mobileNumber: 'secret-mobile' },
    { ...row, id: 'b', firstName: 'Target', lastName: 'Anderson', email: null },
    { ...row, id: 'c', firstName: 'Charlie', lastName: 'Target', email: null },
  ];
  assert.deepEqual(filterMembers(rows, ' TaRgEt ').map(member => member.id), ['b', 'a', 'c']);
  assert.deepEqual(rows.map(member => member.id), ['a', 'b', 'c']);
  assert.deepEqual(filterMembers(rows, 'secret-rank'), []); assert.deepEqual(filterMembers(rows, 'secret-mobile'), []);
});
for (const input of [['unknown', reference], ['small'], ['small', NaN], ['small', Infinity]]) test(`invalid dataset input ${JSON.stringify(input)} fails`, () => {
  assert.throws(() => createDataset(...input), /INVALID_DIRECTORY_DATASET/);
});
for (const compression of ['gzip', 'identity']) test(`${compression} bundle and Refresh use real byte buffers with exact body-size accounting`, async () => {
  const { request, catalog } = harness({ compression }), bundle = await request();
  assert.equal(bundle.handled, true); assert.equal(bundle.status, 200);
  assert.deepEqual(decode(bundle), { data: { section: dataset.section, hasAccess: true, canModerate: false,
    content: { kind: 'MEMBERS', status: 'ready', members: dataset.members } } });
  const row = bundle.ledger.calls[0], json = Buffer.from(JSON.stringify(decode(bundle)));
  assert.equal(row.jsonBytes, json.length); assert.equal(row.encodedBodyBytes, bundle.body.length);
  assert.equal(row.encodedBodyBytes, compression === 'gzip' ? gzipSync(json, { level: 9 }).length : json.length);
  assert.equal(Number(bundle.headers['content-length']), bundle.body.length); assert.equal(row.finished, true);
  assert.ok(row.finishedNodeEpochMs >= row.sentNodeEpochMs); assert.equal(bundle.headers['cache-control'], 'no-store');
  assert.equal(bundle.headers.location, undefined); assert.equal(catalog.preSerialized, true);
  assert.deepEqual(decode(await request('getSectionMembersMerged', { sectionId })), { data: { members: dataset.members } });
  assert.ok(!JSON.stringify(catalog).includes('firstName'));
});
test('serialization and compression precede timed handling, without withholding only in the DOM', async () => {
  const data = createDataset('small', reference), { request } = harness({ data });
  data.members[0].firstName = 'MUTATED_AFTER_PREPARATION';
  const members = decode(await request()).data.content.members;
  assert.ok(!members.some(member => member.firstName === 'MUTATED_AFTER_PREPARATION'));
  for (const member of members.filter(member => !member.sharesContactInfo)) {
    assert.equal(member.email, null); assert.equal(member.mobileNumber, null);
  }
});
for (const [name, operation, args, options, status, reason] of [
  ['write endpoint', 'subscribeToUserGroup', { sectionId }, {}, 404, 'UNLISTED_CALLABLE_ENDPOINT'],
  ['wrong section', 'getSectionMembersMerged', { sectionId: 'different' }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['extra arguments', 'getSectionMembersMerged', { sectionId, limit: 25 }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['EVENT content', 'getSectionForUser', { sectionId, content: 'EVENT', eventId: 'different' }, {}, 400, 'UNLISTED_CALLABLE_ARGUMENTS'],
  ['wrong method', 'getSectionMembersMerged', { sectionId }, { method: 'GET' }, 405, 'CALLABLE_POST_REQUIRED'],
  ['query suffix', 'getSectionMembersMerged', { sectionId }, { path: `${callablePrefix}getSectionMembersMerged?x=1` }, 400, 'EXACT_CALLABLE_PATH_REQUIRED'],
  ['dot path', 'getSectionMembersMerged', { sectionId }, { path: `${callablePrefix}../getSectionMembersMerged` }, 400, 'EXACT_CALLABLE_PATH_REQUIRED'],
  ['wrong type', 'getSectionMembersMerged', { sectionId }, { headers: { 'content-type': 'text/plain' } }, 415, 'CALLABLE_JSON_TYPE_REQUIRED'],
  ['missing gzip', 'getSectionMembersMerged', { sectionId }, { headers: { 'accept-encoding': 'identity' } }, 406, 'GZIP_CAPABILITY_REQUIRED'],
  ['malformed JSON', 'getSectionMembersMerged', {}, { bytes: Buffer.from('PRIVATE_REQUEST_MARKER') }, 400, 'MALFORMED_CALLABLE_JSON'],
  ['extra envelope', 'getSectionMembersMerged', {}, { bytes: Buffer.from(JSON.stringify({ data: { sectionId }, extra: true })) }, 400, 'INVALID_CALLABLE_ENVELOPE'],
  ['large body', 'getSectionMembersMerged', {}, { bytes: Buffer.alloc(16385, 32) }, 413, 'CALLABLE_BODY_TOO_LARGE'],
]) test(`native server rejects ${name} with fixed metadata and zero successful calls`, async () => {
  const result = await harness().request(operation, args, options);
  assert.equal(result.status, status); assert.equal(result.ledger.calls.length, 0); assert.equal(result.ledger.blocked[0].reason, reason);
  assert.ok(!JSON.stringify(result.ledger).includes('PRIVATE_REQUEST_MARKER')); assert.equal(result.headers.location, undefined);
});

async function transport() {
  const handlers = [], initialized = [], ledger = { synthetic: [], calls: [], blocked: [] };
  const context = { route: async (_glob, handler) => { handlers.unshift(handler); },
    addInitScript: async (_fn, args) => { initialized.push(args); }, routeWebSocket: async () => {} };
  await installMemberDirectoryTransport(context, origin, ledger, dataset);
  return async (url, method = 'POST', data = { data: { sectionId } }, malformed = false) => {
    const result = { continued: 0, fulfilled: 0, aborted: 0 };
    const run = index => handlers[index]({ request: () => ({ url: () => url, method: () => method,
      postDataJSON: () => { if (malformed) throw new Error('PRIVATE_REQUEST_MARKER'); return data; } }),
    continue: async () => { result.continued++; }, fulfill: async response => { result.fulfilled++; result.response = response; },
    abort: async () => { result.aborted++; }, fallback: () => run(index + 1) });
    await run(0); return { ...result, ledger, initialized };
  };
}
const connector = 'projects/bundle-measurement/locations/europe-west2/services/sodc-web-service/connectors/api';
const queryUrl = `https://firebasedataconnect.googleapis.com/v1/${connector}:executeQuery?key=bundle-measurement-public-placeholder`;
const query = (operationName, variables) => ({ name: connector, operationName, ...(variables === undefined ? {} : { variables }) });
test('native callable routing never fulfills and ordinary Auth claims omit administrator authority', async () => {
  const result = await (await transport())(`${origin}${callablePrefix}getSectionMembersMerged`);
  assert.equal(result.continued, 1); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 0);
  const seed = result.initialized.find(value => value.seed).seed;
  assert.equal(JSON.parse(Buffer.from(seed.stsTokenManager.accessToken.split('.')[1], 'base64url').toString()).admin, false);
  assert.equal(result.ledger.calls.length, 0);
});
test('bootstrap exposes only the MEMBERS section, with no event or moderation purpose', async () => {
  const result = await (await transport())(queryUrl, 'POST', query('GetSectionsForUser'));
  assert.equal(result.continued, 0); assert.equal(result.fulfilled, 1); assert.equal(result.aborted, 0);
  const body = JSON.parse(result.response.body), links = body.data.user.userGroups[0].userGroup.purposeLinks;
  assert.equal(links.length, 1); assert.equal(links[0].section.type, 'MEMBERS'); assert.deepEqual(links[0].purposes, ['ACCESS', 'MEMBER']);
});
for (const [name, url, method, data, malformed] of [
  ['remote callable', 'https://europe-west2-bundle-measurement.cloudfunctions.net/getSectionMembersMerged', 'POST'],
  ['native write', `${origin}${callablePrefix}subscribeToUserGroup`, 'POST'],
  ['local extra args', `${origin}${callablePrefix}getSectionMembersMerged`, 'POST', { data: { sectionId, query: 'anything' } }],
  ['native GET', `${origin}${callablePrefix}getSectionMembersMerged`, 'GET'],
  ['malformed callable', `${origin}${callablePrefix}getSectionMembersMerged`, 'POST', undefined, true],
  ['unknown query', queryUrl, 'POST', query('ServiceListUsers')],
  ['admin query', queryUrl, 'POST', query('GetSectionMembers', { sectionId })],
  ['query extra variables', queryUrl, 'POST', query('GetCurrentUser', { id: 'different' })],
  ['mutation', queryUrl.replace(':executeQuery', ':executeMutation'), 'POST', query('UpdateUser')],
  ['lookalike endpoint', queryUrl.replace('.googleapis.com', '.googleapis.com.invalid'), 'POST', query('GetCurrentUser')],
  ['unknown remote', 'https://unlisted.invalid/service', 'GET'],
]) test(`browser blocks ${name}, retaining no request contents or real-network fallback`, async () => {
  const result = await (await transport())(url, method, data, malformed);
  assert.equal(result.continued, 0); assert.equal(result.fulfilled, 0); assert.equal(result.aborted, 1);
  assert.equal(result.ledger.blocked.length, 1); assert.ok(!JSON.stringify(result.ledger).includes('PRIVATE_REQUEST_MARKER'));
});
