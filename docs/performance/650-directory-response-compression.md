# #650: bounded directory response compression

The public `getSectionForUser` and `getSectionMembersMerged` exports negotiate
gzip for bounded JSON HTTP responses. Their original `onCall` handlers in
`functions/src/sections.ts` are unchanged, including caller verification,
current authority, access, rate limiting, private-contact projection and fresh
Auth lookups. The request-local limit remains three batches of up to 100 IDs.

This is an implementation change, with no deployment performed. The earlier
[transport assessment](650-directory-compression.md) remains a historical study.

## Response boundary

`functions/src/index.ts` wraps exactly those two exports with
`withDirectoryResponseCompression`. Section loading stays at its existing point
in the export order. Other exports retain their original identity. Every own
function descriptor is copied, including the SDK's non-enumerable `__trigger`
getter, `__endpoint`, `run` and `stream`; getters are not invoked while copying.
The wrapper preserves the HTTP receiver, extra arguments, return/promise identity
and thrown errors. Calling the original `run` or `stream` shortcut does not
compress an HTTP response.

Eligibility is endpoint-wide. `getSectionForUser` also returns metadata, EVENTS
and individual EVENT content; eligible large replies for those reads can be
compressed too. No request or response kind is treated as an authorization
decision, and the wrapper does not parse or alter the callable JSON envelope.

Only a single-end POST response with a JSON media type and 1,024–1,048,576 input
bytes is eligible. Express's existing encoding negotiation selects gzip or
identity. Gzip uses Node's built-in synchronous zlib at level 6, with no new
package, environment setting, retry or application log. The output replaces
`Content-Length` and adds `Content-Encoding: gzip`; `Vary: Accept-Encoding` is
merged without removing existing entries or changing `Vary: *`. Status, CORS,
cache directives and weak validators remain intact. This adds no shared-cache
policy. When no supported encoding is acceptable, the wrapper retains the
previous identity/status contract rather than introducing a new 406 response.

These paths pass through unchanged:

- Streaming writes or flushed/already-sent headers, including SDK SSE replies.
- HEAD, OPTIONS, empty responses, 204, 304 and non-JSON bodies.
- Existing content encoding, `Cache-Control: no-transform`, request/response
  ranges and strong ETags.
- Destroyed responses, unsupported body values and bodies outside the bounds.

Size is checked before creating a duplicate string buffer. Uint8Array views keep
their exact offset and length. The input bound limits compression work; it does
not cap the SDK's original serialization or the complete request's memory use.
If compression throws before headers are committed, the original end arguments
and bytes are used. End callbacks, write backpressure, repeated end calls,
disconnects and error envelopes retain the original response behavior.

## Offline evidence and first-use cost

The preceding identity-versus-gzip experiment used frozen source
`639c72239b967e9f6cce8b38b1f2658a2ea58b78`, real callable HTTP/SDK parsing and
invented authority, storage and Auth replies. All 40 matched pairs / 80 journeys
passed on the first primary attempt; eight separate pilot journeys were not
pooled. Each profile/device cell had ten pairs and balanced variant order.
Each read freshly verified 900 candidates in nine batches and returned the same
300 projected members, with three workers and synthetic Auth/storage holds of
200/10 ms.

| Read | Identity body bytes | Gzip body bytes |
|---|---:|---:|
| First Members / Members return | 64,427 | 3,961 |
| Refresh | 63,819 | 3,625 |

The combined response-body reduction was 94.01%. This highly repetitive invented
roster is not a prediction of real-member compression ratios or packet savings.
Decoded bytes, all DTOs, source order, private-contact withholding and arguments
matched exactly; server, Resource Timing and native CDP body counts agreed.

Paired median readiness differences below are **gzip minus identity**, computed
within each explicit pair before taking the median, in milliseconds:

| Profile/device | First Members | Members return | Refresh |
|---|---:|---:|---:|
| Normal desktop | +1.2 | -0.8 | -0.5 |
| Normal mobile emulation | -0.4 | +0.9 | +0.2 |
| Constrained desktop | -311.9 | -317.0 | -304.3 |
| Constrained mobile emulation | -319.4 | -313.6 | -307.4 |

The constrained profile used 150 ms latency, 200,000 download bytes/s,
93,750 upload bytes/s and 4× browser CPU slowdown. Backend Node CPU was not
throttled. Across read/device/profile cells, median encoding-thread CPU was
0.262–1.313 ms per response, median encoding wall time 0.282–1.468 ms, and the
largest observed encoding-thread CPU interval was 1.568 ms. The largest observed
synchronous encoding wall interval was 1.958 ms; wall time is the interval for
which compression blocks the service event loop. Full readiness includes
browser decompression and SDK parsing; the narrow CPU counters do not isolate
browser decompression or measure the whole request's CPU.

