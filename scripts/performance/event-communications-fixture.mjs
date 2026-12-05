import { event, fixture, installSyntheticTransport } from '../../e2e/performance/startup/fixture.mjs';

const callableOrigin = `https://europe-west2-${fixture.projectId}.cloudfunctions.net`;
const queryUrl = `https://firebasedataconnect.googleapis.com/v1/projects/${fixture.projectId}/locations/europe-west2/services/sodc-web-service/connectors/api:executeQuery`;
export const communicationsReads = Object.freeze(['getAnnouncementTemplates', 'getAnnouncementDeliveryConfiguration', 'getAnnouncementSendHistory']);
const responses = {
  getAnnouncementTemplates: { templates: [{ id: '55555555-5555-4555-8555-555555555555', name: 'BULK: Synthetic event notice', updatedAt: '2026-01-01T12:00:00.000Z', requiredPersonalisation: [] }] },
  getAnnouncementDeliveryConfiguration: { siteDeliveryMode: 'SIMULATION', replyToOptions: [], defaultReplyToAddressId: null, replyToFallbackSource: 'service_default' },
  getAnnouncementSendHistory: { sends: [] },
  getOrganiserGuestList: { event: { id: event.id, title: event.title, bookingEndDateTime: event.bookingEndDateTime }, ticketTypes: [], guests: [] },
};
/** Extend the existing deny-by-default fixture with four exact read-only calls.
 * This adapter never forwards: fallback is the existing strict transport. */
export async function installCommunicationsTransport(context, localOrigin, ledger) {
  await installSyntheticTransport(context, localOrigin, ledger, { journey: 'admin' });
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    let operation;
    try {
      if (request.method() !== 'POST') { await route.fallback(); return; }
      if (url.origin === callableOrigin && url.protocol === 'https:' && !url.username && !url.password) {
        operation = url.pathname.slice(1);
        if (!Object.hasOwn(responses, operation)) { await route.fallback(); return; }
        const body = request.postDataJSON(), data = body.data;
        const key = operation === 'getOrganiserGuestList' ? 'eventId' : 'sectionId';
        if (Object.keys(body).length !== 1 || !data || Object.keys(data).length !== 1 || data[key] !== fixture[key]) throw new Error('unexpected-communications-read-arguments');
        ledger.synthetic.push({ method: 'POST', origin: url.origin, path: url.pathname, operation });
        await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: JSON.stringify({ data: responses[operation] }) });
        return;
      }
      if (url.origin + url.pathname === queryUrl && !url.username && !url.password) {
        const body = request.postDataJSON();
        operation = body.operationName;
        if (operation !== 'ListEventBookingsForAdmin') { await route.fallback(); return; }
        if (body.variables?.eventId !== fixture.eventId || Object.keys(body.variables).length !== 1) throw new Error('unexpected-communications-read-arguments');
        ledger.synthetic.push({ method: 'POST', origin: url.origin, path: url.pathname, operation });
        await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: JSON.stringify({ data: { event: { id: fixture.eventId, bookings: [] } } }) });
        return;
      }
      await route.fallback();
    } catch (error) {
      ledger.blocked.push({ method: request.method(), origin: url.origin, path: url.pathname, operation: operation ?? null, reason: error.message });
      await route.abort('blockedbyclient');
    }
  });
}
