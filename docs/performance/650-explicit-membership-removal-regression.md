# Departed explicit group-membership removal (#650)

This offline regression starts at merged #774 source
`f1a53e88225300e511c7b35d81e0a3d08d8ef7df`. It exercises a different write
from [final section ACCESS-link revocation](650-final-access-revocation-regression.md):
remove the current user's explicit group membership while retaining the group
and its section ACCESS link. No application runtime fix or deployment is
included.

## Fixture and assertions

`UserGroupMemberships.departedRemoval.test.tsx` renders the actual
`UserGroupMemberships` removal handler, Home, persistent navigation, section
and event views, and the replacement `ManageSections` Create editor. It keeps
the installed Data Connect SDK/cache, generated references, authoritative
hooks, shared invalidation, callable/session wrappers and session drafts.
Configuration, identity/administrator claim and final transport replies are
synthetic; unmodelled operations and external I/O fail.

One explicit group has no membership-status inclusion and grants section
ACCESS. The test holds exactly one `RemoveUserFromUserGroup` with the affected
user/group IDs. Its matching `userUserGroup_delete` acknowledgement removes
only that membership. The section, group and `[ACCESS]` purpose link remain.
Before release, membership and previously loaded Home/navigation/event data
remain intact and shared invalidation has not started.

Five cases establish:

1. Departure to already-warm Home before acknowledgement. Completion removes
   group-derived section/event cards and navigation, revalidates the shared
   current-user projections, retires summaries and prevents an old summary
   read from reseeding them. Cache-preferring SDK reads observe absent
   membership without another transport read; the independently primed
   section-link cache still has the original ACCESS link.
2. Reopening the event while removal is held, then remaining on that route.
   Navigation loss must start one fresh authoritative metadata recheck after
   membership disappears. **Administrator viewing remains allowed.** Merely
   leaving an old event visible cannot satisfy the required new observation.
   The direct event revisit in case 1 also retains server-authorized viewing.
3. Replacement with an unsaved Create Section editor before completion. The
   route, dialog, name, description and enabled Create action survive; the
   draft also survives SPA departure/revisit and is never submitted. Twelve
   50 ms real-timer `act` steps observe MUI's exit without batching the whole
   interval. This is bounded, not a guarantee about arbitrary later callbacks
   or an exit starting near the observation's end.
4. Session retirement to signed-out before completion.
5. Replacement with another UID before completion. In both retirement cases,
   the synthetic write commits once, but the real mutation wrapper rejects
   with `SessionChangedError`. No old follow-up read, callable, invalidation
   or replay touches either client, the old SDK projections or the
   replacement session's draft.

Completion awaits the actual shared invalidation promise, not just mutation
transport settlement. The departed manager must not restart its selected-user
`GetUserWithAccessGroups` read or show a local notice. That old selected-user
cache is deliberately not claimed refreshed after departure; the checks above
cover the shared current-user access/navigation projections instead.

## Authority boundary

The operator remains an administrator throughout same-session tests. Removing
one explicit membership does not revoke administrator authority. Navigation
and Home reflect group-derived access, while the callable remains authoritative
for the event. The fixture requires the fresh allowed result; it does not
manufacture ordinary-member denial or change verification/permission rules.

Other groups, MODERATOR grants, status-derived membership, own-authority
version changes and real server authorization remain outside this cohort.
The separate `UserGroups` removal handler, group deletion, aggregate preference
UI, failed-refresh recovery and managed-ticket consumers are also unproven by
these tests. #650's global mutation-freshness criterion stays open.

## Validation

Validation uses Node 24.22.0, the repository warning-output wrapper and an OS
policy denying external network and cloud credential-directory access. No
live browser, application, Google RPC or deployment is involved. Exact local
results and serial fault controls are retained with source bindings in the
separate evidence folder. Missing integration coverage was not treated as a
runtime defect; the unmodified runtime passes the five new cases.

- New journey: **5/5**; eight related membership/access/subscription/
  invalidation/summary/session suites: **88/88**.
- Root lint and the TypeScript/Vite build pass through the warning-output
  wrapper. Full frontend coverage, Functions tests and real-browser acceptance
  were not rerun for this test-only change.
- Six serial runtime faults are caught, with every file restored and
  hash-checked byte-exactly afterward:

| Planted fault | Relevant failures |
| --- | ---: |
| Skip access/navigation revalidation | 3 |
| Retain obsolete event summaries | 1 |
| Skip the mounted-event metadata recheck | 1 |
| Suppress administrator-authorized content after that recheck | 1 |
| Restart the departed manager's local membership read | 3 |
| Drop the mutation's post-completion session fence | 2 |

These fail navigation, summary, metadata-count, event-heading, read-count or
promise-rejection assertions respectively. No overall test timeout or
load/syntax error accounts for a caught control. Independent read-only review
found no blocking issue in the fixture, departure ordering or authority model.
Existing MUI diagnostics and the Firebase mixed-import build notice remain in
raw output; wrapper success does not claim their absence. No performance gain,
live acceptance or new application defect is established.
