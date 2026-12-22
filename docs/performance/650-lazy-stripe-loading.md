# #650: defer Stripe SDK loading until client creation

Directory callables load the complete Functions entry point. Its eager Stripe
import brought 185 Stripe file modules into directory startup even though the
directory never creates a Stripe client. The client factory now loads the public
Stripe package synchronously after its existing missing-key check. Each call
still creates a fresh client with the supplied key; Node caches the SDK module.
The default-export selection matches the previous TypeScript CommonJS interop.

Call sites, verification and permission checks, rate limits, secret declarations,
resource options and the dependency lockfile are unchanged. The local installed
SDK's full manifest extraction produces identical declarations for all 85
Functions, required APIs, extensions and parameter specs. This is a source/build
comparison, not a live configuration or IAM audit.

## Instrumented first-use trade-off

**The wall times below include Node filesystem-permission checks and JavaScript
filesystem-read wrappers. Those checks add per-module overhead and can change
the baseline/candidate delta: the baseline loads 185 more Stripe files during
entry. The 38–39 ms entry deltas apply only to this guarded setup; they are not
plain-Node estimates or Production savings.**

The [committed observations](650-lazy-stripe-loading-results.json) retain every
timing from the author-run offline A/B. Forty directory pairs used fresh baseline
and candidate processes, 20 per endpoint, alternating A/B and B/A. A later,
separate 20-pair diagnostic selected `createTicketCheckoutSession`. Four pilots
are excluded; no measured sample failed, was dropped or rerun.

**Instrumented wall-time medians:**

| Endpoint | Instrumented entry loading, baseline → candidate | Instrumented first factory, baseline → candidate | Paired entry delta | Paired first-factory delta |
|---|---:|---:|---:|---:|
| `getSectionForUser` | 186.645 → 148.610 ms | 1.467 → 37.369 ms | −38.385 ms | +36.046 ms |
| `getSectionMembersMerged` | 187.112 → 149.032 ms | 1.520 → 36.813 ms | −38.933 ms | +35.277 ms |
| `createTicketCheckoutSession` (separate diagnostic) | 190.690 → 152.457 ms | 1.512 → 37.714 ms | −38.471 ms | +36.134 ms |

Within this guarded setup, paired deltas are medians of matched differences, not
differences of the marginal medians. Repeated factory calls stay near 0.08 ms.
The measured entry-plus-first-factory component sum changes by only about 2–4 ms:
loading work is mostly deferred to first Stripe use. It is not removed. The sum excludes
intervening work and must not be described as payment latency.

Both arms load the actual compiled `functions/lib/index.js` and register all 85
exports. Baseline startup loads 697 file modules; candidate startup loads 512
with no Stripe files. After client creation both contain exactly the same 697
file-module vector and 185 Stripe files. All 720 synthetic SDK OPTIONS responses
return 204 with the expected CORS contract. Every process reports zero blocked
activity at its final snapshot.

The first factory timer runs after six identical in-memory OPTIONS requests in
each process. It includes the real SDK load and constructor using explicitly
synthetic, non-credential strings. It does not invoke a payment handler, read a
secret value, validate real tokens, query an order, create a checkout session,
call Stripe, charge a payment or send a notification. It measures the local
payment-side initialization cost in this instrumented setup only.

### Guard-overhead sensitivity

The external #766 review provided a separate comparison using 20 fresh pairs per
setup across the three setups below (60 pairs total), without the author's
six-OPTIONS sequence. These are reviewer-reported results, not author-reproduced
observations. The reviewer retained only medians, so the underlying raw samples
cannot be checked later. The separate harness was not independently verified
here, and these figures are not pooled with the 120 author samples.

| Reviewer-provided setup | Paired entry delta | Paired first-factory delta |
|---|---:|---:|
| Node permissions + JavaScript test guard | approximately −32 ms | +32.7 ms |
| Node permissions only | −24.5 ms | +24.4 ms |
| OS network denial only | −13.5 ms | +15.1 ms |

This supports the qualitative shift of SDK loading from entry to first factory
use, while showing that the numerical cost depends on instrumentation. The
author's startup headline is roughly 2.5–3 times the review's OS-only startup
delta, but that cross-harness comparison is **not a calibration factor**. Do not
rescale the author results or treat either setup as a Production estimate.

## Binding and limits

The baseline is `b7e8cc54`. The measured candidate was an isolated, uncommitted
one-file prototype on that base, identified by its bytes rather than the base
commit alone. The published factory matches that prototype:

- Source SHA-256: `b6be8d51a1d884221ff62622ce94956a0b0caeccf6f792c440966f4b46ebac5f`.
- Compiled JavaScript: `706c97340544051297c8e79c52aeb54ca7c2ba04e5984ca143a5aeba6d3a4fdd`.
- All 228 production build files match the measured candidate. New tests, docs
  and CI wiring change the whole-tree identity without changing those runtime
  bytes. The only build differences from baseline are `paymentConfig.js` and its
  source map.

The experiment used Node 24.22.0, firebase-functions 7.2.5 and Stripe 22.0.2 on a
Darwin arm64 host with 14 logical CPUs. Both arms had independent lockfile
installs. Source, build and harness bindings matched before and after. The
measured processes used an OS network-deny sandbox, narrow Node filesystem
permissions, a scratch HOME, synthetic project settings and a preload blocking
transports and secret-value reads. Tracked dotenv contents were excluded and
denied. The archive retains guards, controls, exact source/build hashes and logs;
its binding is recorded in the committed data.

These are fresh Node/module caches on a warm OS filesystem cache. The guard
preloads Node builtins and wraps filesystem reads; these costs are inside the
wall-time measurements. Real IncomingMessage/ServerResponse objects on an inert
Duplex exercise the installed SDK HTTP/CORS wrapper without a network socket or
Functions Framework. Browser, TLS/GFE, container/image startup, production CPU
allocation, token verification and RPC costs are outside these measurements.
The later payment diagnostic is not pooled with the directory cohort. No Cloud
Run saving or end-to-end speed percentage follows from these numbers.

The deferred import runs when a request first reaches `requireStripe`; its cost
under deployed request-time CPU allocation was not measured. An SDK import/load
failure also moves from entry loading to that first factory call. It propagates
through the existing caller's error handling; for example, the payment webhook's
existing catch returns HTTP 400 with `Webhook error`. No new retry or fallback is
added, and the local constructor timing does not exercise that request path.

## Permanent regression checks

After the production build, CI runs
`node --test e2e/performance/stripe-loading/*.test.mjs`. Each case starts a fresh
Node process against the real compiled entry or factory. Loading boundaries,
missing-key behavior, real SDK construction, fresh clients/keys, CommonJS/default
interop and load errors are behavioral assertions with no timing thresholds.
Preload guards and Node read permissions keep credentials unavailable and reject
unexpected transports; these portable test guards are not an OS sandbox.
File-denial controls exercise the JavaScript wrapper; the native Node read fence
is queried, rather than independently triggered by those controls. Failure
messages name trusted passed checkpoints and the next expected check, with
bounded guard counts. They exclude unknown child fields and raw error values;
separate diagnostic tests cover that output boundary.

Source-level factory tests also run in the ordinary Functions test/coverage
suites. `createRequire` is not intercepted by an ordinary `vi.mock("stripe")`;
the fresh-Node compiled-build tests provide the real loading boundary and
explicit CommonJS/default interop fixtures. Existing verification and permission
suites remain in place. Any deployment and Dev acceptance is a separate step through the normal guarded
release process; this experiment and PR authorize no live action. #650 remains
open.
