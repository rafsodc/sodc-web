# Departed section ACCESS-purpose removal (#650)

The regression was recorded at `26b4e25a801c985d8b2d910716a6126e86d446d1`.
This fix makes an already-mounted section/event recheck its authoritative
metadata when refreshed navigation changes from granting current-section access
to no longer granting it. No deployment or live application call is included.

## Runtime change

`SectionDetail` remembers the last resolved navigation-access observation for
the current section. A same-section `true` to `false` transition calls the
existing `refetchSection`. Initial missing navigation, a different section and
unchanged-access refreshes do not trigger extra metadata/content reads.

The navigation projection is a recheck signal, never an authorization verdict.
The callable remains authoritative for administrator/moderator overrides. Its
existing loading state hides the old view while checking; a denied or failed
metadata result exposes the existing unavailable/retry boundary. Existing
metadata request, session and authority-epoch guards reject obsolete replies.
Denial clears verified content ownership so late event/member/list work cannot
restore the old view.

The change does not prematurely cancel a still-pending event read: if the server
retains access, it can complete normally. Unrelated navigation changes leave the
booking input mounted. A recheck that removes ordinary booking eligibility keeps
the existing booking gate and session-local draft; it does not grant permission
to submit. False-to-true access recovery remains available through existing
Retry/revisit, without adding a subscription or push system.

No callable implementation, permission rule, mutation payload, shared cache
policy, session/draft code, dependency or deployment tool changes.

## Subscription refresh coordination

The first candidate, `14048cff`, fixed the departed access-removal case but
introduced an overlap with the page's own unsubscribe refresh. Navigation and
section metadata refresh concurrently after that write. If navigation lost
ACCESS first, the watcher superseded the explicit section request; the original
waiter interpreted its superseded `null` result as failure and could leave a
false saved-change warning and a loading directory. This was reproduced offline
for a server-authorized administrator, not in Production.

The watcher remains active during subscription recovery. Each metadata request
retains its result, section/event scope, session generation and authority epoch,
plus a supersession notification. Recovery follows the latest compatible request
after navigation refresh. It races both metadata and directory waits against
supersession, so an obsolete transport need not settle before a newer denial or
result is handled. Existing request guards still decide which response may
publish view state.

A settled latest denial or failure remains failure; recovery starts no fallback
request to turn it into success. The existing read-only Retry action can load
again without repeating unsubscribe. Route/session/authority changes cannot
adopt another owner's metadata or publish old roster data or success. Busy-state
cleanup uses the current view-operation guard separately, so an authority change
does not leave Retry permanently disabled after the gate lifts. Component/section
cleanup clears and wakes the metadata descriptor. Navigation refresh itself is
still a prerequisite; its failure/timeout behavior is unchanged.

The next reviewed candidate, `348b0b90`, fenced obsolete data correctly but could
silently abandon recovery when the same user's account authority changed. This
included an update already pending when unsubscribe returned, and an update
after metadata completed while navigation was held. Neither case repeated the
write, but the page could retain an old directory or its loading state without
the saved-change warning and Retry action.

An incomplete recovery now retains that warning for the same active,
non-suspended session, page and subscription operation even when its original
authority epoch is no longer valid. The stricter authority/private-read checks
still govern reads, roster adoption and success. A fresh Retry captures current
authority and performs reads only; it never repeats the subscription mutation.
Leaving the page, retiring/suspending the session, or starting a newer operation
prevents an obsolete recovery from publishing its warning or clearing the newer
operation's busy state. The existing loading boundary may remain while recovery
is interrupted; the warning supplies the explicit Retry needed to load current
data instead of exposing the old roster as refreshed.

Subscription state and its operation token also retire when the selected-event
route changes within a section, rather than only when the section changes. This
prevents a held Retry from carrying its old warning and disabled action across
an event-route visit and back; booking and editor draft state are unchanged.

A newer allowed metadata result can still share a post-write roster request
already in progress. Recovery waits for that roster; it does not promise that
every allowed metadata supersession cancels or replaces it. A newer denial can
overtake the wait. There is no new timeout, background retry or request-count
improvement claim.

## Fixture and boundary

