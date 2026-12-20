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

**All 120 primary identity samples and ten separate gzip sensitivity samples
passed on their first attempts: 1,560 phase observations.** The separate smoke
and twelve-cell pilot passed. A temporary control served correct JSON through
Playwright fulfillment instead of native HTTP; it failed specifically at
`expected-native-directory-roster-read-required:directory`. The fixture was
restored byte-for-byte before the frozen build. No failed final sample was
dropped, replaced or rerun.

The frozen measurement commit is `7b6d10e8fe4f7b64a20a9e32cc6954edf953607f`.
Its 283-input fingerprint is `19713ecf99150e6e652010119b32a1c6e9e87d37d2b8a67a736ff59c15817ff7`;
the unchanged 270 application inputs reproduce the #756 fingerprint
`b61c669c8ca20f25a34f9697b745297ede8a1f15553141e6b522e874683f0097`.
Both final reports use the same build, profiles, layouts, Node 24.22.0 and
installed Playwright Chromium 156.0.8078.4. No builds/tests ran alongside the
timed cohorts. Host preparation/start/end observations are retained; host load
is uncontrolled. An attempted pre-cohort uptime read was sandbox-denied before
writing, so the start record is explicitly labelled shortly after launch.

### Primary identity results

Exact first-entry bundle sizes are **11,240 / 53,767 / 213,224 bytes** for
50/250/1,000 members; direct Refresh is 10,679 / 53,206 / 212,663 bytes.
Every first and warm entry uses one SECTION bundle; every Refresh uses one
direct member read. All 390 native roster responses reconcile between server,
Resource Timing and CDP, with the declared body hashes/lengths and no cache hit.
Every client-only page/search/view action makes zero native directory reads.

Medians in milliseconds, ten fresh-context journeys per row. First entry starts
at the trusted Home-card action and includes first-use section code. Warm entry
is a same-document return which still reads the complete roster.

| Members | Layout | Profile | First entry | Warm entry | Refresh | First response body-end → confirmed DOM |
| ---: | --- | --- | ---: | ---: | ---: | ---: |
| 50 | desktop | normal | 77.1 | 45.7 | 47.7 | 33.4 |
| 250 | desktop | normal | 77.7 | 46.3 | 47.8 | 34.3 |
| 1,000 | desktop | normal | 77.7 | 46.6 | 47.5 | 33.2 |
| 50 | mobile emulation | normal | 62.7 | 47.4 | 45.8 | 33.1 |
| 250 | mobile emulation | normal | 63.1 | 47.6 | 45.9 | 33.2 |
| 1,000 | mobile emulation | normal | 63.3 | 47.6 | 46.3 | 33.7 |
| 50 | desktop | constrained | 830.9 | 292.0 | 264.3 | 84.1 |
| 250 | desktop | constrained | 1,038.0 | 495.0 | 476.2 | 88.0 |
| 1,000 | desktop | constrained | 1,849.0 | 1,295.6 | 1,276.1 | 91.6 |
| 50 | mobile emulation | constrained | 837.3 | 285.5 | 257.9 | 83.0 |
| 250 | mobile emulation | constrained | 1,045.1 | 483.6 | 474.0 | 85.3 |
| 1,000 | mobile emulation | constrained | 1,854.6 | 1,295.3 | 1,273.0 | 91.9 |

The median first-entry resource body interval grows from about **214–215 ms**
at 50 members to **1,225–1,227 ms** at 1,000 under shaping. This interval includes
browser/CDP buffering and shaping; it is not pure server execution or an isolated
bandwidth formula. Body-end → first-correct DOM is about 20–22 ms normally and
78–88 ms constrained. Two-frame confirmation adds another observation boundary.
Normal first-entry readiness is almost flat over these populations. Across the
seven local page/search/view phases, per-cell medians range from about 18 to
48 ms. These frame/automation-sensitive observations do not isolate filter/sort
CPU or prove that future larger directories need no optimization.

### Separate gzip sensitivity

For 1,000 members/constrained/desktop only, gzip-9 changes the first bundle from
**213,224 to 10,321 encoded body bytes** (95.2% smaller for this repetitive
invented corpus). The direct response becomes 9,957 bytes. Median first-entry
readiness is 835.8 ms, warm entry 282.8 ms and Refresh 261.2 ms; the first body
interval is 214.0 ms and body-end → confirmed DOM is 92.4 ms.

Compare those with the separately collected identity cell above, not as paired
samples or a deployed speedup. This supports investigating compression for
larger responses. It does not establish where to configure it, the cloud cost,
real-corpus ratio, HTTP/3 behavior or the amount of the live multi-second wait it
would remove. No compression setting or endpoint changed.

### Validation and next bounded work

Local checks: **204 Node controls, 27 real-handler dependency probes, 31 existing
production-browser recovery cases, root lint and TypeScript pass**. The optimized
measurement build passes with the pre-existing Firebase mixed-import notice.
The two initial bootstrap-control assertion mistakes were corrected before the
final 204-control pass; no final cohort or readiness condition was weakened.
The full frontend/Functions/SQL coverage suites were not rerun locally for this
measurement-only change; PR CI is separate evidence.

An independently written internal postprocessor recomputes **40,560 metric and
diagnostic values**, all availability rules, medians/ranges/nearest-rank p95 and
native counts/body proofs. Root-side arithmetic separately matches all 3,744
recorded summary medians in populated cells, including unknown values. The audit
also verifies both runtime/profile/device/input definitions and source/assets
before/after processing. Its exactly-three-native-reads rule is an explicit
acceptance gate; extra reads would be retained and reported rather than silently
rerun. This is internal supporting review, not external review.

Machine-readable results with raw-report hashes and compact medians/ranges:
[650-member-directory-results.json](650-member-directory-results.json).
Detailed raw synthetic reports, pilot/control, original protocol and analysis
script are retained in the sealed local evidence archive referenced by the PR.
The protocol's original SHA-256 is
`8b315812c2ce133d0992d748ba366a3c7b66684308b562cf8f54c4e91d1e4782`.

**Next: investigate the observed live callable/preflight wait before choosing a
backend fix.** Separate connection/preflight, warm/cold callable execution,
storage and sequential Auth verification timings using a scoped tracing plan.
The offline probes identify dependencies, not their cost. Any new instrumentation
or backend deployment needs a separately reviewed change. In parallel, a bounded
compression design can establish support for larger callable responses while
preserving existing CORS/error/stream behavior. The present observations do not
justify server pagination, broad memoization, skipped verification or a longer
private-cache lifetime. #650 remains open.

### Reproduction

Use real, independent locked root and Functions installs on Node 24; no live
configuration or credentials are required. The directory builder rejects changes
to application/backend/query/dependency inputs relative to the shipped base.
Run pilots into separate new paths before the final reports, without concurrent
builds/tests during measurement:

```sh
node scripts/performance/member-directory-build.mjs --output .firebase/directory-assets
node scripts/performance/member-directory-browser.mjs --assets .firebase/directory-assets --output .firebase/directory-pilot.json --pilot true
node scripts/performance/member-directory-browser.mjs --assets .firebase/directory-assets --output .firebase/directory-identity.json
node scripts/performance/member-directory-browser.mjs --assets .firebase/directory-assets --output .firebase/directory-gzip.json --compression gzip --scenario large --profile slow --viewport desktop --repetitions 10
```

Reports and asset directories must be new; do not overwrite retained evidence.
The CI Node controls include the fixture/model/bootstrap checks, and CI runs the
separate installed-SDK dependency-probe configuration after Functions install.
