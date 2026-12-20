import { Buffer } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { URL } from 'node:url';
import { setTimeout, clearTimeout } from 'node:timers';
import { installHomeHistoryTransport } from '../home-history/fixture.mjs';
export { createDataset } from '../home-history/fixture.mjs';

export const cardFields = Object.freeze(['id', 'title', 'location', 'guestOfHonour', 'startDateTime', 'endDateTime']);
export const callablePrefix = '/bundle-measurement/europe-west2/';
const operations = ['getSectionEventsForUser', 'getHomeEventCardsForUser', 'getSectionForUser', 'getEventForUser'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const key = (operation, args) => JSON.stringify([operation, Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b)))]);
const exactKeys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...names].sort().join(',');
const failure = (code, status = 400) => Object.assign(new Error(code), { code, status });

/** Hypothetical server projection only; not a deployed callable or SQL benchmark. */
export function projectHomeCards(events, referenceMs) {
  if (!Array.isArray(events) || !Number.isSafeInteger(referenceMs)) throw failure('INVALID_CARD_PROJECTION');
  for (const event of events) if (typeof event.id !== 'string' || typeof event.title !== 'string' ||
    !Number.isFinite(Date.parse(event.startDateTime)) || !Number.isFinite(Date.parse(event.endDateTime))) throw failure('INVALID_CARD_EVENT');
  return events.filter(event => Date.parse(event.endDateTime) >= referenceMs)
    .sort((a, b) => Date.parse(a.startDateTime) - Date.parse(b.startDateTime))
    .map(event => Object.fromEntries(cardFields.map(field => [field, event[field] ?? null])));
}

function prepare(dataset, variant, compression) {
  if (!['baseline', 'candidate'].includes(variant) || !['gzip', 'identity'].includes(compression)) throw failure('INVALID_TRANSFER_PROFILE');
  const responses = new Map();
  const add = (operation, args, data) => {
    const json = Buffer.from(JSON.stringify({ data })), encoded = compression === 'gzip' ? gzipSync(json, { level: 9 }) : json;
    responses.set(key(operation, args), { operation, args, json, encoded,
      jsonBytes: json.length, encodedBodyBytes: encoded.length, contentEncoding: compression,
      jsonSha256: hash(json), encodedSha256: hash(encoded) });
  };
  for (const section of dataset.sections) {
    const args = { sectionId: section.id }, metadata = { section, hasAccess: true, canModerate: false };
    add('getSectionEventsForUser', args, { events: dataset.eventsBySection[section.id] });
    if (variant === 'candidate') add('getHomeEventCardsForUser', args, { events: projectHomeCards(dataset.eventsBySection[section.id], dataset.referenceMs) });
    add('getSectionForUser', args, metadata);
    add('getSectionForUser', { ...args, content: 'SECTION' }, { ...metadata,
      content: { kind: 'EVENTS', status: 'ready', events: dataset.eventsBySection[section.id] } });
    for (const event of dataset.eventsBySection[section.id]) {
      add('getEventForUser', { eventId: event.id }, { event: dataset.eventDetailsById[event.id] });
      add('getSectionForUser', { ...args, content: 'EVENT', eventId: event.id }, { ...metadata,
        content: { kind: 'EVENT', status: 'ready', event: dataset.eventDetailsById[event.id] } });
    }
  }
  return responses;
}

