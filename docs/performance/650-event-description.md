# Event description loading (#650)

The event hero could appear about 314 ms before the description on first use in
the populated Dev journey. A controlled follow-up reproduced a roughly 300 ms
React retry floor: route preloading had resolved the native module import, but
the description's `React.lazy` payload was initialized only when it rendered.
The resulting suspension could delay the description commit. Warm visits did
not have that delay. This identifies a contributor to the observed gap; it does
not attribute every millisecond of the live journey to React.

`EventDetailsPanel` now reveals the existing deferred renderer through a normal
state update. It shares the existing code-only import with route preloading and
caches only the public module or its failure. It passes current props at render
time, never retaining an event, account, React element or description in that
cache. An unmounted panel stops receiving the import completion.

The nonempty About description is still the mount boundary. Existing About-route
preloading can request its code before event metadata arrives, including for an
event whose description is empty. Home and section lists do not eagerly import
the Markdown renderer. The existing parent boundary
keeps the loading label and local failure UI; a failed chunk still requires the
explicit page reload. The renderer and its Markdown sanitization are unchanged,
as are the booking and attendee panels. No React internals, dependency versions,
shared Suspense settings, data reads or authentication rules are changed.

## Local comparison

The optimized full App at baseline `520d341a` was compared with the implementation
whose production-input SHA-256 is
`b61c669c8ca20f25a34f9697b745297ede8a1f15553141e6b522e874683f0097`.
The measured candidate was a working tree; its HEAD alone does not identify it.
The [compact results](650-event-description-results.json) retain source, graph,
asset and harness bindings, all paired differences, and the stated limits.

On 19 December 2026, Node 24.22.0, Vite 7.3.6 and pinned Chromium
156.0.8078.4 (Playwright build 1248) completed 40/40 fresh-context samples:
10 alternating baseline/candidate pairs per profile. Each sample visits Home,
the populated section, About, Back and warm About, giving 80 description visits.
The four pilot samples are separate from this cohort. No final sample failed or
was replaced.

| First-use metric | Baseline normal | Candidate normal | Baseline slow | Candidate slow |
| --- | ---: | ---: | ---: | ---: |
| Median hero → full description | 300.30 ms | 11.85 ms | 305.60 ms | 107.40 ms |
| Median click → confirmed full description | 612.35 ms | 313.00 ms | 625.70 ms | 424.40 ms |

The paired median hero-to-description reduction is 295.40 ms normal and
198.45 ms slow. The paired median confirmed-readiness reduction is 292.80 ms
and 201.50 ms respectively; these are paired differences, rather than
differences between the table's medians. Every warm hero-to-description gap is
zero in both variants.

Both variants request exactly two description-only assets (37,098 gzip bytes)
on first About and none on warm About, with no such requests before the event
click. Their description renderer, Markdown chunk, React, Firebase, Data Connect
and MUI vendor assets are byte-identical. The section's cumulative code grows
154 gzip bytes with no added files. Startup changes by an immaterial −13 gzip
bytes. This change removes a reveal wait; it does not reduce the Markdown
download or the application read count. All 40 samples use the same eight reads
across seven operation names, with no blocked traffic or browser/console errors.

Normal is unthrottled with CPU ×1. Slow applies 150 ms latency, 200,000 bytes/s
download, 93,750 bytes/s upload and CPU ×4 before navigation. Both use a local
gzip HTTP/1.1 server, disabled HTTP cache, synthetic Auth/App Check and strictly
allowlisted local replies. The two exact event-read forms are held 250 ms in
both variants. The 1,023-byte Markdown is invented public prose. No application
or vendor instrumentation is added to either build. Browser DOM predicates
require the correct route, hero and complete text on consecutive frames;
laid-out content below the fold counts. This measures DOM readiness, not physical
paint, real server latency, signed-token authorization or a live speedup.

The ignored raw report `.firebase/description-final-browser.json` has SHA-256
`c7ddadfe671eaf144e5f417f3e843049dd62474b2682128a5fd92d4ab27bf588`.
All served assets and input hashes are checked before and after the cohort.

To reproduce from this branch with an independently installed clean baseline:

```sh
node scripts/performance/event-description-build.mjs --baseline-directory <clean-520d341a-checkout> --baseline-ref 520d341a --output .firebase/description-assets
node scripts/performance/event-description-browser.mjs --assets .firebase/description-assets --output .firebase/description-browser.json --pairs 10 --profile both
node --test e2e/performance/event-description/*.test.mjs
```

The six model controls run in CI alongside the existing transport controls.
Component tests cover current props, replacement owners, warm code and retained
failure. Production-browser tests cover first reveal, departure, manual chunk
recovery and session retirement. Their unthrottled 200 ms first-reveal bound is
a local regression check for the old retry floor, not a production SLA.
With only `SectionDetailViews.tsx` temporarily restored to the baseline runtime,
that test fails at the intended assertion (301.7 ms); the candidate file is then
restored byte for byte.

## Release acceptance

After merge, check on Dev before Production:

- Cold Home → section → nonempty event About under the same normal and slow
  profiles: record both hero and complete description readiness. Compare the
  populated journey without claiming a live percentage from local timings.
- Direct About entry, a warm return, an empty description and a long Markdown
  description. Confirm headings, links and sanitized content render correctly.
- Navigate away or switch account while description code is pending. On return,
  only the currently authorized event's content may appear.
- Block the description chunk: hero and navigation stay usable, the local
  failure offers Reload, and nothing retries a write or reloads automatically.
- Visit Book and Attendees, switch tabs and return to an unsaved booking draft.

These local tests do not establish signed-token authorization, production network
performance or real-device acceptance. #650 remains open.
