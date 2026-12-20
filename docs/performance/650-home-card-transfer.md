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

Pending. The protocol above is recorded before the pilot/cohort; no timing or
transfer benefit has yet been accepted.
