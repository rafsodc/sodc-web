# #650: Home event-history scaling measurements

This study measures the unchanged application after #756. It does not introduce
a smaller API, alter cache behavior, change permissions or deploy anything.
Invented data stays inside the local synthetic transport.

Physical-phone testing is excluded at the user's request. The primary matrix
uses desktop Chromium and touch-enabled Pixel 7 browser emulation. Emulation
does not establish physical Android performance, iOS Safari behavior or a real
mobile network. Xcode Simulator is an acceptable future simulation option;
this study does not depend on its service being available.

## Predeclared matrix

| Synthetic capacity case | Event sections | Upcoming / past per section | Description per event |
| --- | ---: | ---: | ---: |
| Small reference | 3 | 2 / 8 | 1 KiB |
| History-heavy | 3 | 2 / 98 | 1 KiB |
| Section fanout stress | 10 | 10 / 90 | 1 KiB |
| Rich history | 3 | 2 / 98 | 8 KiB |

These are capacity hypotheses, not a claim about the club's actual population.
History-heavy and rich-history cases keep the same visible Home card count as
the small reference. The fanout case also increases visible rendering work.
Descriptions use deterministic varied synthetic prose; report both decoded JSON
bytes and gzip-9 estimates rather than assuming all prose compresses equally.

Run ten fresh contexts per case, layout and profile: 160 final samples. Rotate
cell order between repetitions. Setup pilots have separate retained reports and
do not substitute for final samples. Keep failures in the report and fail an
incomplete cohort rather than silently replacing observations.

| Profile | Added latency | Download | Upload | Chromium CPU multiplier |
| --- | ---: | ---: | ---: | ---: |
| Normal | 0 ms | Unrestricted | Unrestricted | 1 |
| Constrained | 150 ms | 200,000 B/s | 93,750 B/s | 4 |

Install profiles before navigation. Use one optimized, inert-config full-App
build for every cell. Bind app source, fixture, harness, graph and emitted file
bytes before and after measurement. No real login, API key, database or deployed
environment participates.

Pre-serialize large reply bodies before timed navigation. Use desktop clicks and
emulated touch taps, preserving the application's existing intent preloading;
identify any pre-click work rather than charging it to a later action.

## What is measured

The journey starts at populated Home, opens the selected section and its event
About page, then returns through the section and Home for a warm revisit. A final
past-events-list phase runs afterwards and is measured separately. Require
the exact expected card IDs, order and counts, including in-progress events,
and the current event's complete description on two consecutive frames.
Off-screen laid-out content counts; this is DOM readiness, not paint or LCP.

Record per-phase read counts, synthetic response sizes, served asset transfers,
readiness, long tasks and browser task/script/layout counters. Browser counters
are not isolated React CPU or server execution, and counters from different
documents must not be subtracted. Preserve the real 30-second
shared-summary stale time and report actual warm-read behavior.

Synthetic identities represent an ordinary member using member-facing routes.
They do not prove backend authentication or authorization. Refuse unknown
external traffic and mutations; only allowlisted synthetic reads are fulfilled.
Loopback static assets use a bounded local server.

Android's user agent causes the installed Firebase Auth SDK to initialize its
popup/redirect support proactively. The transport supplies a narrowly scoped
offline GAPI initialization facade, with no real iframe, OAuth event or Google
request. Its real download, execution and cross-origin behavior are not measured.
The first pilot exposed this additional request and stopped after two desktop
passes; its failed mobile attempt and matching inputs are retained separately.

## Interpretation limits

Playwright-fulfilled API replies do not reproduce backend execution or actual
API bandwidth latency. The constrained profile measures served asset/network
effects and browser CPU sensitivity. JSON and gzip-9 response volumes are
reported separately; gzip figures are estimates, not observed production wire
bytes. Do not convert them into a claimed live speedup.

List fixtures follow the real service query's eleven fields. They must not
inflate the list response with detail-only ticket types, section objects or
update timestamps. Home currently reads each accessible event section's history,
then filters and sorts it locally. The service query has no explicit date filter
or limit; this alone does not prove unlimited backend response capacity.

