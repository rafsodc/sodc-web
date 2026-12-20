# #650: privacy-safe directory handler timings

This adds request-local observations to the existing directory callables. It does
not optimize their algorithms, cache private data, change permissions or change
response/error contracts. The [read-only trace](650-directory-tracing.md) found
startup-related first-preflight waits and a separate warm Production POST cost
that existing traces could not split into application stages.

## Scope and record

`getSectionMembersMerged` records its roster reads. `getSectionForUser` starts a
recorder only for `content: "SECTION"`: early failures are `surface: "unresolved"`
until access resolution establishes the section type. A resolved MEMBERS bundle
uses `surface: "members"`; resolved EVENTS, metadata-only and single-EVENT reads
emit no directory record. The shared name-picker population helper has no
recorder, so it emits none. The surface describes the selected roster response,
not a trusted client declaration or a permission decision.

Exactly one best-effort completion attempt uses the fixed message/schema
`directory.handler.timing`. Successful, denied and failed handler outcomes are
distinguished; a handled MEMBERS content outage is `content-error` even though
the callable retains its HTTP-success metadata envelope. Failed outcomes have
an allowlisted HttpsError code or null, never its message/details. Returned count
is null when no complete result was produced, rather than a misleading zero.

The payload contains only these fields:

- `schema`, `message`, `path`, `surface`, `outcome`, `errorCode` — fixed enums or
  constants, with nullable error code.
- `totalMs`, `stages` — monotonic handler and stage durations.
- `candidateCount`, `returnedCount` — nullable aggregate counts.
- `authBatchAttempts`, `authBatchSuccesses`, `authBatchMaxDurationMs` — aggregate
  lookup observations; the maximum includes failed attempts and is null if none
  started.

There are no request/caller/member/section/group identifiers, names, contact
fields, URLs, arguments, headers, tokens, profiles, response bodies or raw error
objects in this payload. The recorder accepts no arbitrary fields or strings.
Platform/Firebase logging can still attach its existing operational trace metadata
outside the payload. Existing identifier-bearing Refresh success logging is
removed; selected directory failures use the completion record instead of raw
transport-error logs. Unrelated event logging is unchanged.

## Stage boundaries

| Stage | Meaning |
| --- | --- |
| `authorization` | Existing enabled/current-authority check, after SDK token verification |
| `access` | Existing access resolution; on Refresh, includes its parallel read group and access decision |
| `rateLimit` | Existing sequential ensure/consume operations, in their original position |
| `populationRead` | The directory population query |
| `inheritanceRead` | Optional full-user query for inherited membership statuses |
| `mergeProjection` | Existing source selection, deduplication and privacy projection; accumulated across its synchronous parts |
| `authVerification` | Existing sequential member-Auth verification and final verified filtering |
| `sectionRead`, `callerGroupsRead`, `callerStatusRead` | Individual Refresh parallel reads; bundled access does not instrument them separately |

Stages can overlap: Refresh's `access` contains its four child reads, and
`authVerification` contains Auth batches. **Do not sum stages into total time.**
Null means no completed observation, not proof that no work occurred. For example,
bundled access subreads are unmeasured individually, and a fail-fast parallel
failure can leave another pending child null. Completion does not wait for late
siblings or change the original failure ordering.

The handler total excludes SDK Auth/App Check verification, container startup,
CORS/preflight, completion-log emission, SDK serialization and subsequent response transfer. An operation
duration includes its SDK/network/retry work; it is not isolated SQL execution.
Candidate count is recorded after merging and before member-Auth filtering. It
does not disclose individual candidates or materialize an additional roster.

All clock, count and payload checks are defensive. Invalid diagnostics suppress
that request's telemetry; throwing clocks or logger sinks do not change the
action's result/error, add retries or delay it for another logging attempt.
Recorder state is request-local and retains no member data.

## Verification and Dev plan

Pure recorder tests cover exact field/stage allowlists, hostile error payloads,
invalid clocks/counts, original error identity, single emission, concurrent
isolation and logger failure. Installed-SDK handler integration tests cover
success, early authority/access errors, rate and dependency failures, partial
Auth-batch failure, private contacts, logging scope and original query ordering.
The prior dependency probes remain unchanged.

Local validation passes on Node 24.22.0: 148 Functions test files / 2,467 tests
with coverage; root and Functions lint; Functions build; and all 27 prior
dependency probes. This includes 37 pure recorder cases, 47 handler integration
cases and entry-guard AST controls. The first full run caught test-folder/source-
guard convention failures; they were corrected without changing budgets or
weakening security assertions. The selected entry guards now have structural
checks for awaited authorization/rate checks before the protected core, including
negative controls for removed, reordered and unawaited guards.

Offline SDK discovery produces a byte-identical 85-endpoint manifest against the
unchanged pre-instrumentation application: no endpoint option, region, trigger,
resource setting, secret binding or API declaration changes. Independent internal
reviews found no result/error, privacy or query-order regression. These reviews
are supporting evidence, not external review or Dev acceptance.

Before Dev mutation, bind the compiled SDK manifest to the reviewed source and
confirm endpoint options are unchanged. The current guarded Functions command
targets the complete codebase, not an endpoint subset; do not substitute a raw
deploy or weaken its guard. Prepare a fresh exact Dev configuration proposal,
review its actual scope/default resets, complete genuine preflight and preserve
the existing authorization-migration receipt. The prior review/receipt does not
transfer to this commit.

Dev acceptance uses the existing administrator and directory without creating
fixtures, changing accounts or sending mail: ordinary entry, warm return and
Refresh must preserve the current roster, and matching completion records must
have only the allowlisted shape and aggregate values. Local failure tests are
separate from live acceptance; no live fault injection is implied. Correlate only
the scoped window/revision with existing platform metadata; retain no request
body, contact data, credential or raw application log dump.

This user-authorized Dev validation does not authorize Production deployment.
No physical-phone test is needed. Results and the exact Dev release decision
will be recorded after validation; #650 stays open.
