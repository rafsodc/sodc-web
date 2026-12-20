# #650: smaller Home-card read — transport experiment

This is a measurement-only prototype built on the unchanged #756 application and
the #757 capacity data. No production application, callable, Data Connect query,
permissions or deployment configuration is changed. A separate six-field Home
read is **not implemented on the backend**. The backend design and release gates
are described in [650-home-card-query-design.md](650-home-card-query-design.md).

Physical phones are excluded by user preference. Use desktop Chromium and Pixel
7 touch emulation; Xcode Simulator remains an acceptable later option, not a
requirement. This study cannot establish physical-device or Safari performance.

## Frozen comparison protocol

Compare two optimized full-App builds. Both direct the existing Functions SDK to
a loopback HTTP endpoint through the same build-only configuration transform.
The candidate additionally redirects **only Home's loader import** to
`e2e/performance/home-card-transfer/prototype.ts`. No source file in `src/`,
`functions/` or `dataconnect/` is edited. The transform refuses unexpected source
bytes and records both graphs, input hashes and resulting assets.

- **Baseline:** unchanged complete event-summary reads, including the existing
  shared Home/section cache.
- **Candidate:** per-section `getHomeEventCardsForUser({sectionId})`, returning
  `id`, `title`, `location`, `guestOfHonour`, `startDateTime` and `endDateTime` for
  events with `endDateTime >= reference time`, ordered by start. This preserves
  the current Home hook's six fields, including the currently unrendered guest
  field. Section identity/name still comes from the accessible section list.
- The candidate uses a distinct cache prefix and retains the existing 30-second
  freshness, session and authorization gates. It cannot seed the complete list.
  The prototype borrows the existing revision fence; this is not a shipping
  invalidation implementation or proof of backend authorization.
- First section navigation must obtain the complete list that Home no longer
  warms. Measure this cost and the cumulative journey, rather than claiming the
  whole Home saving is free.

Use the same deterministic four datasets as #757: small (3 sections × 10 rows),
history (3 × 100), fanout (10 × 100) and rich-history (3 × 100, 8 KiB descriptions).
Small/history have 1 KiB descriptions. There are respectively 6, 6, 100 and 6
visible upcoming Home cards. Every section includes an ongoing event. These are
capacity hypotheses, not claims about the club's population or arbitrary prose.
Dates and payloads are fixed before navigation for the recorded reference time;
browser/Auth/cache clocks continue normally.

| Profile | Added latency | Download | Upload | CPU multiplier |
| --- | ---: | ---: | ---: | ---: |
| Normal | 0 ms | Unrestricted | Unrestricted | 1 |
| Constrained | 150 ms | 200,000 B/s | 93,750 B/s | 4 |

Primary cohort: two variants × four datasets × two layouts × two profiles ×
five pairs = **160 samples**. Alternate baseline/candidate order within each pair
and rotate case order. Use a fresh browser context per sample, disabled HTTP
cache, and the same normal/constrained setup before navigation. Retain every
failed sample, fail an incomplete report and never replace it silently. Pilots
are retained separately and cannot substitute for cohort samples.

Primary responses use declared gzip compression. A separate identity-encoding
sensitivity cohort covers small and rich-history on constrained desktop, five
pairs per case (20 samples). It is not evidence about which compression policy
the deployed service uses. Compress and serialize every response before timing.

## Transport and correctness

Measured callable responses must travel through the browser's real network
stack using exact allowlisted loopback POST requests and the normal Firebase
callable encoder/decoder. They must never use `route.fulfill` or an artificial
sleep to stand in for transfer time. An independent server allowlist refuses
unexpected paths, methods, body fields, IDs or arguments; there is no external
proxy, mutation endpoint, database or credential access.

Retain server request/completion ledgers, decoded JSON and encoded response body
counts, response encoding and browser Resource Timing/CDP transfer observations.
Verify that each measured request reached the server exactly once and delivered
the planned body. Resource Timing transfer size includes protocol overhead and
must not be called JSON payload size. Native socket buffering and the CDP
profile affect observed intervals; compare the profiles, not a computed sleep.

Auth, App Check, GAPI initialization and Data Connect profile/section reads stay
synthetic and locally fulfilled through the existing strict fixture. They are
identified separately from measured HTTP callables. No real identity or cloud
request participates. The loopback SDK adapter changes the callable URL only.