`ManageSections.departedAccessRemoval.test.tsx` mounts the actual section
manager, Home, navigation, section list and event detail views. It retains the
installed Data Connect SDK/cache, generated refs, callable session wrappers,
authoritative hooks, shared invalidation and session/draft ownership code.

Firebase configuration, identity, the administrator-claim hook and transport
responses are synthetic. The administrator claim admits the editor; the
synthetic member-facing transport normally grants no moderation or administrator
bypass; one explicit positive case retains server-granted administrator viewing.
This exercises client freshness, not server-side
authorization. No JWT, App Check, real role or Google service is exercised.

One explicit group starts with `[ACCESS, BOOKER]`. There is no alternate ACCESS,
MODERATOR or membership-status grant. All relevant synthetic reads derive their
purpose links from the same mutable server state. Removing ACCESS through the
actual editor must issue exactly one `GrantUserGroupToSectionForPurpose` with
`[BOOKER]`, rather than deleting the association or losing BOOKER. The state
changes only when the held installed-SDK mutation transport is released.

Actual unexpected Fetch/XHR calls and unmodelled SDK/callable operations are
recorded and asserted absent, even if application error handling catches their
exceptions. Executed suites also run under macOS network denial. The fixture
does not submit a section save, booking, payment or notification.

## Real SDK journey cases

1. Prime real Home section/upcoming-event cards, persistent navigation, section
   events and event About. Start ACCESS removal, return to Home before its
   response, and prove warm reads are reused. After completion, section/card
   visibility disappears and the summary is retired. An older summary seed
   cannot restore it. Cache-preferring installed-SDK section/navigation reads
   expose BOOKER-only state without another transport read. A direct event
   revisit reaches the existing unavailable boundary without another event
   payload read or mutation.
2. Reopen the actual event route **while removal is held**, then release it
   without navigating/remounting afterward. Require the already-mounted event
   to retire into the unavailable boundary. This distinguishes mounted content
   from a fresh revisit that correctly rechecks metadata.
3. Replace the originating editor with Create Section while removal is held.
   Its unrelated name/description, route, open dialog and enabled Create action
   survive completion, and the unsaved draft survives SPA departure/return.
   Observe another 600 real timer milliseconds before leaving that replacement
   route, so a mistakenly closed MUI dialog cannot pass while its exit is pending.
   This is a bounded observation of exit work, not arbitrary future callbacks.
4. Retire the session to signed-out while the mutation is held.
5. Retire it to another UID instead. Both retirement cases install a replacement
   lifecycle/query client and draft. The original session-wrapped mutation must
   reject with `SessionChangedError`; it may not start follow-up reads/callables,
   cancel/invalidate/remove old or replacement queries, or change replacement
   caches/draft. The synthetic server still commits the original single write.
6. Retain administrator viewing at the server while the navigation loses ACCESS.
   The metadata recheck must honor that result. The separate real booking gate
   still blocks booking without ACCESS, while the unsaved dietary draft survives
   for a later eligible revisit. Only the held synthetic purpose mutation is
   dispatched; the access restoration is a fixture-state change plus read-only
   refresh, not a second application write.
7. Change an unrelated section in the navigation response while the current
   section remains accessible. The real dietary input stays mounted, with its
   draft intact and no extra section/event callable.

Completion observes the real shared invalidation promise, not merely transport
settlement or the unrelated section-configuration save journal. The mounted
event assertion additionally allows a bounded two-second consumer/render wait.
This is a DOM freshness assertion, not paint timing or a latency SLA.

## Historical baseline: one reproduced freshness defect

On the unchanged baseline, **four cases pass and the already-mounted event case
fails its content assertion**. Home, navigation, a fresh event revisit,
replacement drafts and both retirement cases meet their assertions. When the
event is reopened before commit, its previously rendered title/content remains
after navigation has already lost the section and shared invalidation has
settled. The bounded wait still fails; there is no overall test timeout.

The synthetic server already denies a new section/event read after removal.
The fresh-revisit case demonstrates that denial can render through the actual
view. The failure concerns obsolete mounted content; it does not demonstrate
that a new server-authorized request would disclose data. This is not a
reproduced Production incident.