function resolve(responses, pathname, body) {
  const operation = pathname.startsWith(callablePrefix) ? pathname.slice(callablePrefix.length) : '';
  if (!operations.includes(operation)) throw failure('UNLISTED_CALLABLE_ENDPOINT', 404);
  if (!exactKeys(body, ['data']) || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw failure('INVALID_CALLABLE_ENVELOPE');
  const response = responses.get(key(operation, body.data));
  if (!response) throw failure('UNLISTED_CALLABLE_ARGUMENTS');
  return response;
}

async function boundedBody(request) {
  return new Promise((accept, reject) => {
    const pieces = []; let size = 0, done = false;
    const finish = (error, body) => {
      if (done) return;
      done = true; clearTimeout(timer);
      request.removeListener('data', data); request.removeListener('end', end);
      request.removeListener('error', broken); request.removeListener('aborted', broken);
      if (error) { request.resume(); reject(error); } else accept(body);
    };
    const data = piece => {
      size += piece.length;
      if (size > 16384) finish(failure('CALLABLE_BODY_TOO_LARGE', 413));
      else pieces.push(Buffer.from(piece));
    };
    const end = () => finish(null, Buffer.concat(pieces));
    const broken = () => finish(failure('CALLABLE_BODY_INTERRUPTED'));
    const timer = setTimeout(() => finish(failure('CALLABLE_BODY_TIMEOUT', 408)), 5000);
    timer.unref();
    request.on('data', data); request.once('end', end); request.once('error', broken); request.once('aborted', broken);
  });
}

/** Native HTTP server adapter: no forwarding, redirects, remote services or writes. */
export function createCallableResponseHandler({ dataset, variant, ledger, compression = 'gzip' }) {
  ledger.calls ??= []; ledger.blocked ??= [];
  const responses = prepare(dataset, variant, compression);
  let sequence = 0;
  const catalog = { variant, compression, responseCount: responses.size, preSerialized: true,
    paths: [...new Set([...responses.values()].map(row => callablePrefix + row.operation))].sort(),
    homeResponses: [...responses.values()].filter(row => row.operation === (variant === 'candidate' ? 'getHomeEventCardsForUser' : 'getSectionEventsForUser'))
      .map(({ operation, args, jsonBytes, encodedBodyBytes, contentEncoding, jsonSha256, encodedSha256 }) =>
        ({ operation, ...args, jsonBytes, encodedBodyBytes, contentEncoding, jsonSha256, encodedSha256 })),
    limits: ['Precomputed invented replies; no actual Firebase/SQL execution, authorization or service latency.',
      'Loopback HTTP/1.1 gzip/identity body transfer; no production TLS, CDN or HTTP/2 model.',
      'Seven-template corpus compression is not representative of arbitrary event prose.'] };
  async function handle(request, response) {
    const rawPath = request.url ?? '';
    const isApi = rawPath.startsWith(callablePrefix);
    if (['GET', 'HEAD'].includes(request.method) && !isApi) return false;
    const requestId = ++sequence, receivedNodeEpochMs = Date.now();
    try {
      if (sequence > 128) throw failure('CALLABLE_REQUEST_LIMIT', 429);
      if (request.method !== 'POST') throw failure('CALLABLE_POST_REQUIRED', 405);
      if (!rawPath.startsWith('/') || rawPath.startsWith('//')) throw failure('INVALID_CALLABLE_PATH');
      const url = new URL(rawPath, 'http://127.0.0.1');
      if (url.search || url.hash || url.pathname !== rawPath) throw failure('EXACT_CALLABLE_PATH_REQUIRED');
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) throw failure('CALLABLE_JSON_TYPE_REQUIRED', 415);
      if (compression === 'gzip' && !/\bgzip\b/i.test(request.headers['accept-encoding'] ?? '')) throw failure('GZIP_CAPABILITY_REQUIRED', 406);
      const bodyBytes = await boundedBody(request);
      let body;
      try { body = JSON.parse(bodyBytes.toString('utf8')); } catch { throw failure('MALFORMED_CALLABLE_JSON'); }
      const prepared = resolve(responses, url.pathname, body);
      const row = { requestId, method: 'POST', path: url.pathname, operation: prepared.operation, ...prepared.args,
        status: 200, jsonBytes: prepared.jsonBytes, encodedBodyBytes: prepared.encodedBodyBytes, contentEncoding: compression,
        jsonSha256: prepared.jsonSha256, encodedSha256: prepared.encodedSha256, requestBodyBytes: bodyBytes.length,
        receivedNodeEpochMs, sentNodeEpochMs: Date.now(), finished: false };
      ledger.calls.push(row);
      response.once('finish', () => { row.finished = true; row.finishedNodeEpochMs = Date.now(); });
      response.once('close', () => { if (!row.finished) row.closedBeforeFinish = true; });
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        'content-length': prepared.encodedBodyBytes, ...(compression === 'gzip' ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}) });
      response.end(prepared.encoded);
    } catch (error) {
      const reason = /^[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'CALLABLE_ADAPTER_FAILURE';
      const status = Number.isInteger(error?.status) ? error.status : 400;
      ledger.blocked.push({ requestId, method: request.method, status, reason, receivedNodeEpochMs });
      const bytes = Buffer.from(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: reason } }));
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': bytes.length });
      response.end(bytes);
    }
    return true;
  }
  return { handle, catalog };
}

/** Auth/App Check/Data Connect remain synthetic; callables must cross real HTTP. */
export async function installHomeCardTransferTransport(context, origin, ledger, dataset, { variant = 'baseline' } = {}) {
  ledger.synthetic ??= []; ledger.calls ??= []; ledger.blocked ??= [];
  await installHomeHistoryTransport(context, origin, ledger, dataset);
  const responses = prepare(dataset, variant, 'identity');
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === 'POST') {
      try {
        if (url.search || url.hash || url.username || url.password) throw failure('EXACT_CALLABLE_PATH_REQUIRED');
        resolve(responses, url.pathname, request.postDataJSON());
        await route.continue();
      } catch (error) {
        ledger.blocked.push({ method: 'POST', reason: /^[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'MALFORMED_CALLABLE_JSON' });
        await route.abort('blockedbyclient');
      }
    } else if (url.hostname.endsWith('.cloudfunctions.net') || url.origin === origin && url.pathname.startsWith(callablePrefix)) {
      ledger.blocked.push({ method: request.method(), reason: 'CALLABLE_MUST_USE_EXACT_NATIVE_LOOPBACK_POST' });
      await route.abort('blockedbyclient');
    } else await route.fallback();
  });
  return { identity: dataset.identity, expected: dataset.expected };
}
