# Section intent preload: Dev acceptance (#650)

These are release gates for the section intent change, following the independent
review of PR #752. They do not record live acceptance. The original
[320-sample comparison](650-section-intent-preload.md) and its source-bound
results remain historical and unchanged.

## Design costs to assess

A primary touch starts the section import before the browser knows whether the
gesture will become a tap or a scroll. Cancelling the gesture cannot undo that
download. The application loader shares one promise per document; separate unit
tests verify that behavior. The synthetic comparison measured a 51,135-byte,
12-asset section payload and only a 36 ms slow-profile touch click-to-ready
improvement. That comparison did not measure abandoned touch scrolling.

An import failure during abandoned hover or focus is retained. Navigating later
uses the existing manual reload recovery even if the network has recovered.
This moves the possible failure earlier; it is not an automatic retry path.

## Import evaluation audit

The review follow-up audited the measured static import closure beyond the
already-loaded member Home: nine new JS chunks and three CSS assets, containing
20 application modules and 130 retained vendor module bodies. The source and
asset hashes match the original measured candidate.

New application evaluation creates lazy panel wrappers and a locale formatter.
The relevant UI factories initialize component/style metadata and dormant timer
objects. No new private reads, private cache writes, credentials capture or
session subscriptions were found at module evaluation; Firebase/session/query
bootstrap modules are already loaded. Importing the code is not free of effects:
CSS can be installed and shared library style metadata can be mutated.

This static audit complements the completed-abandoned browser observation.
Actual late module evaluation after session retirement remains unproved. A
completed or cancelled resource request does not close that runtime evidence
gap, and no holdable Auth sign-out response is assumed.

## Automated touch-scroll regression

The actual production-build browser suite now includes two trusted touch swipes
starting on the Home section card. A 390×600 mobile viewport provides natural
overflow; the unchanged fixture Home fits at 390×844. The test requires actual
scrolling and pointer cancellation, with no click, navigation, section mount,
private data read or business write. The first swipe downloads the code once;
after its complete asset graph settles, the second swipe starts no extra asset
request and adds zero bytes.

This is a network-transfer assertion. It can also pass when only the browser's
module map deduplicates fetches. Separate [loader unit tests](../../src/features/sections/components/__tests__/sectionDetailModule.test.tsx)
establish the application's shared-promise ownership.

The local test server serves uncompressed bodies: it observed 12 new assets /
166,943 encoded body bytes. This is a separate transport diagnostic, not a new
measurement of the original gzip cohort's 51,135-byte cost or touch latency. All
21 production-browser tests pass. Real-device Dev acceptance remains pending.

## Checks before Production

Record the deployed revision, account role, device/browser, cache condition and
network/CPU profile. Keep Dev observations separate from local synthetic
measurements. Use read-only navigation and unsaved inputs; do not submit a
booking, save, payment or email request as part of these checks.

- **Early Home intent:** hover or keyboard-focus a section as soon as its link
  appears while Home is still loading. Compare Home readiness, section readiness
  and extra downloads with a no-intent visit on the same constrained connection.
  The settled-Home timing cohort does not establish this result.
- **Immediate input:** open a section without deliberate hover/focus lead, using
  mouse, keyboard and touch. Include the slow no-prior-intent case; the synthetic
  cohort's paired click-to-ready result was 19 ms later.
- **Abandoned touch scroll:** start a real scroll on a Home section card and a
  sections-list card. Confirm the page scrolls without navigating or reading
  section data. Record unused asset requests/bytes and repeat the gesture to
  check reuse. Assess whether the touch benefit justifies this cost before
  Production; the review verdict does not itself accept that product trade-off.
- **Abandoned hover:** compare a brief pass with a deliberate hover that is then
  abandoned. Record downloads and confirm no navigation or section data read.
- **Mobile and keyboard:** exercise the Home event/section cards, sections list
  and desktop/mobile section navigation. Preserve link destinations, Back state,
  focus and mobile-menu closing behavior.
- **Session retirement:** sign out or switch accounts with section code pending.
  Confirm private content clears and the replacement account's permissions hold.
  State whether the old request completed or was cancelled. Neither alone proves
  that its module evaluated after retirement.
- **Failed abandoned import:** interrupt a code load during intent, restore the
  connection, then open the section. Confirm a truthful manual reload path,
  successful recovery and no automatic reload, import retry or business replay.

Retain the observations and an explicit decision on early-startup competition,
abandoned-touch cost and failure recovery before a Production release. #650
remains open for representative data, roles and further profiling.