The original failing case remains active without `skip`, `todo` or expected-fail
annotations; it passes with this fix. The original five-case baseline remains
sealed separately as `650-section-access-removal-regression-20261229-26b4e25a`
(29 payloads, manifest `c25e04aae6a3d22a222e0edc871645333768a7b3657721516878f6a202a3bc02`).
Its failure is not rewritten or relabelled as a pass.

## Targeted request/ownership cases

`SectionDetail.accessRefresh.test.tsx` additionally keeps the real component,
callable wrappers, request/session guards and authority epochs. It uses stable
synthetic navigation-hook data and presentation/transport/configuration mocks;
the separate journey above supplies real hooks, SDK, Home/navigation and booking
presentation. Its sixteen cases cover older allowed metadata/bundles after denial,
late event success/failure, a pending event after a retained administrator grant,
unchanged-access navigation, initially/temporarily absent navigation, section
changes (including departure while navigation is unresolved), and session or
same-UID authority replacement during the recheck. This is not live
role/authorization acceptance.

The review follow-up adds mounted EVENTS-list and MEMBERS-directory denial,
loaded content hidden during a held recheck, a pending event finishing during
the held administrator recheck, and no recheck on access gain.

`SectionDetail.subscriptionOverlap.test.tsx` keeps the installed SDK, generated
unsubscribe mutation, authoritative hooks and actual subscription/directory UI.
Synthetic identity/configuration and final transports model one subscribable
MEMBER+ACCESS group. Deferred gates cover navigation-first and metadata-first
completion, newest metadata progress while the old transport is still held,
latest failure/denial with read-only Retry, a newer denial overtaking a held
roster, authority-interrupted Retry, and section/session/authority retirement.
No timing sleep or duplicate application mutation is required to establish the
overlap.
The authority follow-up adds an update already pending at write acknowledgement,
an update while navigation is held after metadata settles, and late metadata
under retired authority. Each offers read-only Retry without adopting the old
roster or repeating unsubscribe. Separate retired/suspended-session cases keep
notices suppressed. A prop-driven MEMBERS-route case switches selected-event
scope during a held Retry and returns; it tests route ownership, not subscribing
through an events UI. A dedicated old-finalizer/new-operation busy-state fault
is not claimed; that operation-token guard remains covered by code review.
Expected synthetic error logging is muted in the focused fixtures, so these are
not logging-privacy tests. Unexpected network/transport operations remain
separately recorded and asserted absent, and MUI Tooltip diagnostics stay raw.

## Validation and limits

Node 24.22.0, macOS network denial and the warning-output wrapper. Raw DOM logs
retain the existing MUI disabled-button Tooltip diagnostic; it is not suppressed
or described as a zero-warning run. The existing Firebase mixed-import build
notice also remains. Current follow-up results are recorded in the PR and its
separate sealed evidence archive.

Authority-interruption follow-up validation:

- **37/37 focused cases pass**: seven real-SDK departed-removal journeys,
  sixteen targeted access/read cases, and fourteen installed-SDK subscription
  overlap/authority/route cases.
- Full frontend coverage: **173 files / 2,007 tests pass**, **88.71% lines**,
  with all configured thresholds met. No test timeout budget was changed.
- The prior runtime `348b0b90` reproduces both newly reported authority-warning
  failures. Fresh coverage, lint, build, fault-control and CI results are recorded
  separately from that head's retained failure.
- Root lint and TypeScript/Vite build pass. Eight serial planted faults fail
  their intended assertions: missing interruption notices, notices requiring
  obsolete authority, a pending-entry return outside the finalizer, notices
  admitted after session retirement or suspension, notices after success,
  missing event-route retirement, and Retry cleanup requiring obsolete
  authority. Together with the pinned previous-head control, all nine controls
  are assertion catches, with no test timeouts or load failures. Candidate bytes
  are restored and hash-checked after each.
- The first focused wrapper invocation reported all 37 tests passing, then
  rejected the literal word "warn" in a test title as warning output. The title
  was changed without changing its assertions; the final wrapped run passes.
  The initial result remains an unsuccessful wrapper invocation, not a failed
  regression assertion or a suppressed application diagnostic.

Historical subscription-overlap follow-up validation at `348b0b90`:

