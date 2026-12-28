# Ticket-type deletion across warm member views (#650)

## Scope

The close-out audit located administration deletion/recovery coverage but lacked
an integrated successful ticket-type deletion followed by warm Home, section and
member booking visits. This regression fills that named evidence gap. The
existing runtime passes; no application, permission, verification, dependency or
deployment behavior is changed.

The permanent suite is
[`TicketDeletion.departedFreshness.test.tsx`](../../src/features/admin/components/__tests__/TicketDeletion.departedFreshness.test.tsx).
It uses the installed Firebase Data Connect SDK and its lower cache, the actual
authoritative query hooks, callable session wrapper, `SectionEventsManager`,
`MemberWelcomePage`, `SectionDetail`, lazy booking wizard and session-owned drafts.
Only SDK network transport and callable responses are supplied from memory, with
invented IDs and data. Unmodelled operations, `fetch` and XHR fail closed. Local
test runs also deny network access with macOS `sandbox-exec`.

## Covered orderings

1. Warm the real Home → section → event → booking journey. Select an unused
   member ticket and enter an unsaved dietary note. Start deletion through the
   actual administration confirmation controls, hold its response, and leave
   administration before committing. Verify that summaries are retired while
   deletion is pending, both administrative event reads refresh after the departed commit,
   and a cache-preferring installed-SDK event read sees the remaining ticket
   without another transport read. Return through real Home/section/event links:
   the deleted choice is absent, the surviving eligible choice is selected, and
   the unrelated dietary draft remains. Exactly one deletion is dispatched.
2. While deletion is held, replace its administration route with a new ticket
   editor. The old completion refreshes the catalogue while leaving the new
   title, price, open editor and enabled Save intact. The
   test never saves the replacement draft.
3. Retire the original session while its deletion is held. Mount a replacement
   session with a fresh query client, verify its booking draft starts empty,
   enter a separate draft, and warm its caches. The remote deletion still
   commits, but the old client operation rejects with `SessionChangedError` and
   performs no follow-up reads or changes to replacement caches or draft.

Home and section summaries do not contain ticket choices. Their event cards
remain valid; the test does not manufacture a card change or require an extra
post-commit summary request while Home is mounted. The deleted-category proof
comes from real member event reads and the booking catalogue on return.

## Discrimination and limits

Four serial mutation controls remove summary retirement, skip the departed
detail refresh, clear dietary text when replacing a deleted ticket selection,
or remove the post-operation session fence. Each produces a relevant assertion
failure in this suite, with no test timeout. Every mutated runtime file is
restored byte for byte afterward.

Local validation on Node 24.22.0: all three new cases and all **214 tests in six
related suites** pass under network denial and the warning-failing wrapper. The
related suites cover administration freshness/deletion, section read selection,
booking-data freshness and session drafts. Root lint and TypeScript (`tsc -b`)
also pass. This does not claim a rerun of full frontend coverage or browser/CI
suites.

This is an offline administrator-session journey with synthetic successful
access replies, not a backend authorization or live-service test. Existing
session, draft, verification and permission code remains unchanged. It does not
establish cross-device push updates, every mutation/role combination, browser
paint timing or a performance improvement. No booking is submitted, no payment
or email is produced, and no deployment is included.

#650 remains open for the named section-purpose/group and managed-ticket
administration consumer assertions. The global mutation-freshness criterion is
not completed by this suite alone.