Require the exact card IDs/order/count, including off-screen laid-out cards, the
ongoing events, full selected descriptions and usable section/past lists. Check
warm Home reuse and report complete-list reads on first section use. Readiness
uses consecutive frames and is DOM readiness, not paint or LCP. Preserve
trusted desktop clicks/mobile taps and existing code-intent preload behavior.

## Interpretation and decision rule

Report per-cell medians/ranges, raw marks, paired differences by pair ID, request
counts and cumulative Home → section → About transfer. Keep the first visit and
warm revisits separate. Five pairs provide descriptive evidence, not a precise
tail estimate, significance claim or production SLA.

This measures **real bytes on a simulated local HTTP transport**, not a live API
speedup. It omits TLS, cross-origin preflight, deployed compression policy,
server access checks, database query execution, cold starts, service contention
and actual mobile networks. Same-origin HTTP/1.1 also changes connection sharing
relative to the deployed architecture. The seven-sentence synthetic description
corpus has its own compression ratio. Both compression conditions must remain
prominent in any conclusion.

Recommend a bounded implementation only if the observed saving is useful after
including first-section transfer and cache costs. Do not replace the complete
section cache, weaken retirement rules, assert a live percentage or deploy this
prototype. Any shipping query remains a separate reviewed change with backend
authorization tests and ordinary release gates. #650 remains open.

## Sources for the transport method

