import { Buffer } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import { URL } from 'node:url';
import { fixture as baseIdentity, user, installSyntheticTransport } from '../startup/fixture.mjs';
import { scenarioDefinitions } from '../../../scripts/performance/home-history-model.mjs';

const DAY = 86400000;
export const listFields = Object.freeze(['id', 'title', 'location', 'guestOfHonour', 'sponsors', 'details', 'startDateTime',
  'endDateTime', 'bookingStartDateTime', 'bookingEndDateTime', 'maxGuestsWithoutModeratorApproval']);
const cardFields = ['id', 'title', 'location', 'startDateTime', 'endDateTime'];
const prose = ['The discussion follows a welcome and a short introduction from the synthetic chair.',
  'Participants can review the programme and compare notes before the next session begins.',
  'The venue team provides clear signs and a quiet space beside the main meeting room.',
  'This invented historical record is used only to measure the size of an event list.',
  'A break separates the afternoon presentations from the final questions and closing remarks.',
  'Travel arrangements and accessibility information would normally be described in this paragraph.',
  'The final timetable includes arrival, discussion, refreshments and a short closing session.'];
const uuid = (prefix, number) => `${prefix}-${number.toString(16).padStart(12, '0')}`;
const iso = value => new Date(value).toISOString();
const ordered = (events, field, direction = 1) => [...events].sort((a, b) => direction * (Date.parse(a[field]) - Date.parse(b[field])));
const bytes = body => ({ body, fixtureJsonBytes: Buffer.byteLength(body), fixtureGzip9BytesEstimate: gzipSync(body, { level: 9 }).length });
const envelope = result => bytes(JSON.stringify({ data: result }));

function markdown(id, size, sectionIndex, eventIndex) {
  const heading = `Synthetic programme ${id}`;
  const footer = `End of synthetic programme ${id}.`;
  const prefix = `# ${heading}\n\n`, suffix = `\n\n${footer}`;
  const available = size - Buffer.byteLength(prefix + suffix);
  let body = '', sentence = 0;
  while (body.length < available) {
    body += `Session ${eventIndex + 1}.${sentence + 1} in section ${sectionIndex + 1}: ${prose[(sectionIndex * 3 + eventIndex + sentence) % prose.length]} `;
    sentence++;
  }
  body = body.slice(0, available);
  const details = prefix + body + suffix;
  if (Buffer.byteLength(details) !== size) throw new Error('description-size-mismatch');
  return { details, heading, paragraphs: [body.replace(/\s+/g, ' ').trim(), footer], utf8Bytes: size };
}

