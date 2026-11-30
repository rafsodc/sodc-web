# Event Communications code loading (#650)

This change defers the announcement composer until an administrator opens
Communications. The event list and other event tasks retain their existing data
and permission checks. The composer still mounts on a direct Communications URL.

## Full production build

The baseline is `e169f8263e480dbfa6813a90ee9e10d9ebbe1ba4`, with its own clean
dependency install. The candidate uses the same lockfile and an independent
install. Both builds use the actual Vite configuration and the same inert public
Firebase configuration, with an empty environment directory and inherited
`VITE_*` values removed. Neither normal `dist` directory is used or changed.

Rollup records the final emitted chunks, static and dynamic imports, linked CSS,
normalized module ownership, and raw/gzip-9 bytes. The browser then verifies the
hash of every served file. An independent graph audit rejects static chunk
cycles and duplicate ownership.

| Static closure (JS and CSS; gzip-9) | Baseline | Candidate | Difference |
| --- | ---: | ---: | ---: |
| Application entry | 272,135 B / 6 files | 272,140 B / 6 files | +5 B |
| Event management before Communications | 411,758 B / 28 files | 397,769 B / 27 files | −13,989 B |
| Event management plus Communications | 411,758 B / 28 files | 412,327 B / 29 files | +569 B / +1 file |
| First Communications after event management | 0 B / 0 files | 14,558 B / 2 files | +14,558 B / +2 files |

All 12,110 baseline modules remain. The candidate adds only
`EventCommunicationsPanel.tsx`, for 12,111 modules, with no duplicate owners or
static chunk cycles. JS chunks increase from 79 to 80. The candidate defers
`SendAnnouncementPage`, `TemplateEditor` and
`AnnouncementSendHistory`; the latter two share the composer chunk. The
announcement API client is also first fetched at that boundary.

React, Firebase, Data Connect, `mui-vendor`, `mui-task` and `SafeMarkdown` are
byte-identical between variants. MUI task controls and shared Markdown remain in
the initial event-management closure: the existing event/ticket editors also
use them. The saved bytes therefore do not include those shared dependencies.

`MemberTicketsManager` also imports the composer; its parent is
`SectionGuestManager`. Neither module has an emitted owner in either full build.
That inactive
source edge contributes no credited saving.

## Browser measurements

The local harness measures these paths with fresh Chromium contexts:

1. Cold administrator event list.
2. Cold event workspace Overview, then a trusted click on Communications.
3. Direct cold entry to the same workspace's Communications URL.

The signed-in administrator, event and replies are invented. The existing
startup transport fixture supplies synthetic Auth/App Check and basic reads. A
small adapter admits only the three composer mount reads, the Overview booking
query and its guest-list read, for the exact invented IDs. Every other external
request falls through to the deny-by-default fixture. Sends, replay, mutations,
wrong projects/IDs, altered arguments and lookalike origins are rejected by
controls run in CI. No form, recipient preview or send is submitted.

Network and CPU throttles are set before navigation:

| Profile | Latency | Download | Upload | CPU |
| --- | ---: | ---: | ---: | ---: |
| Normal | 0 ms | Unthrottled | Unthrottled | 1× |
| Slow | 150 ms | 200,000 B/s | 93,750 B/s | 4× slowdown |

Each cell uses ten baseline/candidate pairs, alternating which variant runs
first. Pairs are joined by identity, never by successful-sample array position.
Readiness must remain true for two consecutive animation frames. Cold Overview
includes populated zero-value summaries; Communications includes the loaded
template control, SIMULATION mode and empty send history. The click is timed by
a capture-phase listener, with no deliberate lead time. A 400 ms cold idle window
checks that neither composer code nor its API reads started early. Asset totals
are collected after all local asset requests settle. The raw
`totalJourneyReadyMs` includes that fixed idle window and automation time; cold
readiness and click-to-ready are reported separately for decisions.

The compact measured results are in
[`650-event-communications-results.json`](650-event-communications-results.json).
Raw samples, transport ledgers, source/asset hashes and full graphs are retained
in the release evidence; the compact JSON binds their hashes.

The final cohort passed 120/120 samples on Node 24.22.0, Playwright 1.64.1 and
its pinned Chromium revision 1248 (156.0.8078.4). No sample was ignored or retried;
there were no blocked requests or uncaught browser errors. All observed asset
byte/request totals match the corresponding static closures. Every final
source/asset/graph/harness integrity check passed.

