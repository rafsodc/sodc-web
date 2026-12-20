# #650: member-directory measurements

This measures the unchanged #756 application. It adds no application/backend
optimization, private cache, permission change or deployment. Physical-phone
testing is excluded by user preference; controlled mobile results use Pixel 7
Chromium emulation, not physical Android/iOS or Safari. Xcode Simulator remains
an acceptable future option, not a requirement for this slice.

## Read-only deployed baseline

Existing signed-in administrators used the member-facing directory in Production
and Dev. Only counts, byte totals, timing marks and whitelisted response headers
are retained. Bodies were parsed transiently inside the browser tool. No member
names, contact values, identifiers, request/Auth headers, raw bodies, cookies or
credentials are saved. No contact dialog was opened. This is sanitized CUA/CDP
observation, not a raw HAR, controlled live cohort or all-member/access census.

| Observation | Returned roster | Exact whole JSON body | Resource Timing request duration | Body-end → first correct directory |
| --- | ---: | ---: | ---: | ---: |
| Production first observed entry | 308 | 67,906 bytes | 5,544.0 ms | 89.6 ms |
| Production code-warm return | 308 | 67,906 bytes | 2,473.3 ms | 47.6 ms |
| Production explicit Refresh | 308 | 67,250 bytes | 4,543.6 ms | not measured |
| Dev first observed entry | 6 | 1,798 bytes | 3,024.1 ms | 79.2 ms |

All four roster responses completed as uncached HTTP 200 POSTs over HTTP/3 with
no Content-Encoding. Content-Length equals the exact original decoded UTF-8
JSON body. CDP data-event/finished encoded totals have distinct framing/accounting
and are not substituted for body size. Cross-origin Resource Timing body sizes
are zero/unavailable, not evidence of a zero-byte response.

The initial and warm entry use `getSectionForUser(content: "SECTION")` with the
full MEMBERS bundle; Refresh uses `getSectionMembersMerged`. Leaving does not
promise a cached roster on return. The response wait includes preflight, network,
queueing and the entire server path; none is identified as isolated Auth/SQL or
Function execution time. OPTIONS observations range from about 75 ms to 3.15 s.
One Dev `responseReceived` timestamp is later than `loadingFinished` by 1.58 ms;
that header-to-finish interval is unavailable, not clamped to zero or called a
negative download. Whole Resource Timing intervals remain separately labelled.

Production renders 25 cards/page (13 pages) from its 308 returned rows. Page 2,
an invented no-match search, clearing back to page 1 and card/list switching were
checked without opening contacts or deriving a query from a real person. Those
client actions made no new directory callable. Private DTOs had null contacts
in the aggregate check. Exact ordering/search/privacy controls on invented data
are established separately below, not inferred from inspecting real names.

These are first entries in already-loaded Home documents with normal existing
browser caches and code-intent preloading, not cold-browser/cache-cleared loads.
A lightweight observer marks count-correct DOM on two animation-frame callbacks;
this is not paint/LCP or isolated React time. The observed body-end gap includes
JSON/state, sorting, rendering, code and observer work. Timing results are a few
observations on an unisolated host, not medians, an SLA or a causal before/after.

The in-page observer and Network inspection were removed/disabled afterwards.
Both existing sessions are left signed in on Home, with no audit-applied
throttle/cache override. No fixture/account/access/business/configuration writes,
emails, payments or deployments were included. Ordinary Auth/server bookkeeping
from browsing was not suppressed. The sanitized record is in
[650-member-directory-live-observations.json](650-member-directory-live-observations.json).

## Controlled protocol — fixed before the first pilot

The live roster is much larger than the previously observed Home event responses
and is currently uncompressed. Therefore **identity is the primary encoding**;
gzip is a separately labelled sensitivity experiment, not a deployed change.
The encoding choice was made from the read-only baseline before any controlled
build, pilot or final sample. Earlier design considered gzip; no such primary
cohort was run or replaced.

Use one optimized full-App build with only a build-time Functions SDK URL adapter
pointing to the page's exact loopback origin. `src/`, `functions/`, `dataconnect/`,
dependencies, runtime configuration and the production Vite configuration stay
unchanged at `6ec8bce28feb9888a63d40fa066b36f01b8f696d`.

| Capacity hypothesis | Returned verified DTOs | Displayed per page | Privacy mix |
| --- | ---: | ---: | --- |
| small | 50 | 25 | deterministic roughly half shared/private |
| medium | 250 | 25 | same rule |
| large | 1,000 | 25 | same rule |

