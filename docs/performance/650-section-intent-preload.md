# Section code intent preload (#650)

This comparison isolates the section-code intent change from the completed
startup chunking work. Its baseline is main
`ae512a4b26252da4b16cc4c7b52d4da819d188ec`. Historical #751 measurements and
their reports are preserved.

The original #752 candidate shares one section import promise between intent handlers and
React.lazy. Mouse/pen hover waits 100 ms and cancels on leave or unmount.
Keyboard-visible focus and an unmodified primary pointerdown start the import
immediately. The import loads code; section authorization and content reads
remain navigation work. It is attached to Home section/upcoming-event cards,
section navigation and section list cards.

The touch follow-up removes touch-down speculation: touch cancels a pending
hover timer, and a tap loads section code when it navigates. Mouse/pen intent
and keyboard-visible focus keep their existing behavior. The measurements
below remain historical #752 results, including its touch-down preload; they
are not timing evidence for the follow-up. The
[acceptance checklist](650-section-intent-acceptance.md) records the Dev cost
observations and the decision to avoid downloads for abandoned touch scrolling.

The [Dev acceptance checklist](650-section-intent-acceptance.md) records the
review follow-ups, including abandoned touch scrolling and the earlier failure
window created by speculative imports. These remain release gates rather than
results established by the settled-Home timing cohort.

## Reproduce

Use Node 24, the committed lockfile, `npm ci`, and the Chromium version expected
by the installed Playwright. Prepare a separate clean checkout of the baseline
with its own `npm ci`. Do not symlink its node_modules to the candidate: the
local generated Data Connect package must resolve inside each variant.

Both output paths below must be new paths under the candidate's `.firebase`;
choose fresh names on every rerun. Existing outputs, source destinations and
symlink ancestors are refused. Run the full cohort while other heavy checks are
idle.

```sh
node --test e2e/performance/section-intent/*.test.mjs
node scripts/performance/section-intent-build.mjs \
  --baseline-directory /path/to/clean-ae512a4-checkout \
  --baseline-ref ae512a4b26252da4b16cc4c7b52d4da819d188ec \
  --output .firebase/section-intent-reproduction/paired-assets
node scripts/performance/section-intent-browser.mjs \
  --assets .firebase/section-intent-reproduction/paired-assets \
  --output .firebase/section-intent-reproduction/browser.json \
  --pairs 10 --profile both --journey all
```

The build runner emits complete production apps with identical inert public
Firebase configuration. It records final emitted bytes, static/dynamic imports,
module owners, source/configuration/lock hashes, and the Home/section static
closures. The section owner must be deferred from Home. Build hashes describe
the measured working tree; the candidate HEAD alone does not identify it.

The final paired graphs contain 12,108 baseline and 12,110 candidate modules;
the two additions are the shared loader and intent hook. Existing module owners
do not move between chunks. The four existing modules with changed rendered
lengths are App, SectionListCard, MemberWelcomePage and AppSideNav. Firebase,
Data Connect and MUI emitted hashes change with import-name churn despite
unchanged module IDs, rendered lengths and raw vendor byte counts; React is
byte-identical. Vendor byte identity is not assumed.

The browser runner serves precompressed level-9 gzip assets on loopback and
reuses the existing strict synthetic startup transport. Real Firebase SDKs run
against invented intercepted reads and an unsigned local identity. Only
loopback GET/HEAD assets can be forwarded. Unknown requests, mutations and
WebSockets are refused. No live service, genuine credentials, backend writes,
payments or email is involved.

Each sample starts in a fresh 1280×800 context at member Home, waits for two
correct frames and a 400 ms idle interval, then exercises one journey. Baseline
and candidate execution order alternates within each pair. Normal is CPU×1,
zero added latency, unlimited throughput. Slow is CPU×4, 150 ms latency,
200,000 B/s down and 93,750 B/s up. The eight journeys are:

| Journey | Intent and activation |
| --- | --- |
| Cold idle | No input; observe an additional 1,300 ms |
| Hover | Home section card hover, 300 ms lead, click |
| Keyboard focus | Real Tab to first section navigation link, 300 ms lead, Enter |
| Click only | HTMLElement.click() with no hover, focus or pointerdown; untrusted fallback activation |
| Mouse down | Native mouse move/down/up without deliberate dwell |
| Touch | Trusted CDP touchStart/touchEnd without deliberate dwell |
| Abandon short | Home card hover for 50 ms, leave, observe 1,000 ms plus asset settling |
| Abandon long | Home card hover for 300 ms, leave, observe 1,000 ms plus asset settling |

The short-abandon sample must actually leave before 100 ms, verified from
browser events. Mouse/touch samples also verify trusted pointer type and exclude
an accidental 100 ms hover lead. Keyboard uses the first section navigation
link to avoid preloading the same module by tabbing across an earlier section
link before reaching the Home card.

## Measurements and limits

Cold readiness requires the expected member greeting, account menu, section
heading and upcoming event with no progress indicator on two consecutive
frames. First-section readiness requires its URL, page header, expected event
link and no progress indicator on two consecutive frames. Click-to-ready starts
at the browser click event; intent-to-ready and actual lead time are reported
separately. The 300 ms intentional head start is user time, so an improvement in
click-to-ready alone is not an equal improvement in total journey time.

The raw report retains resource start/end times, encoded/decoded/transfer byte
counts, event times and trust/pointer type, transport operation names, failures,
pair IDs and execution order. Resources are assigned by their request start
phase, so imports starting during intent and finishing after the click retain
their intent download cost. Asset totals count requests, including duplicate
transfers, and report unique paths separately. They exclude HTML, headers and
backend replies. No synthetic navigation timing is assigned to idle/abandoned
journeys.