/** Deterministic for the declared reference; real browser/Auth/cache clocks keep advancing. */
export function createDataset(scenario, referenceMs) {
  const definition = scenarioDefinitions[scenario];
  if (!definition || !Number.isSafeInteger(referenceMs) || !Number.isFinite(new Date(referenceMs).getTime())) throw new Error('invalid-dataset-configuration');
  const group = { id: baseIdentity.groupId, name: 'Synthetic ordinary members', description: 'Invented measurement group',
    subscribable: false, membershipStatuses: ['REGULAR'] };
  const sections = [], eventsBySection = {}, eventDetailsById = {}, descriptionsById = {};
  for (let sectionIndex = 0; sectionIndex < definition.sections; sectionIndex++) {
    const sectionId = sectionIndex === 0 ? baseIdentity.sectionId : uuid('11111111-1111-4111-8111', sectionIndex);
    const section = { id: sectionId, name: `Synthetic events ${String(sectionIndex + 1).padStart(2, '0')}`, type: 'EVENTS',
      description: `Invented event history for section ${sectionIndex + 1}.`, isOpenForRegistration: false, allowedUserGroups: [],
      purposeLinks: [{ purposes: ['ACCESS', 'MEMBER', 'BOOKER'], userGroup: group }] };
    sections.push(section);
    const events = [];
    for (let eventIndex = 0; eventIndex < definition.upcoming + definition.past; eventIndex++) {
      const id = sectionIndex === 0 && eventIndex === 0 ? baseIdentity.eventId
        : uuid('22222222-2222-4222-8222', sectionIndex * 1000 + eventIndex + 1);
      const upcoming = eventIndex < definition.upcoming;
      const ongoing = eventIndex === 0;
      // The ongoing rows remain in progress throughout a cohort lasting <3 days.
      // Distinct starts avoid accidentally testing an unspecified cross-section tie.
      const start = ongoing ? referenceMs - 3 * DAY + sectionIndex * 60000 : upcoming
        ? referenceMs + (eventIndex * 30 + sectionIndex * 2) * DAY
        : referenceMs - ((eventIndex - definition.upcoming + 1) * 30 + sectionIndex * 2 + 7) * DAY;
      const end = ongoing ? referenceMs + 3 * DAY + sectionIndex * 60000 : start + 2 * 3600000;
      const description = markdown(id, definition.descriptionBytes, sectionIndex, eventIndex);
      const event = { id, title: sectionIndex === 0 && eventIndex === 0 ? baseIdentity.eventTitle
        : `Synthetic ${upcoming ? 'upcoming' : 'past'} ${sectionIndex + 1}.${eventIndex + 1}`,
      location: `Synthetic venue ${sectionIndex + 1}`, guestOfHonour: `Synthetic speaker ${eventIndex + 1}`,
      sponsors: eventIndex % 3 ? null : `Invented sponsor ${sectionIndex + 1}`, details: description.details,
      startDateTime: iso(start), endDateTime: iso(end), bookingStartDateTime: iso(referenceMs - 120 * DAY),
      bookingEndDateTime: iso(referenceMs - 7 * DAY), maxGuestsWithoutModeratorApproval: 0 };
      events.push(event);
      descriptionsById[id] = description;
      eventDetailsById[id] = { ...event, section: { id: sectionId }, ticketTypes: [] };
    }
    // Match ServiceGetEventsForSection's startDateTime ASC response order.
    eventsBySection[sectionId] = ordered(events, 'startDateTime');
  }
  const allEvents = sections.flatMap(section => eventsBySection[section.id]);
  const upcoming = ordered(allEvents.filter(event => Date.parse(event.endDateTime) >= referenceMs), 'startDateTime');
  const selectedSection = sections[0], selectedEvent = eventDetailsById[baseIdentity.eventId];
  const selectedRows = eventsBySection[selectedSection.id];
  const past = ordered(selectedRows.filter(event => Date.parse(event.endDateTime) < referenceMs), 'endDateTime', -1);
  const identity = { uid: baseIdentity.uid, email: baseIdentity.email, apiKey: baseIdentity.apiKey, projectId: baseIdentity.projectId,
    sectionId: selectedSection.id, sectionName: selectedSection.name, eventId: selectedEvent.id, eventTitle: selectedEvent.title };
  const expected = { homeEventIds: upcoming.map(event => event.id), homeSectionIds: sections.map(section => section.id),
    selectedSectionId: selectedSection.id, selectedEventId: selectedEvent.id, selectedPastEventId: past[0].id,
    upcomingEventIds: ordered(selectedRows.filter(event => Date.parse(event.endDateTime) >= referenceMs), 'startDateTime').map(event => event.id),
    pastEventIds: past.map(event => event.id), description: descriptionsById[selectedEvent.id], selectedPastDescription: descriptionsById[past[0].id] };
  const payloads = sections.map(section => {
    const actual = envelope({ events: eventsBySection[section.id] });
    const projected = envelope({ events: eventsBySection[section.id].filter(event => Date.parse(event.endDateTime) >= referenceMs)
      .map(event => Object.fromEntries(cardFields.map(field => [field, event[field]]))) });
    return { sectionId: section.id, events: eventsBySection[section.id].length,
      actual: { jsonBytes: actual.fixtureJsonBytes, gzip9BytesEstimate: actual.fixtureGzip9BytesEstimate },
      hypotheticalUpcomingFiveFields: { jsonBytes: projected.fixtureJsonBytes, gzip9BytesEstimate: projected.fixtureGzip9BytesEstimate } };
  });
  return { scenario, referenceMs, definition, identity, expected, sections, eventSections: sections, eventsBySection, eventDetailsById,
    payloads, role: { administrator: false, canModerate: false },
    descriptionModel: { sentenceTemplates: prose.length,
      limit: 'Deterministic variation of seven invented sentence templates; recorded gzip sizes are not representative of arbitrary Production prose.' },
    projectionLimit: 'Per-section {data:{events}} envelope estimates only; five-card-field upcoming projection is not a candidate API or application change.' };
}

const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const allowedQuery = url => [...url.searchParams.keys()].length === 0 ||
  [...url.searchParams.keys()].length === 1 && url.searchParams.get('key') === baseIdentity.apiKey;