Those measurements used approximately 64 KB responses, not bodies at the upper
size limit. During independent review, a 1 MiB incompressible body took about
14–15 ms to compress on the reviewer's Mac. That separate host observation was
not rerun or pooled with this cohort and is not a Cloud Run bound. The 1 MiB
input cap bounds work, not latency; a larger or less compressible eligible body
can block the event loop substantially longer than the synthetic roster did.

Both experimental arms included common metadata scans and observation/startup
work. The shipped helper omits that instrumentation and uses Express methods
directly, so those timings describe the prototype, not this build's exact
startup or Cloud Run cost. Ten pairs per cell are descriptive; nearest-rank p95
is the maximum. The five phases and one-host runs are correlated. Mobile means
Pixel 7 Chromium emulation, not a physical phone or iOS/Safari.

The hash-verified local archive is
`650-directory-compression-ab-20261226-639c7223` under
`.firebase/release-evidence` (280 payloads). Its manifest SHA-256 is
`861fb4850c76f001019dd9c581e0f8c2a82415548342e08f7cc2e7429b3b48d3`;
the raw primary report SHA-256 is
`d3d8b99aba75e7c841707ca4828c5af9d81bda406b01cd0c51e776c3934e6419`.
Independent analysis reproduced the raw metrics and paired arithmetic. External
access was denied at the OS boundary; no real member data or cloud credentials
were read. The disposable localhost TLS key was excluded and removed after
preservation checks. This experiment does not establish a Production speedup.

## Permanent regression coverage

The Functions suite discovers the new tests without workflow changes:

- `directoryResponseCompression.test.ts`: byte bounds, negotiation, native
  headers/cache/status behavior, weak/strong validators, stream/flush/disconnect,
  byte encodings, callbacks/backpressure, bounded allocation and failure fallback.
- `directoryResponseCompressionHttp.test.ts`: real SDK/native HTTP and actual
  section handlers, exact success/error bodies, token dispatch and local App Check
  behavior, denied guards, fresh verification, privacy, three-slot scheduling and
  failure drainage, SSE and non-MEMBERS bundle replies.
- `directoryResponseCompressionExports.test.ts`: actual application entry,
  exactly two wrapped section exports, complete descriptor preservation and the
  85-endpoint inventory, plus native HTTP identity/gzip requests through both
  actual index exports, with external networking and secret-payload reads forbidden.

SDK manifests are semantically equal after parsing or canonical comparison:
all 85 endpoint definitions, parameters and required APIs match. Explicit index
exports can change raw JSON key order; byte-for-byte manifest JSON or its
unsorted hash is not the equality claim. The configuration guard canonicalizes
keys before hashing.

Synthetic token verifiers preserve the SDK's token-dispatch paths; they are not
proof of cryptographic token validity. The local callable declarations do not
enforce App Check; missing/invalid App Check behavior remains unchanged. Existing
entry-guard AST contracts, concurrency tests and dependency probes are unchanged.

## Correction to the historical CI-timeout explanation

The initial PR coverage run timed out a one-megabyte passthrough assertion at its
unchanged five-second budget. The first explanation over-attributed the cost to
diagnostic formatting and listing Buffer keys. Independent reviewer profiling
found that Vitest's deep iterable equality dominated: approximately one second
on that Mac, versus roughly 14–27 ms for formatting and 14–34 ms for listing
keys. These are separate host observations, not an exact decomposition or a
reproduction of the historical five-second timeout.

The revised checks avoid both deep comparison and formatting. They assert one
call, one argument and exact original-object identity, while retaining byte
bounds, no-gzip, no-Vary and no duplicate oversized-string allocation checks.
No timeout or runtime code was changed. Historical failed CI and the sealed
archive's original explanation remain unchanged; this section corrects that
explanation. Multibyte string boundary cases also distinguish byte count from
character count. The repeated-end unit case isolates a redundant defense using
a mock response; real HTTP headers and end behavior provide additional protection.

## Validation and rollout

Merging includes compression in the next Functions release from this source,
including a release made for another change. This is a manual release hold,
not a new configuration-guard exception. Before release, use the supported
Functions runner and a fresh environment-specific inventory, exact configuration
proposal, genuine preflight and execution authorization, including any instance
limit resets. No endpoint selector or raw-deploy workaround is introduced.

Validate in Dev first: identity and gzip negotiation through the deployed SDK
client, decoded results/error parity, CORS/SSE, directory first entry/return/
Refresh, fresh verification, privacy-safe timing, effective limits and available
aggregate service CPU observations. The existing handler timing ends before
serialization/compression, and the helper adds no encoding telemetry; isolated
compression CPU remains an offline measurement. Simulated devices are sufficient
for the planned browser checks.
Production needs its own review and authorization, followed by scoped acceptance;
do not infer its compression ratio or latency from the synthetic experiment.
No release, runtime call, mail, payment or Production action is authorized by
this PR. #650 remains open.
