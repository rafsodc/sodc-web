# #650: privacy-safe directory handler timings

This adds request-local observations to the existing directory callables. It does
not optimize their algorithms, cache private data, change permissions or change
response/error contracts. The [read-only trace](650-directory-tracing.md) found
startup-related first-preflight waits and a separate warm Production POST cost
that existing traces could not split into application stages.

The current [bounded verification implementation](650-directory-auth-concurrency.md)
allows three member-Auth batches in flight per request. It retains this payload
and all authority/privacy boundaries; the rollout records below describe the original
sequential instrumentation release.

## Scope and record

`getSectionMembersMerged` records its roster reads. `getSectionForUser` starts a
recorder only for `content: "SECTION"`: early failures are `surface: "unresolved"`
until access resolution establishes the section type. A resolved MEMBERS bundle
uses `surface: "members"`; resolved EVENTS, metadata-only and single-EVENT reads
emit no directory record. The shared name-picker population helper has no
recorder, so it emits none. The surface describes the selected roster response,
not a trusted client declaration or a permission decision.

At most one best-effort completion-log emission is attempted, using the fixed
message/schema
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
transport-error logs. This removes this application's selected legacy logs; it
does not suppress Firebase/SDK logging at the HTTP boundary. For example, an
unchanged non-HttpsError can still be logged by the SDK. Unrelated event logging
is unchanged.

This intentionally removes unexpected-error detail from the selected application
logs: the completion record keeps an allowlisted code or null, not the original
exception class, message or context. Invalid diagnostics can suppress that record
too. SDK logging applies only to errors that reach its logging boundary; errors
converted inside the callable do not gain a replacement raw-error log. This is
the privacy trade-off of the current 13-field contract. A future fixed error
category would need its own payload review.

## Stage boundaries

| Stage | Meaning |
| --- | --- |
| `authorization` | Existing enabled/current-authority check, after SDK token verification |
| `access` | Existing access resolution; on Refresh, includes its parallel read group and access decision |
| `rateLimit` | Existing sequential ensure/consume operations, in their original position |
| `populationRead` | The directory population query |
| `inheritanceRead` | Optional full-user query for inherited membership statuses |
| `mergeProjection` | Existing source selection, deduplication and privacy projection; accumulated across its synchronous parts |
| `authVerification` | Fresh member-Auth verification with at most three batches in flight per request, final verified filtering and failure drainage |
| `sectionRead`, `callerGroupsRead`, `callerStatusRead` | Individual Refresh parallel reads; bundled access does not instrument them separately |

Stages can overlap: Refresh's `access` contains its four child reads, and
`authVerification` contains Auth batches. **Do not sum stages into total time.**
Null means no completed observation, not proof that no work occurred. For example,
bundled access subreads are unmeasured individually, and a fail-fast parallel
failure can leave another pending child null. Completion does not wait for late
storage-read siblings or change that failure ordering. Started Auth lookups are
different: the bounded verification helper drains them before it returns, so
their failure-drainage time is inside `authVerification` and the handler total.

The handler total excludes SDK Auth/App Check verification, container startup,
CORS/preflight, completion-log emission, SDK serialization and subsequent response transfer. An operation
duration includes its SDK/network/retry work; it is not isolated SQL execution.
Candidate count is recorded after merging and before member-Auth filtering. It
does not disclose individual candidates or materialize an additional roster.

All clock, count and payload checks are defensive. Invalid diagnostics suppress
that request's telemetry; throwing clocks or logger sinks do not change the
action's result/error, add retries or delay it for another logging attempt.
Recorder state is request-local and retains no member data.

## Initial instrumentation verification and Dev plan (historical)

The validation figures and Dev plan in this section belong to the original
sequential instrumentation change. Current worker-bound, replenishment and
failure-drainage regressions are described in the
[bounded verification](650-directory-auth-concurrency.md) and
[dependency probe](650-member-directory-backend-probes.md) documents.

Pure recorder tests cover exact field/stage allowlists, hostile error payloads,
invalid clocks/counts, original error identity, single emission, concurrent
isolation and logger failure. Installed-SDK handler integration tests cover
success, early authority/access errors, rate and dependency failures, partial
Auth-batch failure, private contacts, logging scope and original query ordering.
The prior dependency probes remained unchanged in that instrumentation change.

Initial local validation passed on Node 24.22.0: 148 Functions test files / 2,467
tests with coverage; root and Functions lint; Functions build; and all 27 prior
dependency probes. This includes 37 pure recorder cases, 47 handler integration
cases and entry-guard AST controls. The first full run caught test-folder/source-
guard convention failures; they were corrected without changing budgets or
weakening security assertions. The selected entry guards now have structural
checks for awaited authorization/rate checks before the protected core, including
negative controls for removed, reordered and unawaited guards.

