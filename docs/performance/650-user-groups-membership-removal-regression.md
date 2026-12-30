# Departed User Groups membership removal (#650)

This offline cohort starts at merged #775 source
`c05afe8ebeb1a45215ee1e1876d327ae14423a18`. It exercises removal from the
expanded **User Groups** screen, a separate handler from the per-user
membership panel covered by [#775's cohort](650-explicit-membership-removal-regression.md).
The unmodified runtime passes the five cases; no application defect, runtime
fix or deployment is claimed.

## Concrete operation and consumers

`UserGroups.departedRemoval.test.tsx` renders the real `UserGroups` component
and its expanded group/user row. It clicks that explicit user's removal icon,
accepts the real confirmation and holds exactly one `RemoveUserFromUserGroup`
with the affected user/group IDs. The synthetic acknowledgement removes only
that explicit membership; the group, section and ACCESS link remain. There is
no membership-status inclusion or alternate group-derived grant in this model.

The fixture retains installed Data Connect SDK caches, generated references,
authoritative hooks, shared invalidation, callable/session wrappers, Home,
persistent navigation, section/event views and the replacement Create Section
editor. Configuration, administrator identity/claim and final transport replies
are synthetic. Unexpected operations and external I/O fail. Matching reply IDs
are a fixture property, not an application acknowledgement-ID validation check.

Unlike `UserGroupMemberships`, this handler deliberately refreshes group detail
after acknowledgement even when the component has unmounted. Source starts
forced `GetUserGroupById` refresh and shared access invalidation with
`Promise.all`. Tests await both actual paths, but do not hold the branches
independently or prove parallel admission; serializing them also passes.
Group transport observations must be `[true, false]`
for membership before/after the write. The refreshed SDK and application group
projection must have no explicit user and still contain the group/ACCESS link,
without another cache-preferring transport read. This is an observed refresh of
the synthetic server projection, not #775's pre-write cached-link control or
proof of live server preservation.

## Five cases

1. Prime Home, navigation, section/event summaries and event content; begin
   removal, then return to Home before acknowledgement. The pre-acknowledgement
   return reuses warm data. Completion retires group-derived Home/navigation
   visibility and summaries, rejects late summary reseeding and refreshes
   current-user membership/navigation plus group-detail caches.
2. Reopen the event while removal is held and remain on that route. Completion
   must cause exactly one fresh authoritative metadata recheck with membership
   absent. Administrator viewing remains allowed. Twelve 50 ms real-timer
   `act` steps then require continued event visibility, the same route and no
   extra recheck. A direct event revisit in case 1 is also server-authorized.
3. Replace the departed screen with an unsaved Create Section editor. Its
   route, dialog identity, name, description and enabled Create action survive
   completion and a bounded stepped exit observation. The draft also survives
   SPA departure/revisit and is never submitted.
4. Retire to signed-out while the write is held.
5. Replace the UID while the write is held. In both retirement cases the
   synthetic server commits once, but the mutation wrapper rejects with
   `SessionChangedError` before either refresh path begins. The replacement
   session stays installed through twelve 50 ms real-timer `act` steps before
   inspecting activity and state. During that observation, no old follow-up
   read, callable, invalidation or replay touches either client or SDK cache.
   Old and replacement group/navigation/summary projections and the
   replacement draft remain unchanged.

The event, dialog and retirement observations are bounded, not timing SLAs or
guarantees about arbitrary future callbacks or changes near the window's end.

## Authority and scope

The operator remains an administrator in same-session cases. Losing explicit
membership removes group-derived navigation; the callable remains authoritative
for event viewing and must preserve its allowed result. No permission,
verification, session or draft rule is changed. This does not prove live
ordinary-member denial, alternate/status grants or own-authority version
changes.

Group creation/edit/deletion, removal of another user's membership, aggregate
preferences, failed-refresh/retry recovery and managed-ticket consumers are
outside this cohort. Earlier per-user-panel, section-purpose/link and deletion
evidence remains separately scoped. #650's global mutation-freshness criterion
stays open; no performance gain is claimed.

## Validation records

Node 24.22.0; dependencies installed from the offline cache with lifecycle
scripts disabled. Tests, controls, lint and build run through the repository
warning-output wrapper under external-network and credential-directory denial.
The five-case baseline and exact final validation/control results are retained
with source hashes and canonical patches in the separate local evidence folder.
No live browser, application, Google RPC, fixture or deployment is involved.

- Final standalone journey: **5/5**; eleven related group/membership/
  administration/access/cache/session suites: **173/173**.
- Root lint and TypeScript/Vite build pass. Full frontend coverage, Functions
  tests and real-browser acceptance were not rerun for this test-only change.
- Original validation at `c6efcd1` caught six planted faults, with runtime/test
  files restored and hash-checked byte-exactly after each:

| Fault | Relevant failures |
| --- | ---: |
| Reuse cached group detail instead of forcing the post-write read | 3 |
| Skip shared access refresh | 3 |
| Retain obsolete summaries | 1 |
| Skip the mounted-event metadata recheck | 1 |
| Wrongfully deny the allowed event 400 ms after recheck | 1 |
| Drop the mutation's post-completion session fence | 2 |

The delayed-denial control selects only the open-event case in a fresh process.
Teardown drains its timer before cleanup and records exactly one schedule and
callback; the failure is the test body's post-observation heading assertion,
not teardown. No overall test timeout or load/syntax error explains a caught
control. Independent read-only review found no blocking fixture, authority,
cache or scope issue.

Initial related tests and lint passed, but TypeScript rejected an unsupported
`exact` option on `findByRole`. Removing that unused option preserves the
already-exact name match. Initial reports, drivers and source are retained
separately; the final baseline, all six controls, eleven suites, lint and build
were rerun after the correction. Existing diagnostics and the Firebase
mixed-import build notice remain raw, not relabelled as absent.

## Retirement observation follow-up

Review found that immediate assertions after the old mutation's rejection
could miss later work. The added stepped observation above strengthens only
these two `UserGroups` retirement cases. It does not retroactively expand the
older #774/#775 cohorts or claim an application defect/runtime fix.

Isolated controls insert a 100 ms callback into this handler's rejection path
to re-read group detail, invalidate access or replay the removal. Each fault
runs separately for signed-out and replacement-UID cases in a fresh child,
selecting one case only. Identical teardown instrumentation drains the timer
before cleanup and records one schedule, one callback and an actual read,
access-refresh or second-write counter increase. A fired timer alone is not
counted as a discriminating control.

The original cases pass despite all six recorded effects; the revised cases
fail their no-work assertions. Runtime/test bytes are restored after every
control, and replay's extra held mutation is settled during cleanup. Follow-up
validation passes **5/5** journey cases, **173/173** across the eleven related
suites, root lint and TypeScript/Vite build. Exact results and raw controls are
retained in the separate follow-up archive. The original six controls above
remain historical results rather than a claimed follow-up rerun. Full frontend
coverage, Functions tests and real-browser acceptance were not rerun locally.

A separate [whole user-group deletion regression](650-user-group-deletion-regression.md)
exercises the group-level confirmation, list/access refresh and authoritative
detail revisit. It leaves this membership-removal cohort and its historical
qualifications unchanged.
