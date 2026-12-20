# #650: distinct Home event-card query — design and experiment boundary

This is a proposed backend/client contract, not an implemented or deployed API.
The initial experiment changes only build-time prototype code and local synthetic
transport. It must not edit `src/`, `functions/` or `dataconnect/`, change live data,
or claim that backend authorization has been tested. A production implementation
requires a separate review and release authorization.

## Current behavior and the smaller contract

Home renders the event link, title, location, start/end times and the section name
already supplied by authorized navigation data. Its hook also carries
`guestOfHonour`; the current card does not visibly render that field. Preserve
that existing hook contract in this first comparison rather than silently
changing it to the earlier five-field byte projection.

Proposed additive callable: `getHomeEventCardsForUser({ sectionId })`.
Its `{ events }` result contains exactly these six event fields:

```ts
interface HomeEventCard {
  id: string;
  title: string;
  location: string | null;
  guestOfHonour: string | null;
  startDateTime: string;
  endDateTime: string;
}
```

Do not return `details`, `sponsors`, booking-window/policy fields, ticket types,
section objects or audit timestamps. `sectionId` and the current section name
remain the caller's authorized navigation context. A single section argument
keeps the existing request fanout; this design does not promise one aggregate
Home request or cheaper permission resolution.

Relevant current sources:

- `src/features/welcome/components/MemberWelcomePage.tsx:93–112`: displayed cards.
- `src/features/welcome/hooks/useUpcomingEventsForUser.ts:95–113`: one request per
  event section, mapping, time filtering and sorting.
- `dataconnect/api/service-queries.gql:95–110`: the existing eleven-field complete
  section list, which must remain available for section/history views.

## Backend authorization and query requirements

The production callable must preserve the existing enabled/current-authority
boundary before reading card data:

1. Use `requireEnabled(request)`, including its current authorization check;
   reject revoked, disabled, stale-session and unauthenticated callers.
2. Validate/canonicalize the section UUID. Accept no client UID, administrator
   flag, group list, section type or time cutoff as an authority decision.
3. Resolve live section access through `resolveSectionAccess(sectionId, uid)`.
   Use the current server authorization result for the administrator bypass.
   Access through an ACCESS or MODERATOR purpose, including membership-status
   group matching, must behave as today. MEMBER/BOOKER purpose alone is not an
   access grant. Client navigation data is not authorization evidence.
4. Use the resolved section type; define the non-EVENTS result explicitly rather
   than trusting a supplied type. Keep denial behavior consistent with the
   existing `getSectionEventsForUser` contract.
5. Only after authorization, execute a distinct admin-only Data Connect service
   query selecting the six fields and filtering `endDateTime >= serverNow`.
   The server owns the cutoff; the generated query remains `NO_ACCESS` to direct
   browser callers. Do not expose an arbitrary-section client SDK query.

The implementation reference is `functions/src/sections.ts:478–495`, with
`functions/src/helpers.ts:19–24` and `functions/src/sectionAccess.ts:22–58`.
Those checks do several backend reads today; smaller response bytes do not
establish faster authorization or database execution.

## Separate cache identity and retirement

Home cards are an incomplete projection. They must never populate
`sectionEventSummaries` or make `getFreshSectionEventSummaries` report that a
complete section list exists. Keep the existing complete-list query, bundled
section content and historical views unchanged.

The production cache needs a distinct prefix, for example `homeEventCards`,
with the same UID, document/session generation, authorization epoch and canonical
section identity. Begin with the current bounded 30-second stale time and
five-minute garbage collection; do not extend private freshness for performance.
Use the session read gate before cache hits and transport, and check ownership
again after completion. Retain no persistent payload cache.

The measurement-only prototype may reuse `captureSectionEventSummaryRead` as
its ownership/revision scope while using a different query key. Each cached card
payload must retain its captured owner's `isCurrent` check. A revision change
invalidates that owner even when UID/generation/epoch are unchanged: remove that
distinct cached query before fetching under a new scope. Late old responses must
fail their original scope check. Track the owner of an in-flight query before
there is any cached payload too: a new revision must detach that pending query
rather than coalesce a fresh read onto the retired owner's Promise. Completion
may release only its own pending-owner record. This is a prototype fidelity mechanism, not a
claim that an independent production retirement implementation already exists.

For production, central retirement must remove/fence both prefixes before any
fallible follow-up read. Extending `removeSectionEventSummaries` to retire the
distinct Home family is one small integration point. It currently connects:

- section/group/membership/access changes in `src/shared/query/invalidation.ts`;
- event and ticket publication/retirement in `eventSaveCache.ts`,
  `eventDeleteCache.ts` and `ticketSaveCache.ts`;
- explicit event/detail server refreshes in `authoritativeDataConnect.ts`;
- manager save/delete/recovery paths and section subscription/booking refreshes.

Audit those call sites rather than adding only the normal successful save path.
Preserve pre-dispatch and post-commit retirement, uncertain/late-save behavior,
and revision fencing of reads that ignore cancellation. Manual Home Retry must
invalidate the card owner and perform a read, without automatically replaying
any write. Authorization failures clear old cards; transport failure may retain
only the current owner's already-loaded rows. Account/document retirement still
cancels and clears the QueryClient through `PrivateSessionBoundary`.

## Time, ordering and the cross-cache cost

- Keep `endDateTime >= now`, including in-progress events and equality at the
  boundary. A start-date-only filter would incorrectly hide an ongoing event.
  Compare instants, including explicit timestamp offsets, not date strings or
  local calendar days.
- Preserve start-time ascending order. Today's hook has no secondary tie-break;
  adding one must be a deliberate, tested decision rather than an accidental
  query-plan change. Preserve complete card counts; no silent new limit or
  unreviewed pagination is part of this slice.
- Reapply the upcoming predicate when consuming a cached result, because an event
  may end while the payload is fresh. Do not put a new `Date.now()` value into
  the query key on every render. Server/client clock skew and a response crossing
  the end boundary require explicit tests. A continuously mounted Home currently
  filters on load, not through a dedicated expiry timer; any stricter active-view
  expiry policy should be an explicit behavior decision, not a hidden benchmark
  convenience. Do not freeze browser clocks to manufacture cache hits.
- Current Home downloads the full list and thereby warms the first section.
  With a distinct card-only cache, the first section may need a full EVENTS
  bundle where it previously needed metadata only. Measure that extra body and
  latency as well as Home's saving. Cumulative Home → section → event → warm Home
  bytes/readiness can differ from Home-only results. Never disguise this cost by
  seeding a complete-list cache with filtered cards.

## Required implementation regressions

Before a production implementation is accepted, cover:

- query field selection, past exclusion, ongoing/equal-end inclusion, timestamp
  offsets, ordering/ties, empty results and no silent truncation;
- enabled/current authorization, administrator and ordinary-member access,
  status-derived access, revoked membership/purpose links and cross-section
  denial before the card-data query;
- separate/full cache non-contamination, canonical/compact UUID reuse, concurrent
  read deduplication, success/failed refresh, retry and actual expiry boundaries;
- UID/generation/epoch/revision changes during pending and cached reads,
  blocked-read release, old transports completing after retirement, and
  logout/account replacement without exposing the former owner's cards;
- event create/update/delete, ticket-dependent retirement, access/group changes,
  late/uncertain saves and failed cleanup; section/history/detail loading must
  still use their complete contracts and preserve current drafts;
- cold and warm full-App journeys showing exact card order/count, role-specific
  surfaces, local failed-module recovery and the first-section transfer penalty.

Prototype fixtures and unsigned synthetic identities cannot prove these backend
security properties. Keep implementation tests and deployed acceptance distinct
from the local transport experiment.

## Measuring transfer and releasing a future implementation

The prior `route.fulfill` study measured logical response volume and browser
behavior, not real API transfer bandwidth. The new comparison must send both
full and six-field response bodies through actual browser-to-loopback HTTP with
declared gzip/network shaping. Verify body hashes, counts, byte accounting and
cache conditions. Node-side fetch/fulfillment alone does not establish the
browser's shaped transfer cost. Use identical ordinary-member fixtures, code,
profiles and complete readiness predicates apart from the declared build-only
Home-query/cache transformation. Preserve every failed attempt and pilot.

That demonstrates local synthetic transport effects only. Production data volume,
server query plans, cold starts, current authorization cost, CDN/protocol behavior,
real Auth/App Check and device conditions remain unproven. Pixel browser emulation
does not establish physical phone performance; physical-device tests are excluded
by the user's preference.

A future implementation needs generated SDK/type updates, query/Functions/client
tests, independent review and normal deployment preflight. Deploy the additive
Data Connect query before the Functions code that calls it, then the frontend
after the callable is verified. Keep the old complete-list callable compatible
for older clients. Any new Function creation/configuration review remains subject
to the ordinary release guards; this design waives none of them. Dev acceptance,
rollback planning and separate Production authorization are still required.
