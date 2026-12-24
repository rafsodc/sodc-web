# #650: bounded member-Auth verification

Directory entry and Refresh now allow at most **three Auth batch lookups in flight
per request**, with at most 100 identifiers in each batch. Every successful
request still verifies its entire candidate population with fresh Auth reads.
There is no positive/negative verification cache, response sharing or new retry.

This change raises only the worker-limit constant from two to three. For
illustration, nine invented 200 ms batches finish in 1,000 virtual ms with two
workers and 600 virtual ms with three; one or two batches have no modeled benefit.
These are scheduling mechanics, not measured Firebase latency or a live speedup.
Actual latency depends on the SDK, network, service contention and retry work.

## Preserved boundaries

The existing caller enabled/current-security-state, security-version and section
access checks still run in their original positions. Rate limiting, MEMBER versus
ACCESS/MODERATOR population rules, inherited status, explicit-record precedence,
deduplication, per-source size sentinels and server contact-privacy projection are
unchanged. Missing or email-unverified Auth accounts are still excluded. Auth
replies are matched by UID; the final filter preserves original population order
even when replies or batches finish out of order.

The current per-member rule is Auth presence plus `emailVerified`; it does not
apply each roster account's `disabled` flag or custom enabled claim. Caller
revocation is enforced by the separate current-authorization guard. This change
does not redefine either rule or create an atomic snapshot across reads.

All worker state belongs to one invocation. The shared name-picker helper still
verifies only its requested IDs, at most 100, so it performs at most one batch.
No authority, member DTO, verification result or failure is retained for a later
invocation.

## Failure and timing

Once any worker observes an error, admission of queued batches stops. Already
started lookups are observed and drained before the request settles; the SDK
offers no cancellation option on `getUsers`. Three workers can leave two sibling
lookups running after a failure, rather than one with two workers. Waiting for an
extra slow sibling can delay the error response. A slow failing batch can also
let both other workers complete and admit several later batches before its
failure is observed. The limit bounds concurrent work, not all work admitted
before an unobserved failure. No partial directory is returned.

Fixed offline models demonstrate both costs:

| Identical batch-indexed fixture | Two workers | Three workers |
| --- | ---: | ---: |
| 1,501 candidates / 16 batches; oldest lookup fails at 800 virtual ms, other lookups take 200 ms | 5 calls admitted | 9 calls admitted |
| 1,501 candidates / 16 batches; first lookup fails at 50 virtual ms, second and third take 200 and 1,200 ms, remaining lookups take 200 ms | error/drain completion at 200 virtual ms | error/drain completion at 1,200 virtual ms |

At each virtual time, the driver settles all completions due then in original
admission order, then flushes microtasks before advancing the clock. In the first
row, the oldest failure is therefore observed before successes due at the same
800 ms. The 5-versus-9 counts depend on this 16-batch fixture and tie ordering;
different population sizes or completion ordering can admit different totals.

These are invented failure schedules, not observed Google behavior or expected
error-response times. The first observed rejection is retained, including an
undefined rejection. Starting a third batch can change which rejection is
observed first and which error reaches the existing handler; it does not change
the first-observed-error rule. Admission stops after observation, not necessarily
when the provider first encounters an error.

Bundled entry retains verified metadata and reports a MEMBERS content error on
failure. Explicit Refresh keeps its existing rejected-error contract. SDK retries
and timeouts are unchanged, with no outer retry. A timing `authBatchAttempts`
count describes logical SDK calls, not the number of underlying HTTP attempts.

The existing 13-field/10-stage timing payload is unchanged. `authVerification`
now includes the overlapping lookups, final filtering and failure drainage.
Batch attempts/successes remain counts, and `authBatchMaxDurationMs` remains the
largest individual duration. Stages overlap and must not be summed; handler time
still excludes SDK caller-token validation, startup, preflight, serialization,
transfer and rendering. See [the timing contract](650-directory-handler-timing.md).

