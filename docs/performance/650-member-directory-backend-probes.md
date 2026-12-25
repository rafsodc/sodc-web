# #650 member-directory dependency probes

These offline probes exercise the current callable handlers from
`functions/src/sections.ts` through the installed Firebase Functions SDK's real
`.run` entry points. They measure **dependency counts, ordering and returned
data rules**, with no artificial RPC delays and no cloud-latency result.
The [bounded verification change](650-directory-auth-concurrency.md) retains these
rules while allowing three fresh Auth lookups in flight per request.

## Boundaries

The real `requireEnabled`, current-authorization guard, section access resolver,
rate-limit orchestration, membership merge, profile-review/contact projection
and Auth batching code execute. Logical Data Connect operations, the security
state repository and Auth `getUsers` are mocked transport boundaries. Logger
output is suppressed. Global fetch and Node HTTP/HTTPS request/get functions
throw, and each test asserts they were never called.

The test calls the SDK handler entry point rather than an HTTP server. It does
not prove JWT/App Check validation, deployment/IAM, rate-limit database
transactions, SQL behaviour, effective permissions or real network latency.
The rate-limit operations are synthetic and write no real bookkeeping.

## Distinct first-entry and Refresh paths

| Stage | First-entry bundle | Explicit directory Refresh |
| --- | --- | --- |
| Callable | `getSectionForUser({sectionId, content: "SECTION"})` | `getSectionMembersMerged({sectionId})` |
| Current authorization | One security-state repository read | One security-state repository read |
| Initial parallel reads | Section, caller groups, caller membership status | After rate limiting: section, population, caller groups, caller membership status |
| Rate-limit storage | Ensure then consume, after access resolves | Ensure then consume, before population/access reads |
| Population query | After access and rate limiting | Included in the initial four-read group |
| Status inheritance | One additional `serviceListUsers` when a MEMBER group declares statuses | Same |
| Verification | At most three Auth `getUsers` batches in flight per request, each with at most 100 unique candidates | Same |

Both paths use seven logical storage operations before Auth without status
inheritance, or eight when the merged population requires `serviceListUsers`.
Equal counts do not mean equal latency: dependencies are arranged differently.
The tests hold a section-read promise unresolved to discriminate this ordering;
they do not assign a duration to that promise.

The bundle catches a content failure and retains verified section metadata with
`content: {kind: "MEMBERS", status: "error"}`. The direct Refresh callable
rejects. Neither returns a partially Auth-verified roster.

## Cases checked

- Populations 99, 100, 101, 200, 201, 301 and 401 produce Auth batch sizes
  `[99]`, `[100]`, `[100,1]`, `[100,100]`, `[100,100,1]`,
  `[100,100,100,1]` and `[100,100,100,100,1]` on **both** paths.
  Deferred replies enforce exactly `min(3, ceil(count / 100))` simultaneous
  lookups at the initial admission and at most three throughout. The oldest
  batch remains pending while later slots independently replenish; completing
  one of those slots admits the next queued batch without waiting for the
  oldest. The response stays pending until every admitted lookup settles.
  Reversed Auth replies and out-of-order batch completion preserve the final
  population order and exact candidate coverage.
- A 501-candidate failure case starts three lookups with queued work remaining.
  Rejecting the first stops further admission, but neither callable settles
  after only the second lookup drains: the third must settle too. The bundle
  then returns a content error and Refresh rejects, with no partial roster.
- Explicit group duplicates and overlap with inherited-status users are merged
  before Auth verification; an explicit member is not discarded for a different
  membership status. The explicit record takes precedence over its inherited
  duplicate.
- Missing and unverified Auth accounts are excluded. A later failed Auth batch
  yields a content error/rejection, never an earlier successful partial batch.
- Opted-out, stale-review and missing-review contacts have `email` and
  `mobileNumber` set to null in the returned DTO. A current shared profile keeps
  the configured contacts; an absent number becomes null. Internal review dates
  are not returned.
- A 4999-row individual explicit source or inherited list is accepted and checked
  in 50 Auth batches; a 5000-row source is rejected before Auth. This is the
  existing sentinel on **each source**, not a newly asserted 5000-member limit on
  the union of several individually smaller groups.
- Unauthorized callers return no directory and trigger no Auth roster lookup.

The returned shape is exactly eight fields: `id`, `firstName`, `lastName`,
`membershipStatus`, `rank`, `sharesContactInfo`, `email`, `mobileNumber`.

## Relationship to browser measurements

The browser populations 50/250/1000 contain already-verified synthetic DTOs. Their
shared/private flags and server-null private contacts model returned data; those
row counts do not identify how many raw group candidates, inherited users or
Auth verification batches a real backend processed. Browser fixtures serve the
bundled first-entry response and the direct Refresh response over native
loopback HTTP without invented backend delays.

Browser response wait combines network and the whole callable. It cannot isolate
Auth, SQL, rate limiting or membership merging. These dependency probes establish
which work exists and how it is ordered; they cannot attribute a measured live
wait to a particular service. Simulated browser rendering/search/paging results
and offline dependency-count results must remain separately labelled.

## Reproduction

Use the locked root and Functions dependencies and Node 24, from the repository
root:

```sh
node functions/node_modules/vitest/vitest.mjs run --config scripts/performance/member-directory-backend.vitest.config.mjs
```

No full Functions suite, live invocation, backend benchmark or deployment is
required by this focused command.