Initial offline SDK discovery produced a byte-identical 85-endpoint manifest
against the unchanged pre-instrumentation application: no endpoint option, region, trigger,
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
No physical-phone test is needed. #650 stays open.

## Dev recovery — 20 December 2026

Dev recovery is complete for the exercised scope. Local integration
`4d4293e9835455c5584d30dd7303aa1f537cd90c` combined the reviewed #761 source
with merged #762/#763 tooling. Its production TypeScript remained byte-identical
to `198ba001`; the integration had genuine local preflight, not a separate
GitHub CI run. Preflight passed 1,900 frontend tests and 2,469 Functions tests,
lint/build, generated-SDK drift, exact configuration and template-readiness checks.

The first recovery proposal `83729fea` ended `UNCONFIRMED`: 82 deployment
fingerprints changed and the same three Functions retained their old fingerprints.
That record and its sealed evidence remain unchanged; the cause of the missing
completion evidence is still unproven. The user's explicit retry instruction
authorized one further same-scope attempt. Fresh proposal `cc39f38f` retained the
same source/build/tools, protected contracts and all 81 reset rows; only its
baseline hash moved to reflect those 82 fingerprints. The fresh exact-scope
review was by the agent under that instruction, not a claim that the user had
reviewed an unseen new hash.

The retry returned `PASS` with terminal success and a valid `COMPLETE` witness
covering all 85 Functions: 82 unchanged skips and successful updates to
`deleteMyAccount`, `finalizeSectionFileReplacement` and
`finalizeSectionFileUpload`. All 85 were ACTIVE/latest-only, with zero mismatches
in the saved guard's supported protected-setting projections.

All 81 reset maximum fields were absent in the Functions API. Separate GET-only
Cloud Run service/revision observations established current configured ceilings:
82 Functions at 20, including all 81 reset targets, and three maintenance Functions
at 1. All 85 were ready and serving latest-only traffic. These are point-in-time
configured ceilings; quotas may be more restrictive and future provider defaults
are not guaranteed. This does not establish archive/executable equality.

The existing Dev administrator's directory entry, Home return and Refresh each
settled at six of six members, with empty search, enabled Refresh and no error.
Exactly three valid 13-field/10-stage records and three HTTP 200 POSTs matched
the serial windows. Refresh's initial in-flight state was awaited without a
second click. These are scoped six-member acceptance observations, not a benchmark
or Production attribution. Home was restored signed in, with request inspection off.

The post-audit had 30 passes, zero failures, four warnings and one skip. Its
30-minute window still included eight quota-error records from the first recovery;
the bounded retry deployment window had zero ERROR records. #762 fixed the audit
summary's warning-wrapper false positive; #763 now rejects incomplete or missing
CLI completion. The successful retry recovered Dev without relabelling the earlier
failed outcomes. No Hosting, Data Connect or Production deployment, operator
business edit, fixture/account change, payment or email was performed.

Local sealed evidence, not publicly uploaded:

- Successful recovery: `.firebase/release-evidence/650-dev-recovery-complete-20261220-4d4293e-retry1/`,
  18 payloads; manifest SHA-256 `e881f55c91faa306f45fc5ed053be032b6998fe42dba1595e40c5d90bb32b8fd`.
- Preserved first recovery: `.firebase/release-evidence/650-dev-recovery-unconfirmed-20261220-4d4293e/`,
  14 payloads; manifest SHA-256 `7f3bbbec592894f22175d0da10306490a39825df987af1490b4236d731e65204`.

## Initial Dev validation — 20 December 2026 (historical)

The user approved exact proposal `a9222fa1…` for runtime source `198ba001…`:
all 85 Functions through the supported `deploy:functions` runner, preserving
application settings, secrets and schedules, with 81 reviewed provider-default
maximum resets. Of those fields, 79 were absent and the two file-finalizer fields
reported 20. Approval explicitly accepted that a reset would not guarantee 20.
There was no Hosting, Data Connect or Production deployment.

All ten triggered CI checks passed on that source. Genuine full preflight passed
and wrote its normal attestation. An extra outer warning wrapper subsequently
exited 1 because it matched the audit's literal `0 warnings` summary. The genuine
attestation was verified; no receipt, test, wrapper or deployment guard was
modified to bypass this false positive.

