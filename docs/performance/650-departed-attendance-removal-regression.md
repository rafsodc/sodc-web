# Attendee-ticket actions during navigation and refresh (#650)

## Keyboard focus while the attendee list refreshes

On merged #779 (`69cdc2f9`), an administrator who stayed on Attendees
could reopen **Delete ticket?** with Enter after a successful deletion.
The dialog had closed, but focus had returned to the old row's Delete button.
The second confirmation could stay open even after the refresh removed the
row. This was reproduced offline without submitting a second deletion.

After a confirmed write the manager remembers the highest submitted
attendance version and its action for each booking and line. The
[attendance transaction](../../dataconnect/api/ticket-attendance.gql)
increments the version on Delete, Restore and Edit. A newer booking-list
read with a higher attendance version enables the appropriate actions again.
No timer or second write is needed.

| Confirmed action | While the list still holds the submitted version or an older one |
| --- | --- |
| Delete | Omit the old active row, including Edit and Delete. |
| Restore | Remove the stale Restore option from Removed and the Add ticket picker. |
| Edit | Keep the attendee in the list, counts and exports. Omit the optional ticket ID on the display row so both the table and compact cards withhold Edit and Delete. |

A failed booking read leaves these protections in place. **Retry refresh**
reads again. Until a read succeeds, edited values can remain out of date in
the list and CSV. After Restore, the old entry disappears from Removed
immediately, but the attendee can still be missing from Attendees and the
full CSV export. An unrelated ticket stays usable. A rejected write keeps
the draft available for correction.

The record belongs to the mounted event and session. It survives changing
tasks within that manager, consumes no draft slots and does not alter either
query cache. A full unmount discards the record. If the manager reopens with
stale cached rows, the old actions can appear again until a current
read succeeds. The server
still checks authorization and rejects an obsolete attendance version.

Only the confirmed dialog owner may return focus to **Tickets & attendees**
after MUI cleanup. The heading can take programmatic focus without joining
the tab order. In the accordion layout the equivalent target is the current
attendee group. Both targets are non-actionable. A replacement editor or a
different active view keeps its focus. Refresh completion does not move it
again. Cancel and Escape retain the original opener behavior. A Restore
opened through the Add ticket picker returns to the stable **Add ticket**
button on success or cancellation.

### Delete regression checks from #780

- In `TicketAttendance.departedRemoval.test.tsx`, hold the admin booking read
  independently of the write. Verify that the query still holds the old row,
  press Enter at the actual focus target and check for any dialog, including
  hidden ones. Check the heading, the absent stale actions and the usable
  companion. Move focus to the companion before releasing the read and verify
  that focus, the single write and historical transactions survive.
- Fail that read and retry after a synthetic external restore. The newer
  version must reappear without a second write. In a separate case, verify
  that a failed read leaves a replacement draft intact. Cancel that draft,
  return to Attendees and check that the old cached row has no Delete action.
- Delete the two tickets in the same booking one at a time and fail each
  admin booking read. Verify two distinct read failures, both original lines
  still in the cache and neither stale action on screen. Check both version
  increments, the exact writes, payment allocations and order history. The
  second synthetic reply models removal and version advancement only.
- In `AdministrationFreshness.test.tsx`, the accordion delete/restore fixture
  now checks the submitted version and increments it on both writes. The
  empty list must retain a usable focus target before Restore.

Offline Chromium reproduced the stale confirmation on the original Dev
bundle at three desktop delays (100, 380 and 1,200 ms) and one narrow-screen
delay (380 ms). All four cases kept the dialog closed with the fix. Additional
checks included removing the last ticket and scrolling far down a 22-row
list. On both 1,500 and 390 CSS-pixel viewports the heading came into view
and Tab reached Attendees. These local checks used synthetic responses and
blocked external traffic. They establish no live or physical-device outcome.

## Direct Restore and Edit during refresh (#650)

The offline regression starts on merged #780 (`98258298`). It uses the
**Restore ticket** button on Removed and the **Edit ticket** button on
Attendees. The administrator changes both the name and dietary note. The
test acknowledges one write, then holds the following
`ListEventBookingsForAdmin` read. The cache still has attendance version 4.
The synthetic attendance record has advanced to version 5, while the
booking revision stays unchanged.

Both Enter cases fail on that baseline. Focus returns to the old row action.
Pressing Enter reopens the editor with the original values and an enabled
submit button. It stays open after the updated booking reaches the cache
and the list renders the change. After Edit, Delete is also available on
the old row during the wait. The test never submits a second change.

Both cases pass with the extended guard. Pressing Enter leaves focus on
**Tickets & attendees** and no dialog opens. The comparison cases move focus to a
companion without pressing Enter and open the fresh member editor after
refresh. Failed-read cases check the stale cache, blocked actions and a
read-only retry. The accordion fixtures check the submitted version and
advance it on successful edits. The picker test deliberately retains an
old removed row and reselects the member after Restore.

One synthetic case commits two edits to the same ticket in order, advancing
the attendance version from 4 to 5 to 6. A read publishes version 5 while
the first reply is held. The test dispatches a click on the hidden Edit
button to replace the editor behind a blocking dialog. It delivers the
second reply first and fails the booking read after each reply. Neither
reply may expose Edit or Delete on cached version 5. A read-only retry
makes version 6 actionable without another write.

