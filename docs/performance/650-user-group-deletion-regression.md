# Departed whole user-group deletion (#650)

This offline cohort starts at merged #776 source
`4152aafe5bfd255f3cc1a722eb0304523b68951e`. It covers `DeleteUserGroup` from
the User Groups screen, rather than the membership-only operation in the
[previous cohort](650-user-groups-membership-removal-regression.md). The
existing runtime passes the five cases; no application defect, runtime fix or
deployment is claimed.

The following [departed booking-approval cohort](650-departed-booking-approval-regression.md)
starts at merged #777. It is separate evidence for affected booking, attendee
and administration views, without expanding the group-deletion cohort's scope.

## Operation and synthetic state

`UserGroups.departedDeletion.test.tsx` renders the real expanded group row and
its named Delete action. The confirmation must name the group/consequences,
focus Cancel and send no write before confirmation. Exactly one
`DeleteUserGroup({ id })` is held while the caller leaves administration. The
test retains the actual pending button when its label changes to Deleting.

The matching `userGroup_delete` reply models a confirmed deletion: the group
and its membership/purpose projections disappear, while the user account,
section and event remain. Acknowledgement IDs are a fixture property, not
client validation. There are no ticket types referencing the group. These
controlled replies establish no SQL cascade behavior, transaction enforcement
or live deletion acceptance.

Installed Data Connect SDK/cache, generated references, authoritative hooks,
shared invalidation, callable/session wrappers, Home/navigation/event views
and the replacement Create Section editor remain real. Configuration,
administrator identity/claim and final transport replies are synthetic.
Unexpected operations and external I/O fail.

## Five cases and actual refresh boundary

1. Prime Home, navigation, summaries and event content; confirm deletion, then
   return to warm Home before acknowledgement. Pre-acknowledgement data is
   reused. Completion refreshes the group list and shared access, retires
   group-derived cards/navigation and summaries, and rejects late summary
   reseeding. SDK/application list caches exclude the group without another
   transport read.
2. Reopen the event while deletion is held and remain on that route through
   completion. Navigation loss causes one authoritative metadata recheck;
   administrator viewing remains allowed. A stepped observation then requires
   continued event visibility, the same route and no extra recheck.
3. Replace administration with an unsaved Create Section editor. Dialog
   identity, route, name, description and enabled Create survive completion
   and the exit observation. The draft survives SPA departure/revisit and is
   never submitted.
4. Retire to signed-out before acknowledgement.
5. Replace the UID before acknowledgement. In both retirement cases the
   synthetic write commits once but the real mutation wrapper rejects with
   `SessionChangedError`. The replacement runtime stays installed during a
   stepped observation before checking activity, SDK navigation/membership/
   detail/list data, old application group-detail/list caches, replacement
   group-detail/list/navigation/summary caches and the replacement draft.

The handler forces `ListUserGroups` and shared access refresh after the write.
The tests await both actual paths and require a new post-acknowledgement list
transport observation with the group absent. Source uses `Promise.all`; these
assertions establish both outcomes, not parallel admission.

An immediate `GetUserGroupById` refresh or eager detail-cache purge is not
required. Case 1 explicitly revisits the real administration route with the
old expanded-group state. That authoritative detail read returns null, the
empty list renders, and SDK/application detail caches contain null without
another read. This later observation is separate from immediate deletion
effects; no freshness claim is made for an unused cache-preferring detail
reader before revalidation.

## Boundaries

The operator retains administrator authority. Removing group-derived access
must recheck the event, not manufacture denial when its callable still allows
viewing. No permission, verification, session, draft or application-runtime
rule changes. Event, editor and retirement observations use twelve 50 ms
real-timer `act` steps: bounded checks, not paint/latency SLAs or guarantees
for arbitrary future work or changes near the window's end.

Other users, alternate/status grants, own-authority version changes, failed
deletion/read recovery, aggregate preferences, ticket/managed-ticket deletion
effects, other editor options and live server authorization remain outside
this cohort. Prior qualified live results and older offline scopes are not
expanded. #650's global freshness criterion stays open; no performance gain
is claimed.

## Validation records

Node 24.22.0; dependencies installed from the offline cache with lifecycle
scripts disabled. Tests, controls, lint and build use the repository warning
wrapper under external-network and credential-directory denial. Exact results,
source bindings and canonical patches are retained in separate local evidence.
No live browser, application/Google call, fixture or deployment is involved.

- Corrected standalone journey: **5/5**; twelve related group/membership/
  administration/access/cache/session suites: **178/178**.
- Root lint and TypeScript/Vite build pass. Full frontend coverage, Functions
  tests and real-browser acceptance were not rerun for this test-only change.
- Eight faults are caught, with runtime/test bytes restored and hash-checked
  after each:

| Fault | Relevant failures |
| --- | ---: |
| Delete the wrong group ID | 5 |
| Skip the forced post-write group-list refresh | 3 |
| Update the SDK list while bypassing its application cache | 1 |
| Skip shared access refresh | 3 |
| Retain obsolete summaries | 1 |
| Skip the mounted-event metadata recheck | 1 |
| Wrongfully deny the allowed event 400 ms after recheck | 1 |
| Drop the mutation's post-completion session fence | 2 |

The delayed-denial control selects one open-event case in a fresh process.
Teardown records one schedule/callback before cleanup; the failure is its
post-observation heading assertion. All other controls fail relevant argument,
read-count, cache, metadata or promise-rejection assertions. No overall test
timeout, load/syntax error or teardown failure explains a catch. Independent
read-only review found no blocking issue after narrowing the cache-snapshot
wording to the values actually compared.

The first run reached the held mutation, but its assertion looked for Delete
after the button label had changed to Deleting. Capturing that button before
clicking fixes the locator without altering the application. Initial reports,
log and source remain separate; corrected standalone, control and related
validation runs use the final source. Existing diagnostics and the Firebase
mixed-import notice remain raw, not relabelled as absent.
