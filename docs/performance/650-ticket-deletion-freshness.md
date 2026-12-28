# Ticket-type deletion across warm member views (#650)

## Scope

The close-out audit located administration deletion/recovery coverage but lacked
an integrated successful ticket-type deletion followed by warm Home, section and
member booking visits. This regression fills that named evidence gap for the
assertions below. The existing runtime passes those assertions, but review also
found the separate runtime defects recorded below. No application, permission,
verification, dependency or deployment behavior is changed.

The permanent suite is
[`TicketDeletion.departedFreshness.test.tsx`](../../src/features/admin/components/__tests__/TicketDeletion.departedFreshness.test.tsx).
It uses the installed Firebase Data Connect SDK and its lower cache, the actual
authoritative query hooks, callable session wrapper, `SectionEventsManager`,
`MemberWelcomePage`, `SectionDetail`, lazy booking wizard and session-owned drafts.
SDK network transport and callable responses are supplied from memory, with
invented IDs and data. Firebase configuration/current identity and the
administrator-claim hook are also mocked. Unmodelled operations, `fetch` and XHR
fail closed. Local test runs also deny network access with macOS `sandbox-exec`.

## Covered orderings

1. Warm the real Home → section → event → booking journey. Select an unused
   member ticket and enter an unsaved dietary note. Start deletion through the
   actual administration confirmation controls, hold its response, and leave
   administration before committing. Verify that summaries are retired while
   deletion is pending, each administrative event read refreshes once after the
   departed commit,
   and a cache-preferring installed-SDK event read sees the remaining ticket
   without another transport read. Return through real Home/section/event links:
   the deleted choice is absent, the surviving eligible choice is selected, and
   the unrelated dietary draft remains. Exactly one deletion is dispatched.
2. While deletion is held, replace its administration route with a new ticket
   editor. The old completion refreshes the catalogue while leaving the new
   title, price, selected access group, open editor and enabled Save intact. The
   test awaits the real refresh promises and observes another 600 virtual ms for
   MUI exit transitions before checking those fields. It never saves the new
   draft and does not establish that the old deletion confirmation is closed.
3. Retire the original session while its deletion is held. Mount a replacement
   session with a fresh query client, verify its booking draft starts empty,
   enter a separate draft, and warm its caches. The remote deletion still
   commits, but the old client operation rejects with `SessionChangedError`.
   Through a further 600 virtual ms, no follow-up reads or changes to replacement
   query caches, shared SDK detail/list cache or draft are observed. The fresh
   QueryClient is isolated by setup; the SDK instance remains shared. This
   bounded observation does not exclude arbitrarily late scheduled work.

Home and section summaries do not contain ticket choices. Their event cards
remain valid; the test does not manufacture a card change or require an extra
post-commit summary request while Home is mounted. The deleted-category proof
comes from real member event reads and the booking catalogue on return.

## Existing runtime defects found during review

Review probes reproduced a stuck deletion confirmation after same-event task
navigation while deletion is pending. The production page preserves the same
manager instance across task changes. On success or rejection, the departed
handler can leave the confirmation open with its controls disabled; it can sit
behind the replacement editor and reappear when that editor closes. Case 2
proves preservation of the replacement draft, not a clean dialog lifecycle for
the entire page.

A failed administrative refresh after departure can also reject without being
handled. The new cases model successful refresh replies and do not establish
failure recovery for that branch. Both findings predate this test-only change
and need a separate runtime fix and regressions; neither is fixed here. The
similar event-deletion path has not been reproduced by these tests.

## Discrimination and limits

Seven serial mutation controls remove summary retirement, skip the departed
detail refresh, clear dietary text when replacing a deleted ticket selection,
remove the post-operation session fence, substitute a second detail refresh for
the list refresh, close the replacement editor after refreshing, or queue an
old-session SDK read after 50 ms. Each produces a relevant assertion failure in
this suite, with no test timeout. Every mutated runtime file is restored byte
for byte afterward.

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
administration consumer assertions and the deletion-lifecycle follow-up above.
The global mutation-freshness criterion is not completed by this suite alone.
