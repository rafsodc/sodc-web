# Functions runtime configuration guard

The supported deployment entrypoints check effective Functions configuration before
deployment. This implements the deployment-safety part of [#706](https://github.com/rafsodc/sodc-web/issues/706).
It does **not** reconcile the existing Dev configuration or establish that the
existing baseline is functionally correct.

## Supported boundary

- Node 24, Firebase CLI **15.22.3**, Functions SDK **7.2.5**, one local `default`
  codebase in `functions`, Gen 2 in `europe-west2`. CLI executable/module hashes are
  pinned. Upgrades require adapter/policy review and tests.
- Actual CLI dotenv loading, SDK manifest discovery, backend conversion and
  environment inheritance helpers are used. Full Firebase `prepare` never runs
  in the guard: it can enable APIs, write params and perform deployment work.
- Local SDK discovery receives the real read-only Firebase Admin SDK configuration,
  `GCLOUD_PROJECT` and quota project. It uses manifest-output mode, without invoking
  handlers or inheriting user dotenv, credential or token environment variables.
  Child output/errors are suppressed. Non-secret parameters (including unused or
  aliased declarations), extensions, custom hooks and unmodeled options fail closed.
- Metadata checks cover expected Functions, bounded runtime settings/identities,
  Cloud Run invoker bindings, all five Scheduler configurations, and exact secret
  project/bound/latest-version/state. Literal `latest` must be enabled and match the
  bound numeric version; an older enabled version cannot substitute for it. Secret
  payloads are never accessed. Permissions include Firebase, Resource Manager,
  Functions, Run/IAM, Scheduler and Secret Manager metadata viewers.
- IAM reads request policy version 3. Explicit conditional invoker bindings and
  downgraded `roles/run.invoker_withcond_*` aliases both block; unconditional
  version-1 policies remain supported.
- The two existing task trigger definitions are pinned by source-manifest hash.
  Retry, rate or invoker changes block pending adapter/policy review. Live Cloud
  Tasks queue state/enqueuer policy is **not** inspected or predicted. The Functions'
  private Cloud Run invoker state is checked.

This is a bounded point-in-time check, not a provider transaction. Post-deployment
configuration/identity/trigger/secret/Scheduler comparisons and the usual audit
remain required. Operators must coordinate concurrent changes.

### Transactional-template readiness boundary

The [transactional-template readiness audit](./deployment-checks.md#deployed-state-gate-and-remediation-limits)
is a separate full-preflight requirement. It reads current deployed sender state,
current per-Function fallback values and saved bindings; it does not assess the
candidate manifest or environment that this runtime guard reviews. Missing,
renamed or non-`ACTIVE` required mail senders fail readiness before deployment.
An environment-only candidate fix also remains blocked when the live sender has
neither a usable saved binding nor a usable fallback.

This limits ordinary deployment and resume paths to environments that already
satisfy the deployed-state gate. For existing active senders, an approved saved
binding can repair missing template configuration without a deployment, followed
by fresh readiness checks and full preflight. It cannot restore missing or failed
Functions. New-environment bootstrap (including Beta), sender creation/renaming,
and repairs that require deploying candidate configuration need a separately
reviewed staged bootstrap or recovery plan. Candidate-aware readiness is tracked
in [#743](https://github.com/rafsodc/sodc-web/issues/743), not an implemented exception.

The standalone `npm run deploy:functions` runner verifies the same current
full-preflight attestation before its CLI handoff. A runtime-configuration proposal
or passing guard receipt alone is not enough, and this command cannot bypass a
template-readiness failure. Do not use a raw deploy or modified/fabricated receipt
as a workaround. The one-time legacy migration exception below remains limited to
its separately authorized frozen cutover; it is not a general repair procedure.

## Directory Auth concurrency release hold (#650 / #767)

Source containing [#767](https://github.com/rafsodc/sodc-web/pull/767) raises the
request-local Auth batch limit from two to three. Before any Dev or Production
Functions release that includes `getSectionForUser` or `getSectionMembersMerged`,
follow the [concurrency rollout requirements](../performance/650-directory-auth-concurrency.md#validation-and-rollout),
even when releasing for another change. Keep Production at two until fresh
quota/traffic/configuration checks, a guarded proposal, preflight and separate
environment-specific authorization cover the three-worker change; retain scoped
acceptance evidence after release. Merging #767 is not rollout authorization.
This is a manual operator hold: this configuration guard does not enforce the
application's worker limit or authorize its rollout.

## Directory response compression release hold (#650)

A release containing the [directory compression implementation](../performance/650-directory-response-compression.md#validation-and-rollout)
also changes the HTTP representation of eligible JSON responses from
`getSectionForUser` and `getSectionMembersMerged`, including larger event replies
from the bundle endpoint. Follow its Dev-first acceptance and separate
environment-specific proposal/preflight/authorization requirements even when
releasing Functions for another change. This manual hold adds no guard bypass or
deployment authorization; the handlers and their verification/permission checks
remain unchanged.

## Prepare and review

An existing endpoint's changed secret bindings fail before proposals, including
additions, removals and renames. The bounded
[checkout reconciliation Notify repair](./notify-secret-binding-repair.md) is a
separately reviewed configuration-only operation for #744/#745. It does not weaken
this guard or replace its receipts; ordinary deployment needs fresh preflight
after that repair passes. Other secret-contract changes remain blocked.

Stage the target Vite file and matching non-secret Functions project file in an
isolated reviewed checkout. Never edit/delete tracked `functions/.env` to change
resolution behavior. Install both locked dependency trees and build Functions:

```sh
npm ci
npm ci --prefix functions
npm --prefix functions run build
node scripts/functions-config-guard.mjs --env prod --propose > /private/tmp/functions-config-proposal.json
```

Normal mode resolves `.env` plus exactly one of `.env.<project-id>` or `.env.<alias>`
using the CLI. Both suffixes together are rejected. A target-specific file is
mandatory; the common placeholder alone cannot prove target configuration was
staged. File **existence**, including an empty file, selects Firebase replacement
semantics rather than inheritance.

Every endpoint's proposed application environment must equal its existing one,
distinguishing absent, empty and nonempty values. This catches partial files and
accidental broadening of endpoint-scoped settings. Normal mode requires the
target's canonical `APP_BASE_URL` and bucket. Preservation also rejects any
nonempty inherited origin or bucket for the wrong environment. The non-local application URL, Notify
delivery ceiling and enabled section-file settings are required. Optional template
fallbacks may be absent or intentionally empty; `GOV_NOTIFY_SERVICE_ID` is optional.
`ENV_NAME` and `PERMITTED_PROJECT_IDS` are reset-tool guardrails, not mandatory
application runtime settings. Tests do not depend on real ignored project files.

The six core announcement/mode-administration consumers listed in
`config/deployment-check.json` must have valid, consistent
`GOV_NOTIFY_DELIVERY_MODE` values in the proposed effective configuration. Missing,
blank, invalid or inconsistent ceilings block even `--propose` and an explicit
preservation review. The check matches the runtime parser's case/whitespace rules,
does not read keys or contact Notify, and reports names/counts rather than values.
Unrelated Functions, including the reviewed empty-environment `deleteMyAccount`
creation, are outside this bounded consumer contract. The general deployment audit
also checks the live core-consumer metadata, including after a Hosting-only release.
See the [Dev repair procedure](./govuk-notify-delivery-modes.md#recover-the-dev-announcement-configuration)
for the confirmed missing-ceiling failure. It requires a reviewed complete dotenv
environment; a partial dotenv file is not an overlay.

`--propose` emits **REVIEW_REQUIRED**, never a passing receipt. Inspect the exact
endpoint/key/hash deltas and replace `reviewedBy` and `reason` with the actual review.
Unedited placeholders (also with whitespace or different case) are rejected. Use
the direct `node` command when redirecting JSON to avoid npm's command banner.

An intentional environment update uses review `mode: "change-environment"`. It
authorizes only its exact before/after hashes and listed policy deviations. It
cannot by itself authorize new Functions, runtime identities, invokers, secret
versions, custom hooks or unsupported trigger changes. The narrow callable-creation
contract below requires an additional exact `endpointCreations` review.

SDK reset-null options require care. Known defaults (default compute identity,
ingress, timeout, zero minimum instances and absent VPC) are compared explicitly.
`maxInstanceCount: null` has provider/quota-dependent behavior. Its exact
`providerDefaultResets` list requires review even with no environment delta. This
does **not** mean a healthy project is misconfigured or guarantee a post-deploy
value. The guard never assumes the observed value 20 is a universal default.

After review, use the same record for full genuine preflight and deployment:

```sh
export SODC_FUNCTIONS_CONFIG_REVIEW=/private/tmp/functions-config-reviewed.json
npm run deployment:preflight -- --env prod
npm run deploy:prod -- --from functions
```

That wrapper resumes Functions, Hosting, then audit. For **Functions only**, use:

```sh
npm run deploy:functions -- --env prod
# Equivalent from functions/: npm run deploy -- --env prod
```

Both require the full preflight and existing authorization-migration receipt. They
do not rerun/grant migrations. Do not substitute raw `firebase deploy --only functions`.

### Functions completion evidence

The guarded runner requires more than exit status 0. It runs the same pinned
CLI with `--json` and a tracked CommonJS preload. The preload observes
`Fabricator.applyPlan` without editing vendor files or changing its arguments,
Promise, fulfilled result or thrown error. Before Function upserts, it rejects
deletions/recreations and plans outside the guard's exact project, region, default
codebase and existing/reviewed-creation inventory. This is after CLI preparation;
it is not a promise that no preparation API action has occurred.

The completion witness contains only scoped Function identifiers, operation kinds,
fixed outcome/reason values and local attempt/binding digests. Create/update
results must cover their planned endpoints exactly once; explicit unchanged
skips are valid without a new revision or mutation result. Missing, duplicate,
unexpected or failed results cannot establish completion. This also detects
pinned-CLI changesets whose rejection is dropped from the vendor summary.

Success requires one valid witness on a separate pipe, one terminal Functions-only
JSON success object and a clean process exit. Raw CLI stdout/stderr is not echoed
or retained by the runner. Output limits, malformed/missing evidence, signals,
nonzero exits and even a premature exit 0 fail closed without an automatic deployment
retry, rollback or queue concurrency/retry change. The CLI's own existing debug-log
behaviour is separate; keep debug logs private and out of evidence archives.

Each attempt replaces the local latest-completion record with `IN_PROGRESS`
before dispatch. `PASS` is written only after all completion checks, any existing
creation postcheck and a second frozen-input fence pass. A partial/unconfirmed
attempt remains non-PASS. Records are in
`.firebase/functions-deployment-completion/<env>.json`, separate from guard and
preflight receipts; they are evidence, not authorization to retry a release.

New finalized completion records also contain `diagnostics` with schema
`sodc-functions-process-diagnostics/v1`. It records the child outcome, terminal
JSON classification and witness classification independently. For example,
`terminalState: "SUCCESS"` with `witnessState: "MISSING"` remains `UNCONFIRMED`;
a nonzero exit can retain both a successful terminal result and a valid witness.
`transportCode` is a fixed reason code with the same first-failure priority as
the command result. The independent states retain simultaneous failures that
this one code cannot describe. A stream-read failure is recorded separately.
It does not identify the failed stream; channel classifications describe the
bytes received, which may be incomplete when this flag is true. `MISSING` means
no bytes were received, without establishing why.

The only output-volume observations are stdout and witness byte counts capped
at their limits plus one (1,048,577 and 524,289), and whether any stderr was
observed. Counts at the cap mean overflow, not the complete output size. These
fields contain no output excerpts, raw errors, signals, arguments, paths or
output hashes. Stderr is drained without retaining its contents. The runner
validates the diagnostic schema before recording it; invalid or unavailable
diagnostics become `UNAVAILABLE` with unknown counts/flags set to `null`.
If the final local check blocks before execution, the child is `NOT_STARTED`.
If execution throws without a result, its child outcome is `UNAVAILABLE`, since
the runner cannot infer whether a child ran or any provider request occurred.
Invalid context and synchronous or asynchronous start failures also leave channel
observations unavailable with null counts/flags. They omit `terminalSuccess` and
witness evidence entirely, since no child terminal result was parsed.

Diagnostics describe the child transport, not the overall release. Successful
child evidence may coexist with `UNCONFIRMED` when a later creation check or
frozen-input check fails. No diagnostic field can replace the validated witness,
terminal result, clean exit or postchecks required for `PASS`. Older records
without diagnostics keep their existing meaning and remain supported. In older
failure records, `terminalSuccess: false` may have resulted from witness
validation failing; it cannot establish what the terminal parser saw. Retain
those historical records unchanged. These observations do not identify the
cause of the earlier unconfirmed attempts or authorize a retry.
A runner killed before finalization can leave `IN_PROGRESS` without diagnostics.

#### Natural early exit and source-token retries

The preload also observes natural process shutdown (`beforeExit`), without a
timer or forced process exit. If no deployment plan was called it emits a scoped
`INTERRUPTED` witness with `apply-plan-not-started-at-exit` and no endpoint rows.
If a validated plan is still pending, it uses `apply-plan-pending-at-exit`, retains
the planned operation kinds and marks every outcome `missing`. These are unknown
outcomes, not confirmed endpoint failures or skips. The preload sets exit code 1
only when no nonzero exit code is already set. It emits an interruption at most once, even if an
unrelated shutdown listener briefly revives the process. A later settlement never
upgrades that interruption, and any new plan invocation is refused before
validation or vendor dispatch. This keeps a no-plan observation true after revival,
including when the witness pipe was unavailable. A completed plan followed by a stalled command keeps
its completed witness but still fails the separate terminal-result requirement.
Explicit `process.exit`, fatal termination, a broken witness pipe or a killed
parent can still leave missing evidence; this hook is not a shutdown guarantee.

`diagnostics.witnessState` can now be `INTERRUPTED`. It stays `UNCONFIRMED` at the
release level, not `PARTIAL` or `PASS`. Older witnesses and completion records keep
their existing interpretation. The Hosting gate cannot accept an interrupted
witness even if another field says PASS or the terminal JSON says success.

The same preload installs a narrow adapter for the hash-pinned CLI 15.22.3 V2
create/update source-token scraper. The first create or update in a changeset becomes a
token producer. If its API request fails before polling starts, the vendor queue
may retry while the scraper is FETCHING. The unadapted producer then waits for
its own token; polling and the outer abort cannot run, and Node can exit with a
pending promise after all active handles drain.

The adapter gives each V2 create/update its own scraper facade. Only a producer
retry for the same still-fetching, non-aborted promise may proceed again without
a token, just as its first attempt did. Siblings still await the original shared
scraper. Promise replacement on expiry/reset invalidates ownership; an aborted
promise is recorded in a shared weak set so abort/resolution races cannot confer
ownership. Polling and abort still delegate to the original scraper. This covers
mixed creates/updates and independent changesets. The vendor method's returned
promise and errors remain unchanged.

No installed vendor file, optimization flag, provider URL/body, queue retry code,
retry count, backoff, concurrency, permission check or release gate is changed.
The repair allows the vendor's already-configured retry to reach the API instead
of waiting for itself. Such retries can therefore perform more provider work than
the stalled path; this is not a new parent-level deployment retry and still needs
the usual exact release approval. SourceTokenScraper, executor, throttler and
experiment modules, along with the queue and operation poller, are additionally
hash-pinned. Permanent tests use synthetic
providers; an offline compatibility experiment also exercises the installed real
vendor algorithms with all network access denied.

This does not repair every possible vendor stall. In the pinned throttler,
`onTaskFailed` does not start the next queued task after retry exhaustion. If all
active slots are lost while work remains queued, the plan can still remain
pending; natural shutdown reports INTERRUPTED rather than success. Queue retry
settings are unchanged. Successful source-token retries can also take longer
than the old prematurely exiting path, because siblings now wait for the producer
to finish its existing retries. Neither limit justifies an automatic deployment
retry or a changed completion verdict.

This reproduces and repairs a mechanism compatible with #767's missing output;
it does not establish that attempt's actual retry code, optimization setting or
cause. Its original UNCONFIRMED record and sealed evidence stay unchanged. There
is no automatic retry, receipt repair, retrospective acceptance or deployment
authorization. Any future attempt needs a fresh proposal, exact review, genuine
preflight and separate execution approval against the current baseline.

Full-stack Hosting publication, including `--from hosting`, requires a matching
PASS for the exact saved guard, source, build, CLI and SDK identity. It rechecks
local inputs and the completion record after waits. A changed guard or a later
failed attempt invalidates prior completion. Direct frontend-only Hosting releases
keep their existing separate path and do not require a new Functions deployment.

Completion means the pinned CLI reported all intended operations complete. It
does not establish fresh provider-state preservation, archive/executable equality,
effective defaults or functional correctness. Post-deployment metadata/audit and
runtime acceptance remain required. Coordinate concurrent releases as before;
local records are not a provider transaction or a cross-checkout deployment lock.
The earlier mixed Dev release is not retroactively accepted by this mechanism.

### Bounded legacy migration exception

The one-time current-authorization migration's
[`functions` phase and deferred deployments in `open`](./authorization-migration-tool.md#functions-deployment-exception)
use `scripts/authorization-migration-cloud.mjs` and its pinned staged-deployment
adapter directly. The ordinary guard's completed receipt and normal active
inventory/invocation/Scheduler prerequisites are unavailable during that approved,
frozen legacy cutover. This is an explicit exception within the migration tool's
reviewed project/run/source, phase gates and provider proofs, not a general raw CLI
escape or a configuration-preservation guarantee. Review configuration separately
in that migration plan. Once the target receipt exists, ordinary releases must
use the guarded npm paths; do not repeat a migration to bypass a guard failure.

## Reviewed callable creation

The creation allowlist currently contains only `deleteMyAccount`. All deployed
endpoints must still exist in the source manifest, and any other missing source
endpoint, extra live endpoint or endpoint deletion is blocked. Allowed creation
is not automatic approval: both normal and preservation modes require a matching
review of the exact `endpointCreations` proposal, bound to the commit, compiled
manifest, project, environment, existing provider baseline and dotenv inputs.

A creation proposal records the new name, region, Gen 2 Node 24 runtime, entry
point, callable trigger, default compute identity, explicit CPU/memory/concurrency/
instance/timeout/ingress limits, application-environment hashes, public callable
invoker and zero secret bindings. The callable's explicit source limits must match
its policy contract; ambiguous reset-null instance maxima, custom identities,
secret bindings and other trigger types are refused. The pinned CLI's release
fabricator is also hashed because it establishes new callable public-invoker
semantics. This does not grant unauthenticated application access: the callable
still enforces its own current member authentication and deletion checks.

In `preserve-existing` mode, the new endpoint receives **no application environment**.
This faithfully matches the actual empty `configDir` handed to the pinned CLI:
only already-deployed endpoints inherit their own settings. No other endpoint is
invented or used as an environment template. For `deleteMyAccount`, the reachable
Auth/Data Connect erasure path uses platform project configuration and its fixed
region; it does not send mail or use the application URL, section-file settings
or Notify keys. Missing policy-required application keys remain listed deviations
and require explicit review, rather than being silently waived. In dotenv mode,
the canonical application values are included in the exact creation contract and
its reviewed environment changes.

`--propose` still performs no provider writes and never produces a passing receipt.
The existing genuine preflight, authorization-migration receipt and guarded npm
deployment paths remain mandatory. Fresh verification before the deployment command
must see the same absent new endpoint and the same existing baseline. If creation
has already appeared or any provider/source input changes, the old creation review
and receipt are rejected; collect and review a fresh proposal. After deployment,
the guarded Functions runner automatically verifies the actual runtime, identity,
invoker, empty-or-reviewed environment and absence of secrets before returning
success. A verification failure stops a full release before Hosting. The Hosting
stage also performs fresh creation verification, including when resuming directly
with `--from hosting`, so the resume path cannot skip the creation gate. On success,
the sanitized proof is written to the ignored
`.firebase/functions-config-guard/<env>-creation-verification.json`; the stale
pre-creation receipt is not overwritten. Any stale creation proof is removed
before the command so a failed attempt cannot leave an old PASS result. Existing-only releases do not invoke
this creation-specific postcheck. The same read-only check can be repeated before
publishing the UI:

```sh
node scripts/functions-config-guard.mjs --env dev --verify-creations
```

This uses the recorded pre-creation intent without treating it as approval of the
new provider baseline. It checks that every reviewed creation is now present,
local inputs are identical, prior endpoint contracts are unchanged (apart from
expected deployed-revision metadata), and Scheduler/secret baselines still match.
It returns a sanitized proof and does not replace the stale receipt. Then run the
normal deployment audit and hosted disposable fixture validation. A pre-creation proposal is not proof of the resulting service.

## Explicit preservation

When canonical local dotenv differs from deployed settings, normal mode blocks.
Do not copy local values into Dev to make it pass. To review preserving the existing
per-endpoint baseline instead:

```sh
export SODC_FUNCTIONS_CONFIG_MODE=preserve-existing
node scripts/functions-config-guard.mjs --env dev --propose > /private/tmp/dev-preservation-proposal.json
```

The CLI resolves an actually empty temporary `configDir`, with no effective
non-secret params. Its inheritance helper preserves each endpoint independently.
The proposal lists existing missing/empty policy deviations and default resets.
An incorrect nonempty `APP_BASE_URL` or `SECTION_FILES_BUCKET`, including a
whitespace-only value, blocks even a preservation proposal or reviewed override.
Absent/empty inherited values remain listed deviations requiring exact review.
The mandatory core-consumer delivery-ceiling check above is an exception: a
review cannot approve preserving the absence that makes those callables fail.
After review, set `SODC_FUNCTIONS_CONFIG_REVIEW` to the reviewed JSON and retain the
same mode/review for preflight and deployment. Review mode must be
`preserve-existing`, with **zero** application environment changes. This explicitly
retains an existing baseline for the release; Dev reconciliation remains separate.

## Fresh checks and handoff

The preflight guard runs after Functions build. Its ignored private receipt at
`.firebase/functions-config-guard/<env>.json` binds commit/tree, actual tracked
bytes, compiled build, SDK manifest/config context, dotenv existence/hashes,
Firebase config/aliases/policy/lockfiles, tools, review and provider baseline.
Reports contain key names, states, hashes and bounded metadata, never environment
values or credentials. Parse/child/provider failures use static sanitized codes.

The wrapper checks fresh metadata before its first remote deployment and immediately
before Functions, also on `--from dataconnect`/`--from functions`. A SHA-only old
attestation cannot bypass this. Source, ignored dotenv, build, SDK/tool or provider
changes block; a partial failed deployment can require fresh review/preflight.

The runner snapshots checked dotenv privately and copies hash-bound `.firebaserc`
so aliases still resolve. A temporary Functions-only Firebase config uses absolute
source/configDir paths. Only the canonical build hook is supported; it is suppressed
in the temporary config because preflight already built and hash-bound that artifact.
After the final local check, the runner awaits one pinned CLI command without retry
and removes temporary files in `finally`. Canonical source/config/dotenv stay intact.

Coverage applies to these npm entrypoints. Raw Firebase CLI commands are not
intercepted. No local guard atomically locks provider state or a checkout edited
after its final check; isolate the release and retain post-deploy evidence.

`npm run test:deploy-safety` uses temporary repositories and fake provider/CLI
adapters: no credentials, network, global Firebase installation or real ignored
configuration. It covers scoped/partial env, aliases, params, latest-secret drift,
review records, supported contracts, stale receipts and input changes during the
check/mutation handoff. CI warning gates and application checks are unchanged.
