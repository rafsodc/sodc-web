# Ticket-type deletion across warm member views (#650)

## Scope

The close-out audit located administration deletion/recovery coverage but lacked
an integrated successful ticket-type deletion followed by warm Home, section and
member booking visits. The merged #771 regression filled that named evidence
gap for the original three cases below. Review of #771 also found deletion
lifecycle defects. This separate #650 candidate changes deletion cleanup and
focus restoration, and extends the offline regressions for those defects. It
has not been deployed.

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
   departed commit, and a cache-preferring installed-SDK event read sees the
   remaining ticket without another transport read. Return through real Home/section/event links:
   the deleted choice is absent, the surviving eligible choice is selected, and
   the unrelated dietary draft remains. Exactly one deletion is dispatched.
2. While deletion is held, replace its administration route with a new ticket
   editor. The old completion refreshes the catalogue while leaving the new
   title, price, selected access group, open editor and enabled Save intact. The
   test awaits the real refresh promises and observes another 600 virtual ms
   before checking those fields. It never saves the new draft. This original
   case establishes preservation of the replacement draft; the added lifecycle
   cases below establish that the old deletion confirmation is closed.
3. Retire the original session while its deletion is held. Mount a replacement
   session with a fresh query client, verify its booking draft starts empty,
   enter a separate draft, and warm its caches. The remote deletion still
   commits, but the old client operation rejects with `SessionChangedError`.
   Through a further 600 virtual ms, no follow-up reads or changes to replacement
   query caches, shared SDK detail/list cache or draft are observed. The fresh
   QueryClient is isolated by setup; the SDK instance remains shared. This
   bounded observation advances `setTimeout` timers only. It does not establish
   real-browser transition timing or exclude arbitrarily late scheduled work.

The same limitation applies to the 600 virtual ms in case 2: it is a bounded
`setTimeout` observation, not a browser paint or transition-timing assertion.

The lifecycle cases exercise same-event task departure while a deletion is held:

- Ticket-type deletion succeeds after a replacement ticket editor opens.
- Event deletion succeeds after a replacement event editor opens.
- Ticket-type deletion returns a domain rejection after a replacement ticket
  editor opens.
- Event deletion returns a domain rejection after a replacement event editor
  opens.
- Event or ticket-type deletion succeeds, then its departed administrative
  refresh fails while the corresponding replacement editor remains open.

These cases check that the old confirmation is released, the replacement editor
and its draft survive, and the single-mutation lock is released. Both successful
and rejected deletions also check that the replacement title retains focus and
accepts continued keyboard input after the old confirmation exits. The
rejection cases discard the departed operation's error. The failed-refresh
cases check that the rejection is consumed without the deletion's stale success
toast or "Retry refresh" action. The latter assertion includes `hidden: true`
so an action behind the replacement editor cannot escape the check. General
query errors and their separate "Retry loading" control may still appear after
a failed read. No deletion is retried.

Four ordinary cancellation cases cover Cancel and Escape for event and
ticket-type confirmations, checking that focus returns to the surviving opener
without sending a mutation. Two current-view rejection cases check that the
named confirmation stays visible through its transition window, retains the
domain error, and leaves Delete and Cancel enabled. The shared
[`ConfirmationDialog` tests](../../src/shared/components/__tests__/ConfirmationDialog.test.tsx)
also preserve automatic focus return for callers that do not opt out.

Home and section summaries do not contain ticket choices. Their event cards
remain valid; the test does not manufacture a card change or require an extra
post-commit summary request while Home is mounted. The deleted-category proof
comes from real member event reads and the booking catalogue on return.

## Runtime lifecycle fix in this candidate

Review of #771 reproduced a stuck deletion confirmation after same-event task
navigation while deletion was pending. The page preserves the same manager
instance across task changes, so the departed handler could leave its disabled
confirmation behind the replacement editor. A failed administrative refresh
after departure could also reject without being handled. Those historical
defects are addressed by this candidate, rather than by the merged #771 tests.