The SDK's [connectFunctionsEmulator API](https://firebase.google.com/docs/reference/js/functions#connectfunctionsemulator)
must be configured before operations. This experiment uses that URL adapter with
its own synthetic server, not a running backend emulator.
[Playwright network routing](https://playwright.dev/docs/network) distinguishes
`continue` (real network) from `fulfill` (an intercepted response). The measured
callables use only the former.

## Results

**Completed: 160/160 primary gzip samples and both ten-sample identity cohorts
passed on their first attempts, with 1,440 phase observations.** Five pairs per
cell are descriptive evidence, not an SLA or statistical significance claim.
Normal-profile timing differences were small (roughly −6 to +3 ms for the sum of
the first three action-readiness intervals); there is no demonstrated general
speedup on that profile.

The frozen implementation is `c757f53cbc621ac92b33b7afde1973f873678324`.
Both builds use application inputs from `6ec8bce2`, fingerprint
`b61c669c8ca20f25a34f9697b745297ede8a1f15553141e6b522e874683f0097`
(270 inputs), with the declared common configuration and candidate loader
transforms. The wider 284-input measurement fingerprint is
`e3e4be3582e36966703894f2b169191a4c5d3193f5c2e4e106a93ec91700146f`.
All hashes match before and after the runs. Chromium 156.0.8078.4 / locked
Playwright 1.64.1 and Node 24.22.0 ran on the same Apple M3 Max host; background
host activity was not fully isolated.

### Actual HTTP response bodies

These are native browser-to-loopback response-body bytes, summed per section,
with the six-field projection. They are not the prior five-field estimate or a
claim about deployed compression. Request counts stay the same.

| Case | Home JSON, baseline → candidate | Home gzip body | First-three-phase gzip body |
| --- | ---: | ---: | ---: |
| small | 42,920 → 1,460 | 4,056 → 646 | 5,042 → 2,939 |
| history | 428,576 → 1,460 | 19,468 → 646 | 20,454 → 8,131 |
| fanout | 1,429,129 → 23,455 | 65,114 → 3,457 | 66,100 → 10,961 |
| rich-history | 2,578,976 → 1,460 | 75,447 → 646 | 76,686 → 27,114 |

First-three-phase means the measured Home, section and About phases, not every
request in the document. Full native accounting is separately retained. Each
sample makes seven native callable requests (fourteen in fanout); every warm
Home has zero additional summary/card reads. Auth/Data Connect bootstrap replies
remain intercepted and are not counted as native API transfer.

The complete first-section list is fetched through the existing single
`getSectionForUser` request with `content: "SECTION"`. This replaces the
baseline's 305-byte gzip metadata body with 1,612 / 6,804 / 6,823 / 25,534 bytes
for small/history/fanout/rich-history. There is no extra first-section HTTP call,
but a future real backend must also execute the missing complete-list read.

### Constrained timing trade-off

Paired medians in milliseconds, **candidate minus baseline**, matched by pair
identity. Negative is faster. The final column sums three separate readiness
intervals, excluding automation gaps; it is not elapsed wall-clock journey time.

| Case | Home, desktop / mobile | First section, desktop / mobile | Home + section + About, desktop / mobile |
| --- | ---: | ---: | ---: |
| small | +1.2 / −4.2 | +96.9 / +84.5 | **+85.9 / +77.1** |
| history | −81.5 / −68.5 | +103.8 / +99.3 | **+22.3 / +43.3** |
| fanout | −190.1 / −201.2 | +98.8 / +107.5 | **−97.3 / −98.6** |
| rich-history | −368.1 / −351.1 | +202.5 / +201.5 | **−155.5 / −146.9** |

This is the combined read/cache/chunk trade-off, not isolated causality from the
smaller DTO. The prototype also stops loading the shared `sectionAccess` client
module on Home, adding its 316-byte chunk to the first section's dependency set.
Mobile loads twelve → thirteen section assets after the tap; desktop's hover
starts the same twelve/thirteen assets just before the click. The old summary
loader folds into the section chunk. Home itself loads thirteen → eleven assets
and 276,792 → 276,492 encoded static-asset bytes. Pre-action intent work remains
explicit in the raw accounting. A production wrapper added to the existing
shared client module could retain that boundary; **its timing is unmeasured**.
Do not call the small-case regression inherent to a card-only backend query, or
subtract an assumed request latency to manufacture a corrected result.

In the separate uncompressed constrained-desktop sensitivity cohorts, paired
Home changes were −197.4 ms small and −12,901.7 ms rich-history; the respective
three-action changes were −47.8 ms and −8,514.0 ms. These much larger numbers
show why compression policy matters. They do not establish that a deployed API
is uncompressed or promise those gains. Both sensitivity cases have independently
bound reference clocks and payload hashes.

### Decision

**Do not ship this prototype as a general startup optimization.** The native
transfer saving is established for these synthetic datasets, but gzip makes the
small-case benefit negligible and the current combined prototype slows the next
task. Even with this trade-off, the largest cases retain roughly 100–156 ms of
constrained three-action improvement. Visiting further sections within the cache
window would require more complete lists and reduce the cumulative saving.

Keep the distinct six-field read as a scaling candidate. Before a shipping PR,
confirm deployed response compression and representative Home response volumes,
put its client wrapper in the existing shared module, preserve the section cache
contract, and repeat the complete journey with that actual implementation.
The existing small populated Dev baseline carried only 2,603 decoded event-list
bytes, so this study does not establish urgency at current club volumes.
Backend authorization, SQL execution, cache invalidation and deployment gates
still need the separate implementation tests in the design document. No backend
or application release is proposed here; #650 remains open.

### Follow-up: deployed Home observations — 20 December 2026

The user then authorized confirming deployed response compression and current
Home volumes, read-only. Existing signed-in administrator sessions were used on
member-facing Home in Dev and Production; no temporary accounts, fixtures or
manual API fanout were needed. Both public manifests still identify `6ec8bce2`.

| Current Home account | Accessible event sections | Event rows | Upcoming / past | Exact JSON body | Content-Encoding |
| --- | ---: | ---: | ---: | ---: | --- |
| Production administrator | 1 | 1 | 0 / 1 | **629 bytes** | absent |
| Dev administrator | 1 | 3 | 0 / 3 | **1,142 bytes** | absent |

The observed responses use HTTP/3 and are complete HTTP 200 POSTs, not cached.
Content-Length, original decoded UTF-8 JSON length and encoded/decoded CDP
data-event sums agree in each environment. These particular bodies are
uncompressed. CDP's loading-finished totals are 645/1,158 bytes and are separately
labelled framing/accounting observations, not JSON sizes or packet captures.
They must not be compared directly with the local HTTP/1.1 transfer totals.

Two fresh-document observations per environment reproduce the same payloads.
One Production capture has an event-buffer truncation flag: its completed
response/header/body observations remain valid, but it is not a complete request
census. The other Production capture and both retained Dev captures are not
truncated. A preceding truncated Dev setup trace supplied no retained payload
summary; a preceding soft Production navigation independently showed 629 bytes.
There is no timed live cohort or Production speedup claim.

**Decision confirmed for the exercised current scope: defer the new backend
query.** Both existing Home responses are too small to justify this additional
API/cache path. Absence of compression on these small bodies does not prove
compression is disabled globally, a threshold or what would happen with a large
response. One account per environment, no upcoming events and one accessible
event section do not represent every member/access group or future workloads.
Larger-response compression remains untested without inventing live data; it is
not necessary to justify deferral at the observed sizes.

Only aggregate counts/byte lengths and four whitelisted response headers were
retained in [650-home-response-observations.json](650-home-response-observations.json).
Bodies were counted transiently within the browser tool; no event text, IDs,
personal fields, request/Auth headers or credentials were saved. This record is
a sanitized CUA/CDP transcription, not an independent HAR. Network inspection is
disabled, and both existing sessions remain signed in on Home. No throttles or
cache overrides were applied by the audit, and there were no operator business
or configuration writes. Ordinary Auth/server bookkeeping may remain.
The separate local evidence directory is
`.firebase/release-evidence/650-home-live-readcheck-20261220-6ec8bce2/`.

### Validation, negative control and evidence

- 191 Node performance/transport/model controls and fourteen isolated cache tests
  pass; root lint, root TypeScript and explicit prototype TypeScript checks pass.
  Both optimized comparison builds pass with the existing Firebase mixed-import
  notice. No deadline or dependency was changed.
- A two-sample native smoke and all 32 pilot samples pass. An earlier smoke could
  not launch Chromium in the execution sandbox and recorded zero samples; it is
  retained separately. The browser then ran with the required process permission.
- The deliberate transport control serves correct JSON with `route.fulfill`.
  It fails `cold-home-must-use-one-native-call-per-event-section`. The fixture is
  restored byte-for-byte before the final build/cohorts. No final sample is
  dropped, replaced or rerun.
- An independent offline postprocessor recomputes all 21 prespecified metrics,
  every cell/pair statistic, response hashes and native server/Resource Timing/CDP
  proofs from raw records. All match. The 1,440 pre-action asset-accounting windows
  are checked separately. This is internal recomputation, not external review.
- Full frontend/backend/SQL suites were not rerun locally because their inputs
  are unchanged. Standard PR CI remains a separate check, not an assumed pass.

Compact results: [650-home-card-transfer-results.json](650-home-card-transfer-results.json),
SHA-256 `349d15ef6fddce1ba98ef5233d8daa816edb822fcdc7f4f040bd9fa2a0e87264`.
The sealed local evidence directory is
`.firebase/release-evidence/650-home-card-transfer-20261220-c757f53/`.
It includes the pilots, failed launch, native negative control, all three final
reports, both builds/graphs, source bindings, validation logs and recomputation.
The synthetic cohorts use no real credentials or cloud data. The later deployed
check retains the sanitized live counts described above in its separate archive.
Neither scope includes physical-phone tests or a deployment.

## Reproduction

Use Node 24, a real local `npm ci` installation and the browser installed for the
locked Playwright package. Keep every output new. Do not overlap builds/tests
with timed browser samples.

```sh
node scripts/performance/home-card-transfer-build.mjs --output .firebase/performance/card-repro/assets
node scripts/performance/home-card-transfer-browser.mjs --assets .firebase/performance/card-repro/assets --output .firebase/performance/card-repro/pilot.json --pilot true
node scripts/performance/home-card-transfer-browser.mjs --assets .firebase/performance/card-repro/assets --output .firebase/performance/card-repro/gzip.json --pairs 5
node scripts/performance/home-card-transfer-browser.mjs --assets .firebase/performance/card-repro/assets --output .firebase/performance/card-repro/small-identity.json --pairs 5 --compression identity --scenario small --profile slow --viewport desktop
node scripts/performance/home-card-transfer-browser.mjs --assets .firebase/performance/card-repro/assets --output .firebase/performance/card-repro/rich-identity.json --pairs 5 --compression identity --scenario rich-history --profile slow --viewport desktop
```