- **33/33 focused cases pass**: seven real-SDK departed-removal journeys, sixteen
  targeted access/read cases, and ten installed-SDK subscription-overlap cases.
  The 75 related existing component/read cases also pass.
- Full frontend coverage: **173 files / 2,003 tests pass**, **88.74% lines**,
  with all configured thresholds met.
- Root lint and TypeScript/Vite build pass. The sealed archive records CI while
  it was pending. Its later coverage job failed: the unchanged
  `SectionEventsManager` case "persists cleared optional event content as null"
  timed out at 10 seconds (2,002 pass, one fail); the standalone frontend suite
  and the other twelve checks passed. Claude's independent re-review found
  strong evidence of runner slowness, not proof of irrelevance. That failed run
  remains failed; fresh-head CI is recorded separately.
- Pinned pre-PR runtime `26b4e25a` passes both subscription completion orders;
  reviewed runtime `14048cff` fails the navigation-first overlap assertion.
- Eight planted faults are caught by assertions, without overall test timeouts
  or load errors: skipping the watcher during subscription recovery, checking
  only selected events, clearing content ownership prematurely, showing old
  content during a recheck, rechecking on access gain, removing supersession
  wakeups, keeping Retry busy after an authority change, and dropping the
  refresh's authority-owner fence. Exact candidate bytes are restored after
  every control.
- A control-classification check initially rejected a genuine jest-dom
  `Error: expect(element).toBeEnabled()` assertion because it expected an
  `AssertionError` prefix. The raw failure and corrected classification/rerun
  remain separate records. No source defect or successful test was relabelled.

The first candidate `14048cff`, before the unsubscribe overlap was covered:

- Focused suites: **18/18 pass** (seven real-SDK journey cases and eleven
  targeted ownership/read cases).
- Root lint and production TypeScript/Vite build pass. The existing Firebase
  mixed-import build notice remains. Full coverage/CI results are recorded in
  the PR and the retained review archive.
- Eight serial fault controls fail by assertions, with zero overall test
  timeouts or load errors: original runtime, client-side denial in place of a
  server recheck, every-snapshot refetch, missing section-identity guard, stale
  metadata publication, premature cancellation of an authorized event, treating
  absent navigation as revocation, and retaining a different-route observation.
  The candidate runtime is restored byte-exact after every control.
- Initial read-only review found no remaining defect after the missing-navigation
  route observation was reset. Claude's later independent review identified the
  subscription overlap above; the initial review is a historical record, not the
  final correctness verdict. Neither review performed live-service acceptance.

The following records precede the runtime fix:

- Historical test-only baseline: **4 pass / 1 regression failure**, with the
  failure at the event-content assertion after a bounded wait.
- Historical six related existing suites: **70/70 pass**.
- The baseline's focused ESLint and production-project TypeScript (`tsc -b`)
  pass; the latter includes tests. Current validation is recorded above and in
  the PR.
- The baseline's four serial fault controls are caught by assertions: skip shared
  invalidation,
  retain obsolete summaries, close the replacement editor, and remove the
  mutation's session fence. Runtime bytes are restored and hash-checked after
  each control; no permanent runtime change is included.

The first development run used an ambiguous event-heading locator (both page
header and content have the same name); this setup failure was corrected to the
actual level-two content heading. An initial nested `sandbox-exec` invocation
was rejected before test execution; subsequent test commands applied OS network
denial successfully. Those are setup records, not passing regression runs.
An initial replacement-editor control survived because the old assertion could
observe a dialog during its exit; the bounded transition observation above was
added and catches it. The original control result is retained separately.

No physical device, live browser, other browser engine, cross-client push,
failed group refresh, aggregate preferences UI,
or all-purpose/all-consumer census is established here. In the original #773
cohort, BOOKER retention tests the partial-purpose upsert branch, not whole-link
revocation. A later test-only [final ACCESS-link revocation follow-up](650-final-access-revocation-regression.md)
adds five offline whole-link variants on the unchanged #773 runtime; it does
not expand the historical live acceptance. The existing
section-save and deletion fixes and their qualified release records are
unchanged. Wider section-purpose/group and managed-ticket assertions remain
separate work, and #650's global mutation-freshness criterion stays open.