Additional cases replace the pending editor with an unsaved ticket-type
draft or retire the session before the reply. They check draft fields,
keyboard focus, hidden alerts and, on retirement, rejection by the session
wrapper and no late reads, refreshes, cache changes or repeated writes.
The booking checks include the companion, allocations and historical orders.

The routed jsdom cases use synthetic identity and transports. The picker
test uses mocked hooks and callables. Separately, eight offline Chromium
simulations exercised the local Dev-mode build with synthetic responses.
At 1,500 and 390 CSS pixels wide, each direct action was followed by Enter
while the read was held, then either focus on a companion or a draft in
the companion's editor. Focus, draft contents and the saved member values
survived refresh. Each case sent one simulated write. These checks do not
cover a full remount, a physical phone, live authorization or real payments.

## Original departure fix in #779

The remaining sections describe the original ownership work and its historical
validation counts. Its return-to-opener rule now has the confirmed-action
exception above. The original frontend fix starts at merged #778,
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

The admin caller replaces MUI's automatic focus restoration with restoration
to its original opener only when the original task/session is current, no
replacement attendance dialog owns the surface, the opener remains visible
and enabled, and another element has not taken focus. The organiser caller,
`MemberTicketsManager`, supplies no replacement callback and retains MUI's
normal restoration. The admin Add-ticket picker remembers its original Add
ticket button so that cancelling the subsequent Restore dialog can return to
that still-connected control instead of the removed picker button.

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
  old ACK. A capture-phase focus-event listener is armed before replacement;
  observed targets must remain inside the new modal's presentation root
  (including its focus sentinels) through opening and acknowledgement. This
  detects transient focus leaving even if the focus trap later repairs final
  focus. It does not observe browser paint or operating-system focus. The
  listener is removed before deliberate Cancel. This deliberately dispatches
  the real parent selection handler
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

Three additional caller tests cover organiser Edit/Delete Cancel and the admin
Add ticket → select user → Restore → Cancel path. They use real dialog/caller
components with their existing mocked API/query-hook fixtures; they do not
inherit the main cohort's real callable/session wrapper or installed SDK/cache
coverage. Each asserts the original opener's focus and no mutation.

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
from this execution boundary. At reviewed head `25c0996`, eighteen related suites
passed **335/335**,
including the ten focused cases and the existing Add-user/restore-picker suite.
Root lint and TypeScript/Vite build passed. Full frontend coverage passed
**178 files / 2,042 tests**, with configured thresholds met. Raw coverage and
fault-control results are retained with the PR evidence. Functions and
real-browser acceptance are outside this frontend-only local validation.

Development runs are retained separately: the initial nine cases passed; adding
ordinary Cancel exposed a focus-cleanup ordering failure (9/10), corrected by
deferring guarded restoration until MUI releases its hidden ancestors. The lint
ref-capture correction and the alternate restore-picker owner conversion also
precede the final suites/build. Both serial control cohorts are retained; the
final cohort runs after that restore-entry correction.

At that head, five targeted ownership cases failed against both old runtime files, at the
intended missing-dialog, retained-dialog or enabled-control assertions. Of seven
new serial fault controls, six are caught: skipped retirement, unconditional
replacement closure, reuse of the row key, retirement after refresh, old success
feedback in a newer editor, and missing ordinary Cancel focus restoration. Each
mutation is restored byte-exactly, without an overall timeout or load error.
At `25c0996`, re-enabling MUI's automatic restore alone survived the unrelated
ticket-type draft case because the original Delete opener had already left
the page. The earlier explanation that a focus trap might repair a transient
move in that case was speculative; no move was observed there. The same-URL
replacement case keeps the old opener connected and is the discriminating
boundary for transient focus. Historical controls and their results remain
unchanged in the original archive.

## Focus review follow-up

Independent review found two regressions in `25c0996`: disabling MUI restoration
for the organiser caller that supplies no replacement, and capturing a picker
Restore button that disappears rather than the original Add ticket button.
The conditional default and explicit return target correct those paths. The
owner-retirement, session, refresh and transaction code remains unchanged by
this follow-up. New caller checks distinguish both regressions, and the
same-URL capture-phase assertions strengthen the previously final-focus-only
tests. Follow-up validation and controls are retained separately from the
original sealed evidence; simulated DOM focus is not live browser acceptance.

The follow-up passes **18 related files / 338 tests**, root lint and the
TypeScript/Vite build, and full frontend coverage **178 files / 2,045 tests**
with thresholds met. The three new caller cases fail on `25c0996` at focus
assertions and pass on the pre-PR runtime. Four focused faults are caught:
disabling the organiser default, losing the picker return target, enabling
automatic admin restoration, and removing the combined focus guards. For the
last two faults, the previous same-URL cases pass while both revised cases
fail at the capture-phase focus assertion. There are no overall timeout,
loading or unhandled-rejection catches; all mutations restore exact bytes.
This does not isolate every individual focus guard. Picker Cancel tests final
return focus, not transient focus during the picker-to-Restore handoff.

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