**The global rollout was partial.** The supported runner returned exit 0, but
Firebase reported five HTTP 429 quota notices, only 81 successful-update lines
and no final completion banner. Fresh metadata found 85 ACTIVE Functions, with
82 changed revision/build/source/update fingerprints. `deleteMyAccount`,
`finalizeSectionFileReplacement` and `finalizeSectionFileUpload` retained their
old fingerprints, so Dev was a **mixed release**: those three Functions still ran
the previous deployment's code. `unsubscribeAnnouncement` had a new revision
despite lacking a success line. Exit 0 is not evidence of an all-85 successful rollout. No second
deployment or raw retry was attempted at that stage.

At that stage, the two instrumented service revisions were:

- `getSectionForUser`: `getsectionforuser-00086-deg`.
- `getSectionMembersMerged`: `getsectionmembersmerged-00158-cil`.

The read-only all-85 comparison found zero drift in the saved guard's supported
application/managed environment, runtime/trigger, exact secret bindings, invoker,
Scheduler and secret-metadata projections, allowing only the reviewed max resets
and normal deployment provenance changes. At that stage, both unchanged file
finalizers still explicitly reported 20; the other 79 reset fields remained
absent, which did not establish their effective caps. This was not
archive/executable equality or a full IAM/Task-queue audit. Hosting still served
`6ec8bce2…`. The normal audit had zero failures
(30 pass, four warnings, one skip). A bounded diagnostic read from 12:24 to
12:35:10 UTC returned 31 ERROR records, all provider `UpdateFunction`
quota/status-8 records, with no runtime-error records returned. The audit's
20-record warning was capped, not the total. The three unchanged Functions and
`unsubscribeAnnouncement` were ACTIVE/latest-only with zero state messages.
These observations explain the warning's category, not every incomplete-update
outcome, and the partial rollout is not described as all green.

The existing administrator opened the directory, returned through Home, then
used Refresh. All three calls returned HTTP 200; every view showed six of six
members with Refresh enabled. Exactly three completion records on the new
revisions passed the exact 13-field/10-stage validation, with no invalid record.
Each had six candidates, six returned members and one successful Auth batch.
Only aggregate DOM/resource timings and allowlisted records were retained; no
member rows, contacts, arguments, headers, credentials or response bodies.
Home was restored, with no cache/throttle override or network capture left on.

[Sanitized observations](650-directory-handler-timing-dev.json):

| Read | Handler total | Authorization | Rate limit | Population read | Member Auth verification |
| --- | ---: | ---: | ---: | ---: | ---: |
| Entry | 470.2 ms | 135.5 ms | 59.9 ms | 14.9 ms | 208.6 ms |
| Warm return | 354.8 ms | 31.8 ms | 43.0 ms | 15.2 ms | 218.4 ms |
| Refresh | 429.0 ms | 109.5 ms | 45.5 ms | 40.3 ms | 216.4 ms |

Auth verification is the largest measured stage in these three six-member Dev
reads. Merge/projection took less than 1 ms. Stages overlap and are not additive;
these are serial unthrottled observations, not a benchmark, SLA or Production
attribution. Production's larger roster and batch count remain unmeasured at
this stage. No skipped verification, extra concurrency, longer private cache or
compression change follows from these observations. The instrumentation is
validated in Dev; at that stage the partial global rollout remained an operational
follow-up. The later recovery is recorded above.

## Instrumentation review follow-up (historical)

Independent review at `67a6afb…` found no defects and independently reproduced
the 85-endpoint manifest equality and full 2,467-test Functions result. It could
not access the Mac-local evidence archive, so its Dev assessment checked the
committed records' consistency rather than independently repeating live reads.

The earlier review identified a Functions-suite coverage gap: a parallel
Auth-batch mutation passed that suite at both base and reviewed head. It did not
escape all CI: #759's separate 27-probe step, configured by
`scripts/performance/member-directory-backend.vitest.config.mjs`, already caught
the mutation with six failures across the 101/200/201-member cases. That follow-up
added protection inside the Functions suite: each test held a batch open and
required the next batch to wait, for both directory callable paths. It protected
the then-existing sequential behaviour and changed no runtime source or Dev state.
All 109 focused cases passed, including 49 handler cases, alongside Functions lint
and production-config type-checking. An isolated in-memory parallel-batch control
fails both new cases immediately at the call-count assertion, without a timeout
or an edit to runtime source. An extra editor/all-tests type check caught two
new test casts, which were replaced by response narrowing; its remaining 88
diagnostics are identical to the reviewed head's baseline, ignoring line offsets.

The former Dev release hold has been cleared by the tooling fixes and successful
recovery above. The initial failures remain historical, and their records are not
reusable retry permits. After stack review/merge, Production still requires its
own fresh inventory, configured-limit observations, exact configuration review,
genuine preflight, separate execution authorization and scoped acceptance. Dev
approval and its observed limits do not transfer. No Production authorization or
further cloud action follows from this code review.
