# Booking approval completing after departure (#650)

This offline cohort starts at merged #777,
`71e79b346a74e39d01d284b84e137434d8cdddb4`. It covers one confirmed
`reviewBookingRevision` approval after leaving event administration. The
application runtime is unchanged. No deployment, live decision or performance
gain is claimed.

The following [departed attendee-ticket removal cohort](650-departed-attendance-removal-regression.md)
starts at merged #778 and covers the separate managed-attendance callback.
It does not expand this booking-approval cohort's historical evidence.

## Real path and synthetic boundary

`BookingApproval.departedFreshness.test.tsx` retains the real routed
`SectionEventsManager`, review dialog, callable normalization/session wrapper,
installed SDK/cache, authoritative hooks and refresh helpers. Member booking,
booking-wizard, attendee and administration views, draft storage and session
lifecycle remain real. Configuration, current identity/administrator claim and
final transport replies are synthetic. Unexpected operations and external I/O
fail.

The reviewer owns the synthetic booking: `GetMy*` replies are scoped to the
current UID, not another booker's data returned to an administrator. This
establishes client freshness/session behavior, not server moderator access,
transaction enforcement or live permission-revocation behavior. Application
permission and verification code remains unchanged.

The rendered review sends one exact booking ID, expected revision and
`APPROVED` decision, with the trimmed moderator note. The final response is
held while the caller departs. Only release changes the synthetic approval.
The positive-price booking remains `SUBMITTED`, with no orders or payment
allocations. Approved unpaid attendance is eligible; the member must still
pay. No checkout, charge, notification or attendance-edit operation is
accepted by the fake transport.

## Five cases

1. Warm actual member booking/wizard/attendee and administration readers,
   start the held approval, then leave administration before acknowledgement.
   Completion updates SDK/application booking caches. Default SDK reads reuse
   the new approval without transport. Actual administration/member revisits
   show the approved booking/attendee, while the admin row remains UNPAID and
   the booking wizard requires payment. Stale pending-review controls disappear.
2. Open the member attendee panel while approval is held and remain there
   through completion. The empty panel gains the attendee with the same panel
   element and one extra attendee call. A fresh remount alone would not prove
   invalidation: this panel has zero stale/retention time.
3. Replace approval with an unrelated unsaved ticket editor. Its title,
   price, access group and enabled Save survive completion and an actual SPA
   departure/revisit, without submission or stale booking-approval feedback.
   The existing success-text check remains after completion. Rendered DOM
   alerts must be absent there and after the draft revisit, including page
   content hidden from the accessibility tree by the open dialog.
4. Sign out before completion.
5. Replace the UID before completion. In both retirement cases the synthetic
   backend can commit once, but the real wrapper rejects the old response as
   `SessionChangedError`. After observing the replacement document, compare
   read/call counts, refresh activity, populated query data across the old and
   replacement clients, the SDK admin-bookings result and replacement draft.
   Undefined-data entries and query metadata are excluded.
   The replacement account's own booking list and event-specific booking list
   must have its exact UID and empty booking arrays before and after ACK; an
   already-wrong baseline cannot pass just by remaining unchanged.

## Refresh and authority scope

Source's departed-success branch calls `refreshEventAdministration`: event
list/detail, admin bookings/orders/adjustments and organiser guests; active
attendee invalidation; current-user booking/order/adjustment invalidation.
The cohort checks affected booking/cache and rendered results, not that each
unchanged empty projection changes value. There are no orders, adjustments or
organiser guests to alter.

Approval does not change section access or navigation membership. No Home or
navigation disappearance is manufactured. The operator retains the same
synthetic administrator permission. Account ownership, server verification
and privacy rules are not weakened.

## Limits and validation

Rejection, managed-ticket create/edit/delete/restore, real financial adjustments,
failed-decision/revalidation recovery and other consumers remain separate
finite-matrix rows. Older evidence is not expanded. No cross-client push,
ordinary-member authorization, SQL or real-browser acceptance is established.

Successful completion awaits the observed authoritative-refresh/invalidation
promises, then requires no active query fetches. Organiser-guest refetch is
observed through query quiescence, not a separately watched promise. All five
cases then use twelve real 50 ms React `act` steps and one host turn before
final assertions. This is a bounded late-effect observation, not a guarantee
about arbitrary future callbacks or effects near the window's end.

The three successful cases also capture helper-refresh/invalidation counts
immediately before clicking Approve. At the held destination they observe
twelve real 50 ms steps before ACK release and require both counts unchanged.
Ordinary routed reads remain allowed. This specifically checks post-decision
refresh/invalidation APIs, not an absence of every application read.

## Original validation at `47396912`

Node 24.22.0; dependencies installed from the offline cache with lifecycle
scripts disabled. Test/control, lint and build execution use the repository
warning wrapper with external networking and credential-directory access
denied. Local Git/GitHub coordination is separate from that execution boundary.

- Five new journey cases pass on unchanged runtime; **13 related suites pass
  288/288**. Root lint and TypeScript/Vite build pass.
- Full frontend coverage, Functions suites and real-browser acceptance were
  not rerun for this test/documentation-only cohort.
- All twelve faults below fail relevant assertions, with byte-exact
  restoration after each. No overall test timeout, load/transform failure or
  teardown assertion explains a catch.