| Profile | Boundary | Baseline median | Candidate median | Median paired change |
| --- | --- | ---: | ---: | ---: |
| Normal | Cold event list | 445.7 ms | 454.9 ms | +9.2 ms |
| Normal | Cold Overview | 471.2 ms | 469.4 ms | −1.0 ms |
| Normal | First Communications click | 93.2 ms | 101.4 ms | +8.3 ms |
| Normal | Direct Communications entry | 493.4 ms | 505.4 ms | +9.8 ms |
| Slow | Cold event list | 3,365.9 ms | 3,293.3 ms | −76.8 ms |
| Slow | Cold Overview | 3,407.1 ms | 3,349.9 ms | −95.1 ms |
| Slow | First Communications click | 304.2 ms | 526.4 ms | +221.2 ms |
| Slow | Direct Communications entry | 3,579.0 ms | 3,736.9 ms | +148.6 ms |

The change column is the median of the ten pairwise differences, which need not
equal the difference between the two medians. Negative means faster locally.
Normal-profile differences are small. The slow profile shows the intended work
transfer: event management becomes ready earlier, while first Communications
and direct entry pay the deferred download/evaluation cost. This is a bounded
trade-off, not a demonstrated overall speedup.

An initial prototype used `React.lazy` beneath the local Suspense boundary. Its
complete 120-sample cohort is retained separately: normal first Communications
was 290.1 ms slower and direct entry 287.3 ms slower, despite the two deferred JS
files finishing around click +44 ms in an example sample. Composer mount reads
started around +359 ms. The installed React DOM production source's retry-commit
path waits for `globalMostRecentFallbackTime + 300 - now()`, consistent with that
observed gap in React DOM 19.2.3. The final panel loads the same cached public-code
promise using
explicit module state and the existing local loading/error presentation. It
does not suspend for this inner import. Initial prototype samples are excluded
from final-candidate statistics and remain bound in the compact results.

These measurements use local HTTP/1.1, gzip-9 assets, a synthetic backend and
instrumentation. Intercepted replies do not model authentication, App Check,
database, Notify or live service latency. Request interception disables the HTTP
cache. A fresh context models cold code; code is reused within each journey.
No project test or build jobs run concurrently with the timed cohorts; other
host activity and thermal state remain uncontrolled.
They establish the local trade-off, not a live percentage improvement or an
overall speedup. The first-use and direct-entry costs must stay visible beside
any cold event-management improvement. #650 remains open.

## Reproduce

Use Node 24 and the repository's installed Playwright Chromium. The baseline
must be a clean checkout of the exact commit with its own dependency install;
symlinked `node_modules` is refused. Pick new output paths under `.firebase`.

```sh
node scripts/performance/event-communications-build.mjs \
  --baseline-directory /absolute/path/to/clean-baseline \
  --baseline-ref e169f8263e480dbfa6813a90ee9e10d9ebbe1ba4 \
  --output .firebase/communications-builds
node scripts/performance/event-communications-graph.mjs \
  .firebase/communications-builds > .firebase/communications-graph-audit.json
node scripts/performance/event-communications-browser.mjs \
  --assets .firebase/communications-builds \
  --output .firebase/communications-browser.json --pairs 10 --profile both
node --test scripts/performance/event-communications.test.mjs
```

The source fingerprint covers production app/config/lockfile inputs, the shared
Functions attendee-filter helper actually imported by the graph, and copied
public assets. Build and browser harness dependencies have separate hashes.
Sources are checked around building; candidate source, all served assets,
graphs, build report and browser/fixture/model hashes are checked again after
the entire cohort. Any failed sample stops the run and retains its diagnostic
report; an incomplete run exits nonzero. Setup/smoke failures are kept separately
and do not enter the final cohort.

## Dev acceptance before Production

- Confirm no composer request on the event list, Overview or Event details;
  then first Communications loads it once and the existing template/history
  reads begin after activation.
- Open a direct Communications link and the legacy section-announcement path.
  Check the local loading state and surrounding navigation remain usable.
- Keep an announcement draft while switching tasks, changing theme and returning.
  Check account switching or logout while code is pending does not mount private
  content for the old account.
- Block or remove the composer chunk and check its local error screen, Back link
  and explicit reload. No automatic retry, send or draft replay should occur.
- Compare cold event list/Overview and first/direct Communications under the same
  network profile. Read this as a transfer of work to first use.

No live acceptance, deployment or email delivery is established by this report.