Every sample rejects section downloads before intent, idle speculation,
short-abandon speculation, unrelated administration/booking/attendee/Markdown
downloads, data transport activity during intent and browser/network errors.
The report rechecks every asset, graph, build report, candidate runtime source,
harness/model and fixture hash after the complete cohort. Statistics join successful pairs by ID, retain
unmatched counts and raw differences, and never substitute zero for missing
navigation metrics. Pure controls run in the existing CI Node-controls step.

These are local synthetic observations, not deployed Firebase, real
authentication or App Check attestation performance. Interception disables the
browser HTTP cache, and intercepted backend replies do not model a network
service. Abandoned-intent downloads are observed in the stated bounded window.
Results do not establish how often users hover, abandon, use keyboard/touch,
have data saver enabled, or visit other section types.

Intent begins only after Home is ready, a 400 ms idle interval and asset
settling. This does not test hover/focus during unfinished Home downloads or
data reads and cannot establish the absence of bandwidth competition during
startup. Dev acceptance should explicitly exercise early intent while Home is
still loading, alongside settled-Home navigation, on constrained connections;
confirm Home readiness, section readiness, unused downloads and the absence of
speculative data reads before wider rollout.

## Results

The frozen final cohort passed **320/320 samples and 520 readiness checks**.
All 16 profile/journey summaries contain 10 complete pairs, with no unmatched
observations. There were zero unexpected requests, browser errors, data
operations during lead/abandonment, or duplicate asset transfers. Postrun asset,
graph, build-report, candidate-source, harness/model and fixture hash checks
passed. The cohort ran with other heavy checks idle, using Node 24.22.0,
Vite 7.3.6 and Chromium 156.0.8078.4.

Slow-profile section results are below. Differences are median **paired
candidate minus baseline** values; they are not the difference between the two
displayed medians. Negative values mean earlier readiness. All figures are ms.

| Activation | Baseline click-to-ready | Candidate click-to-ready | Paired click difference | Paired intent-to-ready difference | Actual candidate lead |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hover | 628 | 314 | −314 | −312 | 370 |
| Keyboard focus → Enter | 600 | 259 | −337 | −328 | 338 |
| Click only, no prior intent | 574 | 592 | +19 | — | — |
| Mouse down/up | 596 | 579 | −16 | −18 | 20 |
| Touch start/end | 595 | 561 | −36 | −34 | 25 |

The deliberate hover/focus lead is nominally 300 ms; driver/input scheduling
makes the measured lead longer: slow candidate medians are 370.45 ms for hover
and 338.4 ms for keyboard. Immediate mouse/touch have no
deliberate wait but retain their real pointerdown-to-click interval. The
no-intent fallback is 19 ms later in this slow cohort. Pointerdown/touch gains
are much smaller than the deliberate hover/focus gains.

Normal paired click-to-ready differences are −0.25 ms hover, −3.8 ms keyboard,
−7.9 ms click only, −26.2 ms mouse and −8.4 ms touch. Normal mouse
pointerdown-to-ready changes by only −3.35 ms: its candidate pointerdown-to-click
lead is 28.1 ms versus 4.8 ms baseline. The larger click-to-ready difference does not
establish a comparable reduction from the beginning of the pointer action.
The full paired differences and separate lead/intent timings remain in the
[results companion](650-section-intent-preload-results.json).

Cold idle Home has no section downloads in either variant. Its paired readiness
difference is +0.9 ms normal and +6.05 ms slow; these local observations do not
show a startup speed benefit. Other journeys' cold timings vary; this is the
cold-idle cohort, not a bound on every startup. The build's eager startup JS grows by 303 gzip
bytes, the static member-Home closure by 325 bytes, and the deferred section
payload by one byte, with unchanged asset counts. Observed cold Home transfers
276,388 versus 276,714 encoded asset body bytes: **+326 bytes**. After actual
section navigation the total is 327,522 versus 327,849 bytes: **+327 bytes**.

Short abandoned hover downloads no section assets; actual candidate dwell is
64.0–76.6 ms normal and 61.2–70.6 ms slow. Long abandoned hover downloads
**51,135 unused bytes across 12 assets** in the candidate and zero in baseline.
This is the cost of an intent that crosses the dwell threshold without a
navigation. Those same section bytes move before activation during successful
intent journeys; they are not additional section payload after navigation.

These results support reducing settled-Home click waiting when hover/focus
provides a head start. They do not establish a universal navigation improvement
or address early-startup bandwidth competition. The abandoned-intent cost and
slow no-intent regression remain part of Dev acceptance.

Raw assets, graphs, browser reports and setup/pilot logs are retained under
`.firebase/section-intent-pr-20261129/`, with the local evidence archive named
`650-section-intent-pr-20261129-e0faca08`. The committed companion contains
curated summaries, raw per-pair metric differences, source/harness bindings and
raw-report hashes; multi-megabyte resource/event reports and module trees stay
in the ignored archive.

An initial sandbox setup attempt failed to bind loopback (`EPERM`), so the
offline browser run used the authorized escalation. A normal one-pair pilot
and a slow diagnostic are excluded from final results. All 16 slow diagnostic
per-sample checks passed, but that report correctly failed its whole-cohort
input-change gate while guards were being added. The final 320 samples use
frozen inputs and are the only timing cohort reported above.