/** Public code and invented data only; all real external traffic remains blocked. */
export async function installHomeHistoryTransport(context, localOrigin, ledger, dataset) {
  const local = new URL(localOrigin);
  if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || !local.port || local.pathname !== '/' || local.search || local.hash ||
      local.username || local.password || !scenarioDefinitions[dataset.scenario]) throw new Error('invalid-local-fixture-configuration');
  await installSyntheticTransport(context, localOrigin, ledger, { journey: 'member', deployment: 'measurement', administrator: false, offlineAuthIframe: true });
  const connector = `projects/${baseIdentity.projectId}/locations/europe-west2/services/sodc-web-service/connectors/api`;
  const callableOrigin = `https://europe-west2-${baseIdentity.projectId}.cloudfunctions.net`;
  const responses = new Map();
  const key = (kind, operation, args) => JSON.stringify([kind, operation, Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b)))]);
  const remember = (kind, operation, args, result) => responses.set(key(kind, operation, args), envelope(result));
  const group = dataset.sections[0].purposeLinks[0].userGroup;
  const links = dataset.sections.map(section => ({ purposes: ['ACCESS', 'MEMBER', 'BOOKER'],
    section: Object.fromEntries(['id', 'name', 'type', 'description'].map(field => [field, section[field]])) }));
  remember('query', 'GetCurrentUser', {}, { user });
  remember('query', 'GetSectionsForUser', {}, { user: { id: baseIdentity.uid, membershipStatus: 'REGULAR',
    userGroups: [{ userGroup: { id: group.id, name: group.name, membershipStatuses: group.membershipStatuses, purposeLinks: links } }] }, allUserGroups: [] });
  remember('query', 'GetUserAccessGroups', {}, { user: { id: baseIdentity.uid,
    userGroups: [{ userGroup: { id: group.id, name: group.name, description: group.description } }] } });
  for (const section of dataset.sections) {
    const metadata = { section, hasAccess: true, canModerate: false };
    remember('query', 'GetSectionAnnouncementOptOut', { sectionId: section.id }, { sectionAnnouncementOptOut: null });
    remember('callable', 'getSectionEventsForUser', { sectionId: section.id }, { events: dataset.eventsBySection[section.id] });
    remember('callable', 'getSectionForUser', { sectionId: section.id }, metadata);
    remember('callable', 'getSectionForUser', { sectionId: section.id, content: 'SECTION' },
      { ...metadata, content: { kind: 'EVENTS', status: 'ready', events: dataset.eventsBySection[section.id] } });
    for (const event of dataset.eventsBySection[section.id]) {
      remember('callable', 'getEventForUser', { eventId: event.id }, { event: dataset.eventDetailsById[event.id] });
      remember('callable', 'getSectionForUser', { sectionId: section.id, content: 'EVENT', eventId: event.id },
        { ...metadata, content: { kind: 'EVENT', status: 'ready', event: dataset.eventDetailsById[event.id] } });
    }
  }
  // Every application response is serialized and gzip-sized before page.goto.
  // Interception fulfills plain JSON; gzip is a separate size estimate, not wire delivery.
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname !== 'firebasedataconnect.googleapis.com' && !url.hostname.endsWith('.cloudfunctions.net')) { await route.fallback(); return; }
    const row = { method: request.method(), origin: url.origin, path: url.pathname, operation: null };
    try {
      if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || request.method() !== 'POST') throw new Error('unexpected-private-read-transport');
      const body = request.postDataJSON();
      let kind, args;
      if (url.origin === 'https://firebasedataconnect.googleapis.com' && url.pathname === `/v1/${connector}:executeQuery` && allowedQuery(url)) {
        kind = 'query'; row.operation = body?.operationName;
        if ((!exactKeys(body, ['name', 'operationName']) && !exactKeys(body, ['name', 'operationName', 'variables'])) ||
            typeof row.operation !== 'string' || body.name !== connector) throw new Error('unexpected-query-envelope');
        args = body.variables === undefined ? {} : body.variables;
      } else if (url.origin === callableOrigin && !url.search && exactKeys(body, ['data'])) {
        kind = 'callable'; row.operation = url.pathname.slice(1); args = body.data;
      } else throw new Error('unlisted-private-endpoint');
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('unexpected-read-arguments');
      const response = responses.get(key(kind, row.operation, args));
      if (!response) throw new Error('unlisted-read-or-arguments');
      for (const field of ['sectionId', 'eventId', 'content']) if (args[field] !== undefined) row[field] = args[field];
      ledger.synthetic.push({ ...row, fixtureJsonBytes: response.fixtureJsonBytes, fixtureGzip9BytesEstimate: response.fixtureGzip9BytesEstimate });
      await route.fulfill({ status: 200, contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: response.body });
    } catch (error) {
      const reasons = ['unexpected-private-read-transport', 'unexpected-query-envelope', 'unlisted-private-endpoint',
        'unexpected-read-arguments', 'unlisted-read-or-arguments'];
      ledger.blocked.push({ ...row, reason: reasons.includes(error.message) ? error.message : 'malformed-fixture-read' });
      await route.abort('blockedbyclient');
    }
  });
  return { identity: dataset.identity, expected: dataset.expected };
}