A projected card-only payload is a diagnostic byte estimate, not a candidate
backend implementation or proof that existing list caches can be replaced.
Any later optimization needs a distinct data/cache contract, in-progress-event
handling and correct mutation/session/authorization invalidation.

## Results

**Completed: 160/160 final samples passed on the first attempt, with 1,280 phase observations.** The separate sixteen-cell corrected pilot passed. No final sample was dropped or replaced. The retained first pilot stopped after two desktop passes when the offline mobile Auth dependency was missing.

One clean measurement commit (`1a0c055af57876f8473d8249d4f96759b4c80e7c`) supplied the frozen harness. The application remains at `6ec8bce28feb9888a63d40fa066b36f01b8f696d`; its 270 application-input hashes reproduce `b61c669c8ca20f25a34f9697b745297ede8a1f15553141e6b522e874683f0097`. The wider snapshot also binds query contracts and harness/fixture code: `7fee899c6037898e4ae5dc9a289982b66dfd603daafdd47040e740ff57d5ba2b`.

### Event-list volumes carried into Home

| Case | Total event rows | Home cards | JSON bytes | gzip-9 estimate | Hypothetical upcoming five-field JSON |
| --- | ---: | ---: | ---: | ---: | ---: |
| small | 30 | 6 | 42,920 | 4,055 | 1,232 |
| history | 300 | 6 | 428,576 | 19,476 | 1,232 |
| fanout | 1,000 | 100 | 1,429,129 | 65,143 | 19,645 |
| rich-history | 300 | 6 | 2,578,976 | 75,455 | 1,232 |

These sum each per-section response envelope independently. They exclude other Home profile/section reads. Descriptions repeat seven deterministic sentence templates with per-event labels; their gzip ratio is specific to this corpus. The five-field column is a byte estimate, not a backend implementation or a proven production transfer saving.

### Browser readiness

Medians in milliseconds, first-correct DOM intervals confirmed on the next frame. Cold Home begins at document time origin; other phases begin at trusted click/tap. These include synthetic transport, not real backend service latency.

| Case | Layout | Profile | Cold Home | First section | Full About | Warm Home | Warm About | Past list |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small | desktop | normal | 110.6 | 59.5 | 35.6 | 31.3 | 31.8 | 30.2 |
| small | desktop | slow | 2309.4 | 550.6 | 409.1 | 45.5 | 43.0 | 42.4 |
| small | mobile | normal | 111.2 | 44.3 | 47.2 | 30.2 | 29.9 | 30.7 |
| small | mobile | slow | 2311.2 | 553.2 | 400.9 | 44.0 | 33.8 | 36.4 |
| history | desktop | normal | 110.8 | 59.4 | 36.0 | 30.8 | 31.3 | 48.9 |
| history | desktop | slow | 2310.6 | 551.8 | 402.4 | 33.3 | 43.8 | 144.0 |
| history | mobile | normal | 110.2 | 44.8 | 47.2 | 30.3 | 29.7 | 63.8 |
| history | mobile | slow | 2316.4 | 553.9 | 398.3 | 33.7 | 33.8 | 116.3 |
| fanout | desktop | normal | 130.0 | 59.0 | 34.4 | 37.2 | 31.1 | 52.3 |
| fanout | desktop | slow | 2373.8 | 571.5 | 410.1 | 94.8 | 44.2 | 136.8 |
| fanout | mobile | normal | 130.1 | 43.7 | 47.2 | 39.8 | 30.5 | 49.3 |
| fanout | mobile | slow | 2373.1 | 564.1 | 405.1 | 82.7 | 44.1 | 107.8 |
| rich-history | desktop | normal | 126.6 | 59.9 | 35.6 | 31.3 | 30.8 | 55.4 |
| rich-history | desktop | slow | 2323.8 | 542.6 | 408.0 | 32.2 | 44.1 | 119.3 |
| rich-history | mobile | normal | 129.6 | 44.3 | 47.6 | 31.3 | 29.4 | 51.3 |
| rich-history | mobile | slow | 2327.7 | 550.7 | 401.8 | 33.3 | 37.7 | 115.3 |

### Findings and decision

