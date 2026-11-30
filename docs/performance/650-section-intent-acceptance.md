# Section intent preload: Dev acceptance (#650)

These are release gates for the section intent change and its touch follow-up,
following the independent review of PR #752. The Dev observations below concern
the original #752 build; the follow-up still needs its own Dev recheck. The original
[320-sample comparison](650-section-intent-preload.md) and its source-bound
results remain historical and unchanged.

## Design costs to assess

The touch follow-up leaves section code unloaded during a touch gesture. It
cancels any pending hover timer, ignores touch hover, and lets normal tap
navigation load the route. Mouse/pen hover and primary presses, and
keyboard-visible focus, retain code preloading. The application loader shares
one promise per document; separate unit tests verify that behavior.

The original #752 synthetic comparison measured a 51,135-byte, 12-asset section
payload and only a 36 ms slow-profile touch click-to-ready improvement. That
comparison did not measure abandoned touch scrolling and does not establish a
performance gain for the follow-up.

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

## Dev observations and touch decision (30 November 2026)

On the original #752 Dev build, an abandoned Home intent downloaded 12 assets:
44,410 compressed body bytes and 48,010 ResourceTiming transfer bytes. From the
Sections list, which already had shared assets, a controlled touch-down added
6 assets, 10,016 compressed body bytes and 11,816 ResourceTiming transfer bytes.
Repeated intent added no transfers or section reads. The user reported that
physical-phone swipes on both cards scrolled without opening a section.

The decision is to remove touch-down speculation before Production: the small
measured touch head start does not justify downloading code for a scroll. The
original timing cohort and its results are unchanged. Hover/focus preload and
explicit manual Reload recovery are retained.

Early-intent transfer began after initial Home DOM readiness and overlapped an
unfinished upcoming-events read. The sequential single samples do not establish
a causal performance effect. The old pending request's outcome after logout
was UNKNOWN, and late module evaluation after retirement remains unproved.
Only an administrator session was observed; no ordinary-member UID swap was
performed. Temporary raw diagnostic files were unavailable at finalization;
the live figures were retained from the session observations, rather than a
rehashable raw trace. These limits remain part of the acceptance record.

## Automated touch-scroll regression

The production-build browser suite exercises two trusted touch swipes starting
on the Home section card. Its 390×600 mobile viewport provides natural overflow.
The follow-up requires actual scrolling and pointer cancellation, with no click,
navigation, section mount, private data read, business write or new asset
request. Both the first and repeated swipe must add zero transfer bytes.

The unchanged one-card Sections-list fixture fits a normal phone viewport, so a
separate test uses trusted touch-start and touch-cancel on its card, waits beyond
the hover delay, and checks zero new assets or private reads. It then taps the
card and requires normal navigation and one section-code request. This is a
cancellation test, not evidence of list scrolling; real-device Dev swipes on
both pages remain a follow-up release gate.

These are network-transfer assertions. Separate
[loader unit tests](../../src/features/sections/components/__tests__/sectionDetailModule.test.tsx)
establish the application's shared-promise ownership for hover/focus and normal
route loading.

The original #752 regression observed 12 new assets / 166,943 uncompressed body
bytes on its local server. That historical diagnostic established the cost
which the follow-up now prevents; it is not a new measurement of the original
gzip cohort's 51,135-byte cost or touch latency. The changed behavior still
needs a Dev recheck before Production.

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
  section data. Neither the first nor repeated gesture should request section
  code or add unused asset bytes. Then tap the card and confirm the route loads
  normally. Record this against the follow-up's deployed revision; the original
  #752 Dev observations do not validate the changed behavior.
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