| Fault | Relevant failures |
| --- | ---: |
| Wrong booking ID | 5 |
| Wrong expected revision | 5 |
| Send rejection instead of approval | 5 |
| Skip the departed-success refresh | 3 |
| Skip admin booking refresh | 2 |
| Skip current-user booking invalidation | 3 |
| Skip active attendee invalidation | 1 |
| Refresh only the SDK admin cache | 2 |
| Bypass the review callable's session fence | 2 |
| Close the replacement ticket editor after 100 ms | 1 |
| Start old refresh work 100 ms after sign-out rejection | 1 |
| Start old refresh work 100 ms after replacement-UID rejection | 1 |

Each delayed control selects one case in a fresh process. Its separate observer
records exactly one scheduled/fired callback, with no teardown assertion.
The body fails on the missing editor, changed populated cache data or extra
authoritative-refresh attempts. Read-only review found no remaining blocker
after clarifying refresh settlement, cache scope and the observation window.

Initial records remain separate: the first OS-policy invocation could not
start inside the tool restriction; an escalated invocation retained the same
explicit network denial. The first executed run found missing synthetic
navigation data, the actual UNPAID label and a data-less observer-cache entry.
An intermediate fake-timer helper was replaced with actual promise settlement
and bounded real-timer steps. Later, 288 tests and lint passed but the build
rejected an overly narrow inferred query-key parameter. An explicit `QueryKey`
annotation fixed that test helper; all original controls, related tests, lint
and build were then rerun on the original final test bytes. Raw failed/setup
records and the pre-annotation source remain retained; early intermediate source snapshots
were not retained. Existing Firebase build notices remain in the raw output.

No application/runtime fix, live fixture or deployment occurred. #650 stays
open with its global freshness criterion unchecked.

## First review follow-up at `84452c2a` (historical)

Independent review at `47396912` found no blocking finding and confirmed the
original twelve controls. That follow-up addressed three optional gaps:

- The replacement editor added ordinary-role-query alert absence after ACK
  and SPA revisit, alongside the stale-success-text assertion. Re-review later
  showed this missed accessibility-hidden page content; see below.
- Replacement `GetMyBookings` and `GetMyBookingsForEvent` query data must have
  the exact replacement UID and empty booking arrays before and after ACK.
  Before/after snapshots cannot validate a fixture baseline that was already
  leaking another account's booking.
- Refresh/invalidation counts are captured before clicking Approve, then
  checked at the held destination before ACK in all three successful cases.
  The ordinary route reads are allowed. Each counter has a separate probe.

All existing assertions and runtime code remain. Four paired controls compare
the previous test with the revised test, using one fresh process per row and
version:

| Fault | Previous cases passing | Revised cases failing |
| --- | ---: | ---: |
| Stale error shown in the replacement editor after 100 ms | 1 | 1 |
| Fixture returns original booker's data to replacement own-booking reads | 1 | 1 |
| Full administration refresh starts before the approval callable | 3 | 3 |
| Own-booking invalidation starts before the approval callable | 3 | 3 |

All eight runs produce the expected result. Both delayed-error runs record
exactly one scheduled/fired callback; their observer makes no teardown
assertion. Revised failures are the then-new ordinary-alert, exact-own-data or
pre-ACK refresh/invalidation count assertions, with no overall timeout,
load/transform failure or cross-case leakage. Source bytes restore after each.

Revised standalone cases pass 5/5; the same 13 related suites pass 288/288,
and root lint and TypeScript/Vite build pass under the same warning wrapper
and external-access denial. No validation rerun was needed. The original
twelve-control figures above remain historical and were not rerun for this
assertion-only follow-up. Full frontend coverage, Functions and real-browser
acceptance remain outside local follow-up validation. No permission,
verification, application, draft or session runtime changed; no deployment.

## Background-alert follow-up

Re-review of `84452c2a` confirmed own-booking isolation and the pre-ACK guard,
but found a Low gap in the alert check. MUI hides background page content from
the accessibility tree while its dialog is open. Ordinary role queries miss
that content. The first stale-error control used `setError`, which rendered
an additional alert inside the dialog and did not establish background-only
warning coverage.

Both alert checks now use `queryAllByRole("alert", { hidden: true })`.
They require no rendered DOM alert after ACK or the draft revisit, including
the accessibility-hidden page behind the dialog. This is not a paint or
real-browser visibility claim. Every other test byte remains unchanged.

A `refreshFailure` warning injected after the departed refresh renders only
behind the open ticket dialog. Four fresh-process control runs compare the
exact previous and revised tests:

| Warning injection | Previous case | Revised case |
| --- | --- | --- |
| Immediate | Pass | Fail at hidden-inclusive alert assertion |
| After 100 ms | Pass | Fail at hidden-inclusive alert assertion |

Immediately before that assertion, a temporary in-body witness records one
marked alert, zero ordinary-query alerts, an open dialog, an `aria-hidden`
ancestor and the warning outside the dialog. The witness only records data;
it adds no assertion or teardown behavior. Each injection applies once; the
delayed timer schedules/fires once. Both revised failures come from the
intended test-body assertion, without overall timeouts, load errors or
cross-case leakage. Runtime and test mutations restore byte-exactly.

Focused cases pass 5/5; the same thirteen related suites pass 288/288, root
lint and TypeScript/Vite build pass on Node 24.22.0 through the warning wrapper
and external-access denial. No baseline validation rerun was needed. The
original twelve controls and first four paired faults remain historical;
they were not rerun for the two-option correction. Earlier archives remain
unchanged. Application permissions, verification, sessions and drafts remain
unchanged; no live business action or deployment occurred.