- **Payload growth is clear; live latency benefit is not established.** History-heavy and rich-history both show six Home cards while carrying 428,576 and 2,578,976 JSON bytes respectively. A smaller Home-specific contract could avoid much of that data, but intercepted replies do not measure its network saving.
- **Historical rows alone did not materially change Home readiness in this browser-only model.** With six visible cards, the small → history paired confirmed-Home differences were −0.6/−1.2 ms normal and +4.0/+4.8 ms constrained (desktop/mobile). Larger descriptions added +17.2/+21.9 ms normal and +9.3/+6.5 ms constrained relative to history. These are descriptive paired contrasts, not statistical significance or a production gain.
- **More visible Home cards add browser work.** The fanout case increases sections, event rows and Home cards together. Relative to history it adds about 62–66 ms to constrained confirmed Home and 54–60 ms to constrained warm Home. This cannot isolate request fanout from rendering. Desktop Home DOM count grows from 160 to 989 nodes (mobile: 161 to 990).
- **Past-list rendering scales separately.** Moving from eight to 98 past cards grows the desktop page from about 350 to 2,960 DOM nodes. Paired constrained confirmed-readiness cost rises about 98–101 ms. That supports considering pagination/windowing if large histories are expected, rather than assuming Home memoization is the solution.
- **Warm Home reuses the shared summaries.** Every warm Home has zero additional private application reads. The complete warm section/About portion still makes two authoritative reads; these are not claimed to be unnecessary. The latest warm action is 4067 ms after document time origin, not a measured query-cache age. The real 30-second stale time is unchanged.

**Next bounded candidate:** evaluate a separate Home upcoming-card read, with actual transport behavior in its comparison. It must keep in-progress events (`endDateTime >= now`), ownership/authorization checks, a distinct cache shape/key and correct invalidation. It must not replace the complete section-event list. This study does not implement that candidate, justify weakening existing guards or establish its urgency at current club volumes. Larger-directory and detailed server profiling remain separate.

### Validation and evidence

- 154 Node transport/model/harness controls passed, including the new controls; root lint and root/deployment TypeScript checks passed.
- Existing production-browser deployment/recovery suite: 31/31 passed. The optimized single-App build passed with the existing Firebase mixed-import notice; no dependencies or application/runtime configuration changed.
- All sixteen final cells have ten passing observations. An independent postprocessor recomputes every per-sample metric and cell statistic from raw marks, ledgers, counter windows and resource/observer records. All source/harness/build/graph and 87 served-file bindings match before and after.
- Node 24.22.0; Chromium 156.0.8078.4, locked Playwright 1.64.1; Apple M3 Max/14 logical CPUs. Host background activity is not fully isolated. Normal and slow figures are simulations on this host, not real-device benchmarks.
- Cold CPU deltas are unknown rather than zero. Same-document CPU-counter windows include observer/automation work and extend beyond DOM readiness; they are not isolated React time. Nearest-rank p95 at ten observations is the maximum, so the table emphasizes medians.

Raw report SHA-256: `385c4665bdbc157035d4e88929958ef075d23e3fe223e2abccb63db5ece6c66c`. Compact reproducible results are in [650-home-history-results.json](650-home-history-results.json). Local sealed evidence is prepared at `.firebase/release-evidence/650-home-history-study-20261220-1a0c055/`, including both pilots and their matching inputs, the final build/report, analysis and validation logs. The archive is local, not a public trace upload. #650 remains open.

## Reproduction

Use Node 24 and the browser revision installed for the locked Playwright package.
Create a real local `npm ci` installation; do not symlink another checkout's
`node_modules` or reuse ignored environment files. Each output path must be new.

```sh
node scripts/performance/home-history-build.mjs \
  --output .firebase/performance/home-history/repro-assets
node scripts/performance/home-history-browser.mjs \
  --assets .firebase/performance/home-history/repro-assets \
  --output .firebase/performance/home-history/repro-pilot.json --pilot true
node scripts/performance/home-history-browser.mjs \
  --assets .firebase/performance/home-history/repro-assets \
  --output .firebase/performance/home-history/repro-cohort.json --repetitions 10
```

The default cohort includes all four cases, both layouts and both profiles.
Selectors are available for diagnosis, but a selected subset is not the full
160-sample study. Cold and warm remain separate. Do not run builds, tests or
other benchmarks alongside the cohort.
