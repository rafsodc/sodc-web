# #650: bounded member-Auth verification

Directory entry and Refresh now allow at most **two Auth batch lookups in flight
per request**, with at most 100 identifiers in each batch. Every successful
request still verifies its entire candidate population with fresh Auth reads.
There is no positive/negative verification cache, response sharing or new retry.

The change overlaps independent lookup round trips. For illustration only, nine
invented 200 ms batches take 1,800 ms sequentially and 1,000 ms with two workers.
That is a scheduling model, not a measured Firebase speedup or a live percentage.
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

Once a worker observes an error it stops admission of queued batches. Already
started lookups are observed and drained before the request settles; the SDK
offers no cancellation option on `getUsers`. Consequently, a failed request can
have one more lookup already running than under sequential dispatch, and waiting
for that lookup can delay the error response. A slow failing batch can also let
the other worker complete several later batches before the failure is observed;
a failed request may therefore perform more total Auth work than sequential
dispatch. The two-call limit bounds concurrent work, not total work before an
unobserved failure. No partial directory is returned.
The first observed rejection is retained, including an undefined rejection;
concurrent failures can change which batch is observed first.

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

## Validation and rollout

Tests use the real installed callable wrappers and authorization/merge/privacy
code, with synthetic transport boundaries. They enforce the two-call cap and
replenishment using deferred promises rather than wall-clock deadlines. They also
cover ordering, candidate coverage, missing/unverified users, request isolation,
fresh repeated verification, failed-batch admission/drainage, unchanged failure
envelopes and denied callers producing no roster Auth reads.

The [directory dependency probes](650-member-directory-backend-probes.md) preserve
their population, privacy, access and sentinel assertions while replacing the
old sequential-only ordering requirement with a bounded two-worker requirement.
Full Functions coverage, the separate backend probes, lint/build, deployment-safety
checks and offline SDK endpoint-manifest equality are required before review.

Local validation on Node 24.22.0 passed through the warning-failing wrapper:
Functions coverage (149 files / 2,512 tests), 31 backend probes, deployment safety
(44 files / 2,571 tests), root and Functions lint, and both builds. Offline SDK
7.2.5 discovery matches the base declaration for all 85 endpoints. The broader
editor-only Functions configuration still reports the same 88 pre-existing
diagnostics as base, after normalizing checkout paths and source line positions;
the production build passes and this change adds none.

Two calls per request is not a project-wide rate limit: concurrent invocations,
instances and callable services multiply the possible load. Success-path logical
lookup count is unchanged. Review aggregate quota/traffic headroom and throttling
behaviour before rollout; no claim is made that the available project budget has
been measured by these offline tests. Avoid a quota failure triggering an
application retry or a partial result.

Dev acceptance should repeat directory entry, Home return and Refresh with the
same roster, access and contact rules, collecting only the approved sanitized
timing payload. A one-batch Dev roster can validate compatibility but cannot
demonstrate a multi-batch speedup. Representative fixtures or later Production
observations need their own scoped plan. Review concurrent requests and failures
offline; no live fault injection, real-phone testing, email or payment is needed.
The normal guarded Functions release process and environment-specific approval
still apply. No deployment or live acceptance is implied by merging this change.

#650 stays open.
