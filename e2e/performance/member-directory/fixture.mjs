import { Buffer } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { setTimeout, clearTimeout } from 'node:timers';
import { URL } from 'node:url';
import { fixture as baseIdentity, user, installSyntheticTransport } from '../startup/fixture.mjs';
import { scenarioDefinitions } from '../../../scripts/performance/member-directory-model.mjs';

export const memberFields = Object.freeze(['id', 'firstName', 'lastName', 'membershipStatus', 'rank', 'sharesContactInfo', 'email', 'mobileNumber']);
export const callablePrefix = '/bundle-measurement/europe-west2/';
export const pageSize = 25;
const firstNames = ['Alex', 'Amelia', 'Ben', 'Charlotte', 'Daniel', 'Eleanor', 'George', 'Harriet', 'Isaac', 'Jasmine'];
const surnames = ['Ashford', 'Bennett', 'Clarke', 'Davies', 'Evans', 'Fletcher', 'Grant', 'Hughes', 'Irving', 'Jones'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const exactKeys = (object, names) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).sort().join(',') === [...names].sort().join(',');
const canonicalArgs = args => JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b))));
const failure = (code, status = 400) => Object.assign(new Error(code), { code, status });
const compareMembers = (a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName);
const fullName = member => `${member.firstName} ${member.lastName}`.trim();
export function filterMembers(members, query = '') {
  const text = query.trim().toLowerCase();
  return [...members].filter(member => !text || member.firstName.toLowerCase().includes(text) || member.lastName.toLowerCase().includes(text) || (member.email?.toLowerCase().includes(text) ?? false)).sort(compareMembers);
}

/** Already-projected invented DTOs; no simulated Auth lookup or backend latency. */
export function createDataset(scenario, referenceMs) {
  const definition = scenarioDefinitions[scenario];
  if (!definition || !Number.isSafeInteger(referenceMs) || !Number.isFinite(new Date(referenceMs).getTime())) throw failure('INVALID_DIRECTORY_DATASET');
  const members = Array.from({ length: definition.members }, (_, index) => {
    const suffix = String(index + 1).padStart(4, '0'), sharesContactInfo = index % 4 < 2;
    return { id: `synthetic-directory-member-${suffix}`, firstName: `${firstNames[index % firstNames.length]} ${suffix}`,
      lastName: index % 10 === 0 ? 'Needle' : surnames[(index * 7) % surnames.length],
      membershipStatus: ['REGULAR', 'RETIRED', 'RESERVE', 'INDUSTRY', 'CIVIL_SERVICE'][index % 5],
      rank: index % 3 ? ['Squadron Leader', 'Wing Commander', 'Flight Lieutenant'][index % 3] : null,
      sharesContactInfo, email: sharesContactInfo ? `member-${suffix}@example.invalid` : null,
      mobileNumber: sharesContactInfo && index % 2 === 0 ? `+44 7700 90${suffix}` : null };
  });
  const ordered = filterMembers(members), ids = rows => rows.map(member => member.id);
  const shared = ordered.find(member => member.sharesContactInfo && member.mobileNumber), privateMember = ordered.find(member => !member.sharesContactInfo);
  const nameQuery = ' nEeDlE ', emailQuery = shared.email.toUpperCase();
  const privateIndex = members.findIndex(member => member.id === privateMember.id) + 1;
  const noMatchQuery = `member-${String(privateIndex).padStart(4, '0')}@example.invalid`;
  const search = query => ({ query, ids: ids(filterMembers(members, query)), pageIds: ids(filterMembers(members, query).slice(0, pageSize)) });
  const group = { id: baseIdentity.groupId, name: 'Synthetic directory members', description: 'Invented ordinary members', membershipStatuses: ['REGULAR'], subscribable: false };
  const section = { id: baseIdentity.sectionId, name: 'Synthetic member directory', type: 'MEMBERS',
    description: 'Invented local directory measurement; no real member data.', isOpenForRegistration: false, allowedUserGroups: [],
    purposeLinks: [{ purposes: ['ACCESS', 'MEMBER'], userGroup: group }] };
  const identity = { uid: baseIdentity.uid, email: baseIdentity.email, apiKey: baseIdentity.apiKey, projectId: baseIdentity.projectId,
    sectionId: section.id, sectionName: section.name };
  const expected = { pageSize, count: members.length, orderedMemberIds: ids(ordered), firstPageIds: ids(ordered.slice(0, pageSize)), page2Ids: ids(ordered.slice(pageSize, pageSize * 2)),
    nameSearch: search(nameQuery), emailSearch: search(emailQuery), noMatch: { query: noMatchQuery, ids: [], pageIds: [] },
    sharedMember: { id: shared.id, fullName: fullName(shared), email: shared.email, mobileNumber: shared.mobileNumber },
    privateMember: { id: privateMember.id, fullName: fullName(privateMember) }, privateIds: ids(members.filter(member => !member.sharesContactInfo)),
    displayNameToId: Object.fromEntries(members.map(member => [fullName(member), member.id])),
    pagePrivacyCounts: Object.fromEntries(Array.from({ length: Math.ceil(members.length / pageSize) }, (_, page) => [page + 1,
      ordered.slice(page * pageSize, (page + 1) * pageSize).filter(member => !member.sharesContactInfo).length])) };
  return { scenario, referenceMs, definition, identity, section, sections: [section], group, members, expected,
    role: { administrator: false, canModerate: false },
    privacyModel: { returnedRows: members.length, allReturnedRowsAuthVerified: true, shared: members.filter(member => member.sharesContactInfo).length,
      private: expected.privateIds.length, contactWithholding: 'Both contact fields are null in every private DTO; raw profile review, Auth and membership-source records are not sent.',
      limit: 'Invented projected DTOs model transfer and UI only; no authorization, merge, review-age or Auth verification execution is timed.' } };
}

