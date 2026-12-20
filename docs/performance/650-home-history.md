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

Results will be recorded after the source-bound pilot and final cohort finish.
No application performance conclusion is claimed by this method document alone.
