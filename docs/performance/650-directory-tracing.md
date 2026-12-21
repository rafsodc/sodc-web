# #650 directory callable and preflight tracing

## Live observations

**The slow first preflights are associated with service instance startup. A
separate, substantial warm POST cost remains.** This read-only investigation
made five natural directory reads in each existing administrator session, using
the member-facing directory: three entries through Home and two explicit
Refreshes. It retained ten POSTs and seven initiator-linked OPTIONS requests,
with no truncated capture. No contact dialogs or request/response bodies were
read for this tracing slice. Production showed 308 members; Dev showed six.

Both public frontend manifests still identify `6ec8bce2`. Normal browser caches,
identity, viewport and network/CPU settings were preserved. First observed does
not mean a deliberately cold Function; the startup evidence below establishes
what happened for these particular requests. This is a small diagnostic set,
not a controlled timing cohort or causal comparison of environments.

### Linked preflight and platform startup

CDP's preflight initiator relation identifies the POST it gates. For all seven
linked pairs, OPTIONS finishes before the POST's later network timing base,
with a gap of approximately 0.6–1.7 ms. The logical POST request-start event is
earlier and includes this wait; it must not be called isolated POST execution.
[CDP request timing/initiator definitions](https://chromedevtools.github.io/devtools-protocol/tot/Network/)

| First observed request | Browser OPTIONS start → finish | Platform OPTIONS latency | Same-instance startup/probe records |
| --- | ---: | ---: | --- |
| Production bundle | 2,399.8 ms | 2,066.7 ms | present |
| Production Refresh | 1,688.6 ms | 1,460.6 ms | present |
| Dev bundle | 2,656.3 ms | 2,139.1 ms | present |
| Dev Refresh | 1,753.4 ms | 1,539.8 ms | present |

Each first OPTIONS has the same instance correlation as an `AUTOSCALING` start
and a successful startup probe. The probe is shortly before browser completion;
subsequent requests reuse the corresponding instance. The three observed warm
OPTIONS take **54–115 ms in the browser and 3–9 ms in platform request logs**.
Three rapid repeat POSTs have no observed OPTIONS in their complete capture,
consistent with preflight reuse; the browser's cache contents were not inspected.

These observations support startup as the dominant first-preflight cost; they
do not measure module-by-module initialization or justify a resource change.
Cloud Run documents instance identifiers as correlations for its service logs.
Request log latency, trace spans and browser timing have different boundaries:
in these records, adding reported request latency to its timestamp places the
four first OPTIONS ends 46–235 ms before their startup-probe messages. Do not
sum those fields into an exact startup decomposition or silently repair them.
[Cloud Run log fields](https://docs.cloud.google.com/run/docs/logging),
[HTTP request latency definition](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry#HttpRequest)

### The running-service POST cost remains

All ten POST platform records match the captured service/revision/method/window.
Browser header wait below is the network timing `receiveHeadersStart - sendEnd`,
after preflight. It includes network and the whole server response path, not
isolated handler execution.

| Environment / phase | Logical POST start → finish | Linked OPTIONS | Browser send-end → headers | Platform POST latency |
| --- | ---: | ---: | ---: | ---: |
| Production entry 1 | 5,053.3 ms | 2,399.8 ms | 2,526.6 ms | 2,429.4 ms |
| Production entry 2 | 2,358.7 ms | 114.9 ms | 2,168.9 ms | 2,104.9 ms |
| Production entry 3 | 2,120.4 ms | none observed | 2,088.5 ms | 2,026.4 ms |
| Production Refresh 1 | 4,022.4 ms | 1,688.6 ms | 2,307.4 ms | 2,263.8 ms |
| Production Refresh 2 | 2,290.9 ms | none observed | 2,282.9 ms | 2,166.1 ms |
| Dev entry 1 | 3,350.5 ms | 2,656.3 ms | 689.3 ms | 625.1 ms |
| Dev entry 2 | 502.7 ms | 66.3 ms | 432.9 ms | 372.2 ms |
| Dev entry 3 | 448.8 ms | 54.4 ms | 389.3 ms | 331.8 ms |
| Dev Refresh 1 | 2,397.4 ms | 1,753.4 ms | 637.6 ms | 506.9 ms |
| Dev Refresh 2 | 397.3 ms | none observed | 391.3 ms | 343.5 ms |

All ten trace-correlated SDK verification records report **Auth VALID / App Check
VALID**. Their log markers are approximately 82–102 ms after the platform POST
timestamp on first endpoint use and 6–9 ms on repeats. These are log-marker gaps,
not measured token-validation durations or a complete middleware breakdown.
They do not identify which subsequent application dependency dominates.

Existing Cloud Trace GETs returned six sampled OPTIONS records, each with three
broad request/proxy span rows. All ten POST lookups and one unsampled OPTIONS
lookup returned HTTP 404; no POST dependency spans were available. No tracing
configuration, sampling or API was enabled. The current evidence therefore
cannot split the remaining POST time between current authority, Data Connect,
rate limiting, inheritance, member Auth batches, projection and serialization.
[Cloud Trace read API](https://docs.cloud.google.com/trace/docs/reference/v1/rest/v1/projects.traces/get)

### Encoding and measurement limits

Every observed POST is HTTP 200 over HTTP/3 with no Content-Encoding; sizes are
67,906 / 67,250 bytes for Production bundle/Refresh and 1,798 / 1,111 for Dev.
All OPTIONS return 204 and advertise POST plus authorization/content-type/
x-firebase-appcheck header names, with no observed Access-Control-Max-Age.
Header values containing credentials were neither retained nor displayed.

Six POST response-received event timestamps fall after loading-finished events.
Their negative tails stay unavailable; the raw delta is retained in the derived
results. Four valid Production event-header-to-finish intervals span 18–117 ms,
which is a different boundary from the much larger preceding header wait.
HTTP/3 connection/send timing offsets may overlap and are not summed into a
serial DNS/TLS/request breakdown. Cross-origin Resource Timing is not substituted
for these CDP timing offsets.

Both sessions are left signed in on Home with Network inspection disabled. No
observer or throttle/cache/viewport override remains. No accounts, fixtures,
business/configuration writes, emails, payments or deployments were made;
ordinary browsing/Auth/rate-limit bookkeeping was not suppressed. Physical-phone
testing is excluded by user preference.

Sanitized observations: [linked preflight records](650-directory-linked-preflight.json).
Derived timings, platform joins and bindings: [trace results](650-directory-trace-results.json).
The sealed local evidence referenced by the PR retains filtered platform data
and the reproducible internal recomputation, not raw application logs or secrets.

## Decision from this evidence

1. Prepare a separate minimal stage-timing change for the **warm POST path**,
   using the privacy constraints below. Validate it locally and release to Dev
   before considering a Production instrumentation release. Existing evidence
   does not identify a safe backend algorithm change yet.
2. Profile startup/import/initialization only as a separate question. All four
   selected Cloud Run revisions already advertise startup CPU boost; enabling it
   again is not a new fix. No minimum-instance/resource change or ongoing cost
   is approved here.
3. Evaluate transparent compression separately, with the actual callable HTTP
   path and synthetic data. It can reduce transfer, but cannot remove the warm
   POST wait or startup. See [compression support](650-directory-compression.md).
4. Keep a same-origin route as a bounded optional experiment. Removing OPTIONS
   does not eliminate container startup: the first POST can inherit that wait.
   Do not promise the observed 1.7–2.7 seconds as a net saving.

No evidence here justifies skipping verification, caching authority decisions,
lengthening private roster freshness or adding server pagination. #650 stays open.

## Source and deployment boundary

This map describes the unchanged application source associated with frontend
`6ec8bce2` and the locally installed Firebase Functions SDK 7.2.5. Fresh read-only
metadata now verifies all four selected deployed Functions are ACTIVE on Node 24,
with 256Mi memory, concurrency 80 and latest-revision-only traffic. Production
explicitly reports a maximum of 20 in both Function and Cloud Run metadata. Dev
omits that field and the revision's maximum annotation; no effective maximum is
inferred from absence. No limit was changed by this investigation.
Their revisions match the selected platform request logs: Production bundle and
Refresh are revision 00040; Dev bundle is 00085 and Refresh 00157. This establishes
which deployed resources/revisions the logs describe. It **does not establish
archive-byte, executable or local-source equality**, or independently verify the
deployed SDK version. A frontend deployment manifest also cannot establish those
backend identities. The earlier CLI reauthentication blocker is resolved.

The immediate question is where the separately observed OPTIONS and POST waits
occur. Browser request intervals, platform request duration and handler-stage
duration have different boundaries. A long interval is not, by itself, evidence
of a cold start, database delay, Auth verification delay or a frontend defect.

This document proposes no application configuration change. It does not change
CORS, token checks, permissions, rate limiting, instance limits or caching.

## Before and inside a callable request

The browser Functions SDK obtains its Auth, optional messaging and App Check
context before sending the POST. These are awaited in order in
`node_modules/@firebase/functions/dist/esm/index.esm.js:385–389`; headers are
prepared before `postJSON` at lines 613–624. Consequently, click-to-request-start
can include SDK/token work that is absent from the POST request interval.
Do not read or retain these headers or tokens to measure that interval.

Both directory endpoints specify only `region: FUNCTIONS_REGION`, which is
`europe-west2` (`functions/src/sections.ts:205,413` and
`functions/src/constants.ts:8`). The local source has no `setGlobalOptions` or
endpoint option enabling App Check enforcement/token consumption. This is a
source observation, not verification of the deployed backend.

The installed server SDK follows this order:

1. Trace context and optional initialization wrappers surround the callable
   (`firebase-functions/lib/v2/providers/https.js:150`).
2. CORS runs before the callable request wrapper. The callable's default origin
   policy is true and the advertised method is POST
   (`lib/v2/providers/https.js:117–149`).
3. **OPTIONS ends in CORS with HTTP 204 before token verification or the
   directory handler** (`lib/common/providers/https.js:377–384` and
   `cors/lib/index.js:163–180`). It performs none of the directory's authority,
   access, rate-limit, population or member-Auth work. Container/platform and
   network work can still surround it. Module initialization and the SDK's init
   wrapper can run before CORS; this is not a claim that no application startup
   code executes. Its duration does not identify that work.
4. The POST is validated and Firebase Auth ID-token and App Check verification
   run concurrently (`lib/common/providers/https.js:283–288,419–453`). App Check
   verification can perform work even when an invalid token is ultimately
   allowed because enforcement is disabled. This source behaviour does not
   establish its contribution to a particular live request.
5. The SDK decodes the request, invokes the application handler and serializes
   its result (`lib/common/providers/https.js:462–513`).

The browser's preflight and POST records must remain separate. A missing OPTIONS
in a repeated capture is an observation, not proof that CORS has been removed or
that a particular preflight-cache rule applies. Neither token verification nor
directory batching can explain time *inside* the CORS OPTIONS handler.

## Application critical paths

The initial directory uses the verified MEMBERS bundle; an explicit directory
Refresh uses the targeted callable. They have equal logical storage-operation
counts in the tested cases but different dependency ordering.

| Stage | First entry or return | Explicit Refresh |
| --- | --- | --- |
| Entry point | `getSectionForUser`, `content: "SECTION"` | `getSectionMembersMerged` |
| Current authority | `requireEnabled` then one security-state repository read | Same |
| Section access/population | Section, caller groups and caller membership status in parallel | After rate limiting: section, population, caller groups and membership status in parallel |
| Rate limiting | Ensure then consume, after access resolves | Ensure then consume before the four reads |
| Population | `GetSectionMembers` after access/rate checks | Included in the four-read group |
| Inherited membership | Optional `ServiceListUsers`, when MEMBER groups declare membership statuses | Same |
| Member Auth verification | Sequential `getUsers` batches of at most 100 merged unique candidates | Same |
| Response | Verified metadata plus a MEMBERS content result | Direct members result |

Relevant application locations:

- `functions/src/helpers.ts:20–27` and `currentAuthorization.ts:15–43`: require
  enabled/current authority; JWT claims alone never grant current authority.
- `functions/src/securityRepository.ts:7–12`: the authorization connector uses
  a separate named Admin app to avoid the SDK connector-cache collision.
- `functions/src/sectionAccess.ts:22–58`: the three parallel access reads.
- `functions/src/sections.ts:413–446`: initial/return bundle ordering and MEMBERS
  selection. Content failure retains verified metadata with an error result.
- `functions/src/sections.ts:205–219,89–134`: direct Refresh, rate limiting then
  four parallel reads and the same population merge.
- `functions/src/rateLimiter.ts:128–137`: two awaited storage operations,
  `ensureCallableRateLimitBucket` before `consumeCallableRateLimit`.
- `functions/src/sections.ts:138–198`: deduplication, explicit/status membership,
  optional full-user query and contact projection.
- `functions/src/sections.ts:64–70`: sequential Auth batches; missing or
  unverified Auth users are excluded. Failed verification returns no partial
  directory.

The generated API and authorization connectors specify `europe-west2`.
Generated query methods call the Admin Data Connect client; the client's
`makeGqlRequest` awaits its authorized HTTP client
(`firebase-admin/lib/data-connect/data-connect-api-client-internal.js:260–274`).
An operation's elapsed time can include credential acquisition, network/service
work, response decoding and SDK retries. The installed Admin HTTP client's
default retry policy allows up to four retries for selected failures
(`firebase-admin/lib/utils/api-request.js:99–106,239–259`). Logical operation
counts therefore are not physical network-attempt counts or SQL execution time.

The 308 returned Production rows do not establish how many candidates existed
before Auth filtering, the exact number of Auth batches, retry attempts or Auth
latency. The offline probes demonstrate batching/order rules, not their live
cost. See [the dependency probes](650-member-directory-backend-probes.md).

## Existing logs and attribution gaps

Read the narrow request window for the two fixed callable names and actual
revision, if available. Prefer these aggregate fields rather than complete
request/log records:

- Platform request method, status, latency, protocol and response size; retain
  OPTIONS separately from POST. Existence and exact meanings must be confirmed
  from the live entries, not assumed from source.
- Startup/system messages for the relevant revision/instance, if present. A
  temporal association is evidence to assess, not automatic cold-start proof.
- SDK `callable-request-verification` entries, whose structured
  `verifications.auth` and `verifications.app` report statuses but no durations
  (`firebase-functions/lib/common/providers/https.js:289–304`). Successful entries
  are DEBUG and may not be retained.
- Existing platform trace context can join entries transiently. The SDK logger
  adds trace metadata when context exists (`lib/logger/index.js:59–64`), but that
  does not create timed child spans for each dependency.

The direct directory handler has one success message containing section and
caller identifiers plus the returned count (`functions/src/sections.ts:215`).
Extract only the count transiently; do not retain that raw message. Successful
bundled directory reads have no equivalent application-stage timing record.
Content failures log a fixed kind/code or an error; do not export raw errors.

Current logs cannot be assumed to distinguish SDK token verification, current
authority, access queries, rate limiting, population queries, member Auth
verification and serialization. Do not subtract timestamps from unrelated
requests or independently timed systems to manufacture that breakdown.

## Minimal instrumentation proposal, only if needed

If the existing platform/request/verification records cannot explain the wait,
prepare a separate, reviewed instrumentation change. Emit at most **one
structured completion record per directory invocation**, including failures.
Use monotonic durations around existing awaits without reordering operations,
introducing retries, caching permission decisions or altering responses.

Allowed fields would be fixed entry-path/stage/outcome enums, handler total,
authorization/access/rate/population/inheritance/Auth/projection durations,
aggregate candidate/returned counts, Auth batch count and maximum batch duration.
Aggregate batch observations in memory rather than logging each batch. Failure
outcomes use a small allowlist of reason codes; unknown failures use a fixed
redacted code.

The new payload must contain **no real identifiers**: no caller/member UID,
section/group/request/trace ID, names, contacts, URLs, query arguments, tokens,
headers, profiles, response bodies or raw errors. Existing platform correlation
may be used only for transient joins outside that payload. Add discriminating
tests for field allowlisting and redaction before any release.

A handler-only timer begins after SDK token verification. The difference from a
platform request duration remains an unattributed residual containing middleware,
initialization, framework/serialization and possibly other boundary differences;
it is not an App Check duration. Do not patch installed dependencies or relax
any security check to obtain a faster sample. This proposal authorizes no code
change, deployment, new request or data mutation.
