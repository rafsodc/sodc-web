# Attendee-ticket removal completing after departure (#650)

This frontend fix starts at merged #778,
`7f693c61a608532420c95e9406542e35095433af`. It retires a completed attendance
confirmation without closing a replacement editor. No deployment or live
business action is included.

## Defect and ownership fix

Start deleting an attendee ticket, then leave for an unrelated ticket-type
editor before the reply arrives. Previously, successful completion refreshed
the data but retained the old `Delete ticket?` dialog behind the new editor.
Its Delete button became enabled again. Cancelling the replacement exposed
that stale confirmation, even though attendance was already removed.

Each attendance dialog now has its own per-open identity and React key. A
confirmed request retires only that owner, before awaiting the existing
refresh. An older completion cannot close a newer attendance dialog, including
another editor for the same row. An ACK arriving after departure or owner
replacement refreshes the captured data without posting success feedback into
that replacement editor.
Refresh failure cannot revive the retired confirmation.

MUI's automatic focus restoration is replaced for this dialog with restoration
to its original opener only when the original task/session is current, no
replacement attendance dialog owns the surface, the opener remains visible
and enabled, and another element has not taken focus. The replacement form
retains final focus in the DOM check. Ordinary current-task Cancel restores
its opener.

The callable, its payload, session fence, permission checks, invalidation
targets and transaction behavior are unchanged. No deletion is replayed.
Failed or uncertain callable responses retain the existing error behavior;
retirement occurs only after the real wrapper confirms success.

## Operation and synthetic boundaries

`TicketAttendance.departedRemoval.test.tsx` retains the actual routed manager,
`TicketAttendanceDialog`, `guestCall`/session wrapper, installed Data Connect
SDK/cache, authoritative readers, member booking/attendee views, drafts and
session lifecycle. Identity/administrator claims, configuration and final
transport replies are synthetic. Unmodelled operations and external I/O fail.
These are DOM/client freshness checks, not live authorization, SQL, paint or
financial enforcement proof.

The confirmation sends one exact `manageTicketAttendance` request containing
the event, **booking-line ID** (not booking-place ID), attendance version,
`delete`, attendee name, dietary note and ticket type. No removal is sent
before confirmation. The reply is held across departure, then resolves with
`{ success: true }` through the real wrapper.

The model has two distinct member/guest attendee lines and places, two PAID
GBP orders and nonempty allocations. Only the selected attendance entry is
removed; the booking/lines remain, its attendance version advances, and the
selected attendance overrides/audit metadata follow the server contract.
Other attendance and original financial data remain unchanged. No payment,
refund, booking cancellation, restore or notification is sent.

Own-booking/order replies are restricted to the current UID. Replacement-UID
responses contain empty own arrays, including sibling order references.
Public attendee replies contain names and attendance flags without email,
dietary or financial details.

## Permanent checks

- Warm actual member/admin/attendee readers and leave before the ACK. SDK and
  application caches, actual admin/current/removed/member revisits and the
  public attendee view remove only the target. The companion remains PAID;
  historical orders, allocations and booking status remain unchanged.
- Update an already-open attendee panel without remounting it, with one
  additional attendee read. A fresh mount alone would not prove invalidation
  for that zero-stale/retention-time panel.
- Preserve an unrelated ticket-type draft and focused title across the ACK
  and an actual SPA departure/revisit. Hidden alerts count too; the old
  confirmation's information is no longer whitelisted behind the replacement.
- Cancel the replacement after the ACK, before any route unmount. No old
  confirmation or enabled Delete control may reappear.
- Replace the pending dialog with an attendance editor for the same or the
  other row. Its DOM identity, unsaved name/note and enabled Save survive the
  old ACK. This deliberately dispatches the real parent selection handler
  through a hidden page button: it tests ownership replacement, not a claim
  that a person can click through MUI's blocking modal. The newer draft is
  cancelled without submitting it.
- Fail an authoritative refresh after a confirmed ACK. The old confirmation
  remains retired, the replacement draft stays intact, and no new alert or
  replay invades it. This does not claim that the failed read is fresh.
- Sign out or install a replacement UID before ACK. The synthetic backend
  may commit once, but the real wrapper rejects the old result with
  `SessionChangedError`; old follow-up, cache overwrite and draft effects are
  forbidden.
- Cancel an ordinary current-task confirmation without writing, and retain
  its original opener's focus.

Successful cases compare refresh/invalidation counts captured before clicking
Delete at the held destination before ACK. Ordinary route reads remain allowed.
Observed refresh/invalidation promises and query quiescence precede twelve real
50 ms React `act` steps plus a host turn. Retirement cases compare populated
query data, SDK data and activity across the same bounded window. Undefined-data
cache entries, query metadata and arbitrary future callbacks are outside that
observation. Parallel admission and universal all-consumer refresh are not
established.

## Validation and retained history

Validation uses Node 24.22.0 and the repository warning wrapper, with external
networking and credential-directory access denied. Dependencies are installed
offline with lifecycle scripts disabled. Git/GitHub coordination is separate
from this execution boundary. The final eighteen related suites pass **335/335**,
including the ten focused cases and the existing Add-user/restore-picker suite.
Root lint and TypeScript/Vite build pass. Full frontend coverage passes
**178 files / 2,042 tests**, with configured thresholds met. Raw coverage and
fault-control results are retained with the PR evidence. Functions and
real-browser acceptance are outside this frontend-only local validation.

Development runs are retained separately: the initial nine cases passed; adding
ordinary Cancel exposed a focus-cleanup ordering failure (9/10), corrected by
deferring guarded restoration until MUI releases its hidden ancestors. The lint
ref-capture correction and the alternate restore-picker owner conversion also
precede the final suites/build. Both serial control cohorts are retained; the
final cohort runs after that restore-entry correction.

The five targeted ownership cases fail against both old runtime files, at the
intended missing-dialog, retained-dialog or enabled-control assertions. Of seven
new serial fault controls, six are caught: skipped retirement, unconditional
replacement closure, reuse of the row key, retirement after refresh, old success
feedback in a newer editor, and missing ordinary Cancel focus restoration. Each
mutation is restored byte-exactly, without an overall timeout or load error.
Re-enabling MUI's automatic restore alone survives the replacement-modal focus
case. That case observes final focus; a replacement FocusTrap can repair a
transient move. The survivor does not prove that the explicit restore guard is
redundant, nor does the test prove continuous focus or real-browser behavior.

The earlier local test/doc cohort and its failing diagnostic remain unchanged
in `650-departed-attendance-removal-20261230-7f693c61` (105 payloads; manifest
SHA-256 `52b3fcfeb82467a4648b0ddaf688b2350348edbe735a3a9579a6a5aadeedb177`).
Its five passing cases / 321 related tests allowed the old confirmation's exact
information alert; they did not establish correct modal ownership. Its separate
final-source assertion probe failed after cancelling the replacement, with one
removal, target removed, companion retained and financial history intact.
That failure remains a historical reproduction, not a planted fault or a pass.
The identifier inherited `20261230`; its recorded runs occurred on 31 December.

That cohort also caught fifteen faults covering request line/version/action,
refresh/invalidation, session fencing, paid-order/allocation changes, companion
removal and delayed draft/retired-session work. Financial faults challenge
fixture assertions; they do not prove live financial immutability. Its initial
3/5 observation errors and later 5/5 runs remain in their original archive.

Editing/restoring/adding attendance beyond dialog ownership, alternate
authority and live browser/server behavior remain outside this cohort. Earlier
qualified acceptance is unchanged. #650 stays open with its global
mutation-freshness criterion unchecked.