function prepare(dataset, compression) {
  if (!['gzip', 'identity'].includes(compression) || !scenarioDefinitions[dataset.scenario]) throw failure('INVALID_DIRECTORY_ENCODING');
  const responses = new Map(), sectionId = dataset.identity.sectionId;
  const add = (operation, args, data) => {
    const json = Buffer.from(JSON.stringify({ data })), encoded = compression === 'gzip' ? gzipSync(json, { level: 9 }) : json;
    responses.set(`${operation}:${canonicalArgs(args)}`, { operation, args, encoded, jsonBytes: json.length, encodedBodyBytes: encoded.length,
      contentEncoding: compression, jsonSha256: hash(json), encodedSha256: hash(encoded) });
  };
  const metadata = { section: dataset.section, hasAccess: true, canModerate: false };
  add('getSectionForUser', { sectionId }, metadata);
  add('getSectionForUser', { sectionId, content: 'SECTION' }, { ...metadata, content: { kind: 'MEMBERS', status: 'ready', members: dataset.members } });
  add('getSectionMembersMerged', { sectionId }, { members: dataset.members });
  return responses;
}
function resolve(responses, pathname, body) {
  const operation = pathname.startsWith(callablePrefix) ? pathname.slice(callablePrefix.length) : '';
  if (!['getSectionForUser', 'getSectionMembersMerged'].includes(operation)) throw failure('UNLISTED_CALLABLE_ENDPOINT', 404);
  if (!exactKeys(body, ['data']) || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw failure('INVALID_CALLABLE_ENVELOPE');
  const response = responses.get(`${operation}:${canonicalArgs(body.data)}`);
  if (!response) throw failure('UNLISTED_CALLABLE_ARGUMENTS');
  return response;
}
async function boundedBody(request) {
  return new Promise((accept, reject) => {
    const pieces = []; let size = 0, done = false;
    const finish = (error, bytes) => {
      if (done) return;
      done = true; clearTimeout(timer); request.removeListener('data', data); request.removeListener('end', end);
      request.removeListener('error', broken); request.removeListener('aborted', broken);
      if (error) { request.resume(); reject(error); } else accept(bytes);
    };
    const data = piece => { size += piece.length; if (size > 16384) finish(failure('CALLABLE_BODY_TOO_LARGE', 413)); else pieces.push(Buffer.from(piece)); };
    const end = () => finish(null, Buffer.concat(pieces)), broken = () => finish(failure('CALLABLE_BODY_INTERRUPTED'));
    const timer = setTimeout(() => finish(failure('CALLABLE_BODY_TIMEOUT', 408)), 5000); timer.unref();
    request.on('data', data); request.once('end', end); request.once('error', broken); request.once('aborted', broken);
  });
}
/** Real loopback HTTP bytes; all replies are serialized/compressed before navigation. */
export function createCallableResponseHandler({ dataset, ledger, compression = 'identity' }) {
  ledger.calls ??= []; ledger.blocked ??= [];
  const responses = prepare(dataset, compression); let sequence = 0;
  const catalog = { compression, preSerialized: true, responses: [...responses.values()].map(({ operation, args, jsonBytes, encodedBodyBytes, contentEncoding, jsonSha256, encodedSha256 }) =>
    ({ operation, args, jsonBytes, encodedBodyBytes, contentEncoding, jsonSha256, encodedSha256 })),
    limits: ['Precomputed invented directory DTOs; no real Firebase, SQL, Auth, access or rate-limit execution.', 'Native loopback HTTP/1.1 bodies; no production TLS/CDN/HTTP2/CORS model.'] };
  async function handle(request, response) {
    const rawPath = request.url ?? '';
    if (['GET', 'HEAD'].includes(request.method) && !rawPath.startsWith(callablePrefix)) return false;
    const requestId = ++sequence, receivedNodeEpochMs = Date.now();
    try {
      if (sequence > 64) throw failure('CALLABLE_REQUEST_LIMIT', 429);
      if (request.method !== 'POST') throw failure('CALLABLE_POST_REQUIRED', 405);
      if (!rawPath.startsWith('/') || rawPath.startsWith('//')) throw failure('INVALID_CALLABLE_PATH');
      const url = new URL(rawPath, 'http://127.0.0.1');
      if (url.search || url.hash || url.pathname !== rawPath) throw failure('EXACT_CALLABLE_PATH_REQUIRED');
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) throw failure('CALLABLE_JSON_TYPE_REQUIRED', 415);
      if (compression === 'gzip' && !/\bgzip\b/i.test(request.headers['accept-encoding'] ?? '')) throw failure('GZIP_CAPABILITY_REQUIRED', 406);
      const bytes = await boundedBody(request); let body;
      try { body = JSON.parse(bytes.toString('utf8')); } catch { throw failure('MALFORMED_CALLABLE_JSON'); }
      const prepared = resolve(responses, url.pathname, body);
      const row = { requestId, method: 'POST', path: url.pathname, operation: prepared.operation, ...prepared.args, status: 200,
        jsonBytes: prepared.jsonBytes, encodedBodyBytes: prepared.encodedBodyBytes, contentEncoding: compression,
        jsonSha256: prepared.jsonSha256, encodedSha256: prepared.encodedSha256, requestBodyBytes: bytes.length, receivedNodeEpochMs, sentNodeEpochMs: Date.now(), finished: false };
      ledger.calls.push(row);
      response.once('finish', () => { row.finished = true; row.finishedNodeEpochMs = Date.now(); });
      response.once('close', () => { if (!row.finished) row.closedBeforeFinish = true; });
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': prepared.encodedBodyBytes,
        ...(compression === 'gzip' ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}) });
      response.end(prepared.encoded);
    } catch (error) {
      const reason = /^[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'CALLABLE_ADAPTER_FAILURE';
      const status = Number.isInteger(error?.status) ? error.status : 400;
      ledger.blocked.push({ requestId, method: request.method, status, reason, receivedNodeEpochMs });
      const bytes = Buffer.from(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: reason } }));
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': bytes.length }); response.end(bytes);
    }
    return true;
  }
  return { handle, catalog };
}