Both event- and ticket-type deletion handlers now share `finishDeletion`. It
releases the single-mutation lock before refresh. Cleanup applies only while
the originating event and session remain current (`isCurrentEvent`); after task
departure it closes the old delete confirmation without changing the replacement
editor, its draft or navigation. The deletion target remains available during
the MUI exit transition.

Closing the old confirmation previously let MUI restore focus to the hidden
Delete button that opened it, taking keystrokes away from the replacement
editor. The deletion confirmation now disables automatic restoration from its
first opening render; MUI captures that setting when the focus trap opens.
Other confirmation callers retain the existing default. Each deletion request
captures its opener, a distinct request identity and the exact originating
`isCurrentView` activation. After the closing transition, focus returns only
if that request and activation still own the close, the opener remains usable
and visible, and focus is still in the closing confirmation or on the document
fallback. A replacement editor that already owns focus is left alone. The
focus change does not alter session or draft ownership.

Ticket-type refresh always uses the existing `refreshSavedChange` path, which
consumes departed refresh failures without showing the deletion's own stale
toast or "Retry refresh" action to the replacement editor. This does not
suppress general query-error messages or their "Retry loading" action. A
domain-rejected deletion retains the existing error when its view is still
current. After departure, that error is discarded and the old confirmation is
released. Neither branch retries the deletion.

## Discrimination and limits

At the initial `0619c3a` candidate, the five added lifecycle cases failed against
the pre-fix runtime while the three original cases passed; all eight passed on
that candidate. Five serial fault controls (exact-URL cleanup, leaving the old
modal open, restoring the raw departed refresh, retaining the mutation lock,
and closing replacement editors) failed at relevant assertions without a test
timeout. The runtime was restored byte for byte after each control. Root lint
and the frontend TypeScript/Vite build also passed under the warning-failing
wrapper, with the existing Firebase mixed-import build notice. The historical
Node 24.22.0 full-coverage run passed **170 files / 1,962 tests** and all configured
coverage thresholds; it predates the focus changes and is not fresh validation
of this revision.

The expanded integrated deletion suite and shared confirmation suite pass
**25 focused tests**. Ten serial fault controls fail at relevant assertions,
with no test timeouts and byte-exact runtime restoration. Fresh full frontend
coverage passes **170 files / 1,970 tests**, with **88.30% lines** and all
configured thresholds met. Root lint and the production TypeScript/Vite build
also pass; the existing Firebase mixed-import build notice remains.

A loopback-only Chromium **156.0.8078.4** harness runs the real manager, MUI,
session/query code and SDK against synthetic transport replies. With every
post-write read delayed 1.5 seconds, the candidate passes **16/16** focus cases:
departed event/ticket success and rejection with continued typing or Space,
plus ordinary Cancel, Escape, rejected-then-Cancel and successful deletion.
The `0619c3a` runtime fails all eight departed-editor cases and passes the eight
ordinary cases. Neither variant attempts external access or emits an
unexpected error; the two expected domain-rejection console errors per run
are retained. Successful-deletion focus return is checked when the
confirmation exits, before refresh removes its opener. This isolated browser
harness is not live-service acceptance or validation in other browsers.

Two existing limitations remain separate, unmodified work: after a failed
administrative detail read, returning to the tickets tab can retain the deleted
ticket in the catalogue without a warning; and the mutation lock belongs to
one manager instance, so leaving the event and returning through a remount
while deletion is pending can permit another confirmation for the same item.
These are not outcomes corrected by this candidate.

This is an offline administrator-session journey with synthetic successful
access replies, not a backend authorization or live-service test. Existing
session, draft, verification and permission code remains unchanged. It does not
establish cross-device push updates, every mutation/role combination, browser
paint timing or a performance improvement. No booking is submitted, no payment
or email is produced, and no deployment is included.

#650 remains open for the broader section-purpose/group and managed-ticket
administration consumer assertions.
The global mutation-freshness criterion is not completed by this suite alone.