These invented populations are capacity hypotheses, not the club's records.
The 250-row case is near, but is not calibrated to, the observed 308-row roster.
Each DTO has exactly `id`, `firstName`, `lastName`, `membershipStatus`, `rank`,
`sharesContactInfo`, `email`, `mobileNumber`. Private DTOs have both contacts null;
no raw review/Auth/group fields are sent. Stable names include surname ties and
case/whitespace search cases. All contacts are invented. Returned cardinality
does not reveal raw candidate counts or real Auth verification batches.

| Profile | Added latency | Download | Upload | CPU multiplier |
| --- | ---: | ---: | ---: | ---: |
| normal | 0 ms | unrestricted | unrestricted | 1 |
| constrained | 150 ms | 200,000 B/s | 93,750 B/s | 4 |

Primary: 3 populations × desktop/Pixel 7 × 2 profiles × 10 fresh contexts =
**120 identity samples / 1,440 phase observations**. Rotate/reverse cell order
between repetitions. A separate large/constrained/desktop gzip cohort has ten
fresh contexts. Do not pool it with primary cells or call it a matched production
compression comparison. Use a separate retained pilot, and retain failed attempts
without replacing or silently dropping samples. Never run builds/tests/other
benchmarks alongside timed samples.

The twelve phases are cold Home, first directory, page 2, name search from page 2,
shared-email search, private-email no-match, clear search, list, card, Home return,
warm directory and explicit Refresh. Require exact invented IDs/order/count,
25-row pagination, selected page/reset, current input and view mode, private
markers and shared controls on consecutive frames. The no-match string is the
selected private row's hypothetical email, so leaking it would fail the oracle.
Contact dialogs are not part of the primary timed phases.

Serve only exact allowlisted read POSTs through a native loopback HTTP server;
measured callables must never use Playwright fulfillment or a sleep standing in
for transfer. Serialize/compress each reply before navigation. Verify server
ledgers, body hashes/lengths, Resource Timing and CDP completion/address/cache
records, both globally and per phase. Initial/warm entry must include the exact
SECTION-bundle read; Refresh must include the targeted member read. Extra or
duplicate calls are reported rather than silently discarded. Client-only actions
must make no directory reads. Warm return means code-warm, not assumed roster
cache reuse.

Auth, App Check, navigation/profile Data Connect bootstrap and mobile GAPI
initialization remain strictly synthetic; all unknown remote traffic and sockets
are blocked. The existing shared fixture gains an explicit measurement-only
observer opt-out (default unchanged): MEMBERS-only Home cannot satisfy its old
event-link predicate. This avoids running an unrelated RAF loop throughout the
directory study while retaining the identity seed and strict network adapter.
The new directory observer owns readiness. New controls cover the opt-out and
the previous performance controls still run.

## Metric boundaries and decision rule

Record action → first/two-frame-correct DOM, full native response counts and exact
JSON/encoded body bytes. Use same-document Resource Timing for request wait/body
intervals and last native body-end → correct DOM. The latter includes parser,
state, filtering/sort, rendering, code and observer work; it is not React commit
time. Client-only phases have unknown/not-applicable body-end metrics, not zero.
Cold CPU deltas are unknown; same-document browser-counter windows are broader
than DOM readiness and include automation/probes. Record intent-preloaded assets
and traffic outside phase windows instead of losing them from accounting.

This establishes browser transfer/UI scaling with precomputed data, not backend
query, authorization, rate-limit or Auth latency. Local HTTP/1.1, no TLS/CORS,
offline identity and declared shaping differ from deployed HTTP/3. Gzip-9 corpus
ratios are specific to the invented names/contacts. Ten observations support
descriptive medians/ranges only; nearest-rank p95 is the maximum.

Separate [real-handler dependency probes](650-member-directory-backend-probes.md)
exercise current source through the installed Functions SDK with transport fakes.
They establish ordering, batch sizes, dedup/privacy and truthful failure, with no
invented RPC duration or cloud-speed claim. They do not validate real JWTs,
permissions/IAM, SQL semantics or production services.

Select the next bounded investigation from observed wait/transfer versus UI work.
Do not add memoization, change private freshness, bypass verification or introduce
server pagination before the evidence justifies it. Preserve privacy, session,
authorization and mutation fences. This measurement alone authorizes no backend
change or deployment; #650 remains open.

## Controlled results

Pending. The protocol above is recorded before the first controlled build/pilot.