/** Synthetic bootstrap only; every callable must reach the exact native local POST. */
export async function installMemberDirectoryTransport(context, origin, ledger, dataset) {
  const local = new URL(origin);
  if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || !local.port || local.pathname !== '/' || local.search || local.hash || local.username || local.password) throw failure('INVALID_LOCAL_ORIGIN');
  ledger.synthetic ??= []; ledger.calls ??= []; ledger.blocked ??= [];
  await installSyntheticTransport(context, origin, ledger, { journey: 'member', deployment: 'measurement', administrator: false, offlineAuthIframe: true, observeReadiness: false });
  const connector = `projects/${baseIdentity.projectId}/locations/europe-west2/services/sodc-web-service/connectors/api`;
  const links = [{ purposes: ['ACCESS', 'MEMBER'], section: Object.fromEntries(['id', 'name', 'type', 'description'].map(field => [field, dataset.section[field]])) }];
  const queries = {
    GetCurrentUser: { user },
    GetSectionsForUser: { user: { id: baseIdentity.uid, membershipStatus: 'REGULAR', userGroups: [{ userGroup: { ...dataset.group, purposeLinks: links } }] }, allUserGroups: [] },
    GetUserAccessGroups: { user: { id: baseIdentity.uid, userGroups: [{ userGroup: dataset.group }] } },
    GetSectionAnnouncementOptOut: { sectionAnnouncementOptOut: null },
  };
  const serialized = Object.fromEntries(Object.entries(queries).map(([operation, data]) => {
    const body = JSON.stringify({ data }); return [operation, { body, fixtureJsonBytes: Buffer.byteLength(body), fixtureGzip9BytesEstimate: gzipSync(body, { level: 9 }).length }];
  }));
  const responses = prepare(dataset, 'identity');
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === 'POST') {
      try {
        if (url.search || url.hash || url.username || url.password) throw failure('EXACT_CALLABLE_PATH_REQUIRED');
        resolve(responses, url.pathname, request.postDataJSON()); await route.continue();
      } catch (error) { ledger.blocked.push({ method: 'POST', reason: /^[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'MALFORMED_CALLABLE_JSON' }); await route.abort('blockedbyclient'); }
      return;
    }
    if (url.hostname.endsWith('.cloudfunctions.net') || url.origin === origin && url.pathname.startsWith(callablePrefix)) {
      ledger.blocked.push({ method: request.method(), reason: 'CALLABLE_REQUIRES_NATIVE_LOOPBACK_POST' }); await route.abort('blockedbyclient'); return;
    }
    if (url.hostname !== 'firebasedataconnect.googleapis.com') { await route.fallback(); return; }
    const row = { method: request.method(), operation: null };
    try {
      if (request.method() !== 'POST' || url.origin !== 'https://firebasedataconnect.googleapis.com' || url.username || url.password || url.hash || url.port ||
        url.pathname !== `/v1/${connector}:executeQuery` || !([...url.searchParams.keys()].length === 0 || [...url.searchParams.keys()].length === 1 && url.searchParams.get('key') === baseIdentity.apiKey)) throw failure('UNLISTED_QUERY_ENDPOINT');
      const body = request.postDataJSON(); row.operation = body?.operationName;
      if ((!exactKeys(body, ['name', 'operationName']) && !exactKeys(body, ['name', 'operationName', 'variables'])) || body.name !== connector || !Object.hasOwn(queries, row.operation)) throw failure('UNLISTED_QUERY_ENVELOPE');
      const args = body.variables === undefined ? {} : body.variables;
      const expected = row.operation === 'GetSectionAnnouncementOptOut' ? { sectionId: dataset.identity.sectionId } : {};
      if (!args || typeof args !== 'object' || Array.isArray(args) || canonicalArgs(args) !== canonicalArgs(expected)) throw failure('UNLISTED_QUERY_ARGUMENTS');
      const reply = serialized[row.operation]; ledger.synthetic.push({ ...row, fixtureJsonBytes: reply.fixtureJsonBytes, fixtureGzip9BytesEstimate: reply.fixtureGzip9BytesEstimate });
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: reply.body });
    } catch (error) { ledger.blocked.push({ ...row, reason: /^[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'MALFORMED_QUERY_JSON' }); await route.abort('blockedbyclient'); }
  });
  return { identity: dataset.identity, expected: dataset.expected };
}