## Offline comparison and its limits

The 24 December comparison used frozen source `0f006b49`. Its candidate changed
only the compiled worker constant from two to three in memory; no application
file or environment was changed. The actual compiled Functions entry and both
directory handlers passed 62 paired scenarios per cap, using invented storage,
authority and Auth replies. Successful member-row hashes and logical batch counts
matched. Guards, verification, request isolation, output order, contact privacy,
failure admission/drainage and the 5,000-row single-source sentinel held. The
callable `.run` boundary excludes HTTP JWT/App Check verification; that code was
unchanged, not exercised live by these tests.

A separate real-SDK experiment used the normal Auth HTTPS request path redirected
to a loopback TLS fixture, with a fixed synthetic credential. The installed
default agent, retries, serializer and parser were unchanged. Each profile used
ten alternating fresh-process pairs, with first and immediate-warm nine-batch
phases. All 40 timing processes and eight separate control processes passed; no
sample was dropped or pair omitted.

| Synthetic response hold | Phase | Two-worker median | Three-worker median | Median paired difference, three minus two |
| --- | --- | ---: | ---: | ---: |
| 100 ms | first Auth read | 538.0 ms | 330.4 ms | -210.9 ms |
| 100 ms | immediate warm | 524.3 ms | 320.0 ms | -205.9 ms |
| 15 ms sensitivity | first Auth read | 99.4 ms | 67.0 ms | -32.9 ms |
| 15 ms sensitivity | immediate warm | 87.7 ms | 54.6 ms | -33.3 ms |

Negative paired differences favor three. They are medians of matched differences,
not subtraction of the two marginal medians. Both variants make nine fresh HTTP
reads per successful timing phase. First-phase TLS connections rise from two to
three; both reuse connections for all nine immediate-warm reads. Internal SDK
retries remain separate from logical batch counts.

The timing driver is not the application handler. Its chosen response holds,
compact invented UserRecords, loopback TLS and measurement/permission hooks do
not reproduce Google RPC latency, real token refresh, queueing, CPU contention or
retry/error distributions. First phase starts after SDK initialization, so it is
not Functions/container startup. Warm means immediate same-process repetition,
not a browser revisit after pool expiry. No end-to-end or Production percentage
follows from these results.

Both experiments blocked external access at the OS level and used no real
credentials or member records. An independent local agent replayed both 62-case
application variants, audited all transport observations and replayed 12
representative transport processes. It recomputed the timing statistics and
caught ten distinct in-memory faults in 19 negative-control executions; it did
not rerun the complete timing cohort. The retained local archive (not committed)
is `.firebase/release-evidence/650-auth-cap2-cap3-ab-20261224-0f006b49/`, manifest
SHA-256 `1e2453ccda723110302728c6226e19ee6554eda360a0ddd58d63df9f01b777c6`.

## Validation and rollout

Tests use the real installed callable wrappers and authorization/merge/privacy
code, with synthetic transport boundaries. They enforce the three-call cap and
replenishment using deferred promises rather than wall-clock deadlines. They also
cover ordering, candidate coverage, missing/unverified users, request isolation,
fresh repeated verification, failed-batch admission/drainage, unchanged failure
envelopes and denied callers producing no roster Auth reads.
The cap regression holds two batches while the third worker replenishes its
slot. Failure regressions keep both admitted siblings pending after a rejection
and require every one to settle before completion or its timing record. They
also retain the third batch's first-observed error over later rejections.

The [directory dependency probes](650-member-directory-backend-probes.md) preserve
their population, privacy, access and sentinel assertions and enforce the new
three-worker bound. The timing suite retains its fixed payload/count semantics.
Full Functions coverage, the separate backend probes, lint/build, deployment-safety
checks and offline SDK endpoint-manifest equality are required before review.

The cap-three implementation passed these checks locally on Node 24.22.0, with
external networking denied by the OS and validation commands run through the
warning-failing wrapper:

- Focused concurrency, timing-handler and recorder suites: 137 tests in three
  files; the concurrency suite has 45 cases.
- Member-directory dependency probes: 35 tests.
- Full Functions coverage: 150 files / 2,524 tests, with coverage thresholds met.
- Deployment safety: 45 files / 2,632 tests.
- Root and Functions lint, and root and production Functions builds: passed.
- Offline SDK 7.2.5 discovery: all 85 endpoint declarations, required APIs,
  extensions and parameters match base `0f006b49` exactly. Of 228 compiled files,
  only `sections.js` differs; its one-byte constant change matches the prior
  in-memory candidate. Its source map and the other 227 files are byte-identical.

An independent local review ran the permanent concurrency suite in an isolated
copy, then caught ten serial faults through direct behavioral assertions, with
no timeout-based detections: cap two, cap four, batch size 101, unverified users
included, return before drainage, admission after observed failure, loss of an
undefined rejection, disabled/stale caller bypasses and cross-request caching.
The original source/test/lockfile hashes remained unchanged by those controls.
This is supporting local review, not external approval or live acceptance.
No cloud read, runtime call, preflight or deployment was performed for this PR.

Historical cap-two validation for #764 on Node 24.22.0 passed through the
warning-failing wrapper:
Functions coverage (149 files / 2,512 tests), 31 backend probes, deployment safety
(44 files / 2,571 tests), root and Functions lint, and both builds. Offline SDK
7.2.5 discovery matched the base declaration for all 85 endpoints. The broader
editor-only Functions configuration then reported the same 88 pre-existing
diagnostics as base, after normalizing checkout paths and source line positions;
the production build passed. Those figures describe that earlier cap-two change,
not this implementation's validation.

Three calls per request is not a project-wide rate limit: concurrent invocations,
instances and callable services multiply the possible load. Success-path logical
lookup count is unchanged, while the per-request in-flight ceiling rises by 50%
relative to two. The separate read-only headroom review, for the window ending
24 December at 09:00 UTC, observed a default-query meter peak of 372 units/minute
against its 180,000/minute project limit. It did not establish internal
GetAccountInfo quota mapping, per-principal headroom or burst safety. Its local
record is `.firebase/release-evidence/650-auth-headroom-20261224-0f006b49/`,
manifest SHA-256 `b2bb1b3a69a1d1ae534442a54ebf4ee04d8e94d002ef8051ddab1f4ae051befc`.
That screening supported offline research, not a live concurrency approval.
Its recommendation remains: **keep Production at two** until a separately
reviewed rollout completes its fresh checks and receives authorization. At that
review's point in time, both directory services had a 20-instance cap and 80
requests per instance. Across the two services, the nominal configured capacity
was 3,200 request slots, or up to 9,600 simultaneous logical lookups with three
workers. This is a capacity product, not observed concurrency or a safe Auth
budget, and must not be compared directly with a per-minute quota.
Refresh aggregate quota/traffic and configuration checks before any rollout;
avoid a quota failure triggering an application retry or a partial result.

Dev acceptance should repeat directory entry, Home return and Refresh with the
same roster, access and contact rules, collecting only the approved sanitized
timing payload. A one-batch Dev roster can validate compatibility but cannot
demonstrate a multi-batch speedup. Representative fixtures or later Production
observations need their own scoped plan. Review concurrent requests and failures
offline; no live fault injection, real-phone testing, email or payment is needed.
The normal guarded Functions release process and environment-specific approval
still apply. Merging puts the three-worker constant on `main`; no workflow
deploys it automatically. Any subsequent Functions release from that source that
includes the directory callables would ship three workers, even if the release
is for another change. Keep that release hold explicit for operators: do not
deploy those callables until the environment's fresh checks, guarded proposal,
preflight and separate authorization cover this concurrency change. No deployment
or live acceptance is implied by merging this change.

#650 stays open.
