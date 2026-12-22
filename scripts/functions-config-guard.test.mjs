import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  GUARD_SCHEMA, REVIEW_SCHEMA, GuardError, applicationEnvironment, assertScheduledTarget, assertSecretMetadata, assertSupportedManifest,
  bytesDigest, configurationProposal, digest, environmentDelta, environmentProjection, evaluateConfiguration, verifyGuardReceipt,
} from "./functions-config-guard-lib.mjs";
import { collectAssessment, guardPath, loadPinnedCli, metadataProvider, runFunctionsConfigGuard, verifyCreatedEndpointContracts } from "./functions-config-guard.mjs";
import { applyFromStage, createDeploymentPlan, runDeploymentPlan } from "./deploy-environment-lib.mjs";
import { deployGuardedFunctions } from "./functions-deploy.mjs";
import { unavailableProcessDiagnostics } from "./functions-deploy-diagnostics.mjs";

function completedExecution(context) {
  return {status: 0, completion: {terminalSuccess: true, code: null,
    diagnostics: {...unavailableProcessDiagnostics(), childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "COMPLETE",
      outputReadFailed: false, stdoutBytesCapped: 32, witnessBytesCapped: 500, stderrObserved: false}, witness: {
    schemaVersion: "sodc-functions-deploy-witness/v1", attemptId: context.attemptId, bindingSha256: context.bindingSha256,
    guardSha256: context.guardSha256, projectId: context.projectId, region: context.region, status: "COMPLETE", reason: null,
    endpoints: context.endpoints.map(({id, kind}) => ({id, operation: kind === "create" ? "create" : "update", outcome: "success"})),
  }}};
}

const projectId = "sodc-web";
const region = "europe-west2";
const directories = [];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((file) => rm(file, { recursive: true, force: true })));
});

function baseDecision() {
  const environment = environmentProjection({ APP_BASE_URL: "https://sodc-web.web.app", OPTIONAL: "" });
  return { binding: { gitSha: "a".repeat(40), projectId, mode: "dotenv", inputs: { ".env": "hash" } },
    endpoints: [{ name: "example", before: environment, after: structuredClone(environment) }],
    policy: { requiredEnvironmentKeys: ["APP_BASE_URL"], allowedEmptyEnvironmentKeys: ["OPTIONAL"] },
    baseline: { functions: ["example"], secrets: [], schedulers: ["job"] } };
}

function reviewFor(decision, mode = "change-environment") {
  return { ...configurationProposal(decision), mode, reviewedBy: "operator", reason: "Reviewed exact scoped hashes" };
}

describe("configuration decisions and sanitized reports", () => {
  it("preserves exact values and distinguishes an empty value from an absent key", () => {
    const decision = baseDecision();
    expect(evaluateConfiguration(decision).environmentChanges).toEqual([]);
    delete decision.endpoints[0].after.OPTIONAL;
    expect(configurationProposal(decision).environmentChanges[0]).toMatchObject({ key: "OPTIONAL", before: { state: "empty" }, after: { state: "absent" } });
    expect(() => evaluateConfiguration(decision)).toThrow("unreviewed-application-environment-change");
  });
  it("rejects a common placeholder plus a partial project file that removes endpoint-scoped keys", () => {
    const decision = baseDecision();
    decision.endpoints.push({ name: "fileOnly", before: environmentProjection({ BUCKET: "private", APP_BASE_URL: "" }),
      after: environmentProjection({ APP_BASE_URL: "" }) });
    expect(() => evaluateConfiguration(decision)).toThrow("unreviewed-application-environment-change");
    expect(configurationProposal(decision).environmentChanges.some((change) => change.endpoint === "fileOnly" && change.key === "BUCKET")).toBe(true);
  });
  it("requires explicit reviewed preservation and reports existing deviations without endorsing them", () => {
    const decision = baseDecision();
    decision.binding.mode = "preserve-existing";
    decision.endpoints[0].before = decision.endpoints[0].after = environmentProjection({ APP_BASE_URL: "" });
    expect(() => evaluateConfiguration(decision)).toThrow("preservation-requires-explicit-review");
    const review = reviewFor(decision, "preserve-existing");
    expect(evaluateConfiguration({ ...decision, review }).policyDeviations).toEqual([{ endpoint: "example", key: "APP_BASE_URL", reason: "required-nonempty" }]);
  });
  it("allows only the reviewed exact environment delta, never an additional key or broader endpoint scope", () => {
    const decision = baseDecision();
    decision.endpoints[0].after.APP_BASE_URL = environmentProjection({ APP_BASE_URL: "https://new.example" }).APP_BASE_URL;
    const review = reviewFor(decision);
    expect(evaluateConfiguration({ ...decision, review }).environmentChanges).toHaveLength(1);
    decision.endpoints.push({ ...decision.endpoints[0], name: "another" });
    expect(() => evaluateConfiguration({ ...decision, review })).toThrow("review-does-not-match-exact-proposal");
  });
  it.each(["reviewedBy", "reason"])("rejects an unedited proposal sentinel in %s", (key) => {
    const decision = baseDecision();
    const review = { ...reviewFor(decision), [key]: "REPLACE_AFTER_REVIEW" };
    expect(() => evaluateConfiguration({ ...decision, review })).toThrow("invalid-review-record");
    review[key] = "  replace_after_review  ";
    expect(() => evaluateConfiguration({ ...decision, review })).toThrow("invalid-review-record");
  });
  it("never permits preservation to authorize a changed value", () => {
    const decision = baseDecision();
    decision.endpoints[0].after.OPTIONAL = environmentProjection({ OPTIONAL: "new" }).OPTIONAL;
    expect(() => evaluateConfiguration({ ...decision, review: reviewFor(decision, "preserve-existing") })).toThrow("preservation-cannot-change-environment");
  });
  it("requires explicit exact review of provider-dependent resets rather than predicting quota defaults", () => {
    const decision = { ...baseDecision(), providerDefaultResets: [{ endpoint: "example", field: "maxInstanceCount", currentSha256: digest(20), reason: "provider-dependent-reset" }] };
    expect(() => evaluateConfiguration(decision)).toThrow("provider-default-resets-require-review");
    const review = reviewFor(decision, "preserve-existing");
    expect(evaluateConfiguration({ ...decision, review }).providerDefaultResets).toHaveLength(1);
    decision.providerDefaultResets[0].currentSha256 = digest(21);
    expect(() => evaluateConfiguration({ ...decision, review })).toThrow("unreviewed-provider-default-resets");
  });
  it("binds review to both local inputs and provider baseline", () => {
    const decision = baseDecision();
    const review = reviewFor(decision);
    expect(() => evaluateConfiguration({ ...decision, binding: { ...decision.binding, projectId: "other" }, review })).toThrow("review-does-not-match");
    expect(() => evaluateConfiguration({ ...decision, baseline: { ...decision.baseline, secrets: ["changed"] }, review })).toThrow("review-does-not-match");
  });
  it("reports only hashes/states and filters the explicit managed-key allowlist", () => {
    const secretLikeValue = "PRIVATE_DO_NOT_PRINT_12345";
    expect(JSON.stringify(environmentProjection({ VALUE: secretLikeValue }))).not.toContain(secretLikeValue);
    expect(applicationEnvironment({ VALUE: "", GCLOUD_PROJECT: projectId, FUTURE_MANAGED_KEY: "keep" })).toEqual({ VALUE: "", FUTURE_MANAGED_KEY: "keep" });
    expect(digest("")).toBe("12ae32cb1ec02d01eda3581b127c1fee3b0dc53572ed6baf239721a03d82e126");
    expect(() => environmentProjection({ "invalid-key": secretLikeValue })).toThrow("invalid-environment-shape");
  });
});

describe("SDK parameter and trigger boundaries", () => {
  const manifest = () => ({ specVersion: "v1alpha1", endpoints: { example: { platform: "gcfv2", region: [region], labels: {}, callableTrigger: {} } },
    params: [{ name: "SECRET", type: "secret" }] });
  it("accepts the SDK empty-label/reset shape", () => expect(() => assertSupportedManifest(manifest(), region)).not.toThrow());
  it.each(["string", "int", "boolean", "list"])("rejects discovered %s params regardless of how they were declared", (type) => {
    const value = manifest(); value.params.push({ name: "ALIASED_UNUSED_PARAMETER", type });
    expect(() => assertSupportedManifest(value, region)).toThrow("non-secret-or-unsupported-parameter");
  });
  it("rejects event triggers, new platforms and multi-region endpoint scope", () => {
    const value = manifest(); value.endpoints.example.region.push("us-central1");
    expect(() => assertSupportedManifest(value, region)).toThrow("unsupported-platform-or-region");
    value.endpoints.example.region = [region]; value.endpoints.example = { platform: "gcfv2", region: [region], eventTrigger: {} };
    expect(() => assertSupportedManifest(value, region)).toThrow("unsupported-endpoint-option");
  });
  it("rejects schedule retry/unknown options and task invoker changes, including reset-null", () => {
    const value = manifest(); delete value.endpoints.example.callableTrigger;
    value.endpoints.example.scheduleTrigger = { schedule: "every 5 minutes", retryConfig: { retryCount: 10 } };
    expect(() => assertSupportedManifest(value, region)).toThrow("schedule-retry-or-unknown-options");
    delete value.endpoints.example.scheduleTrigger;
    for (const invoker of [["public"], null]) {
      value.endpoints.example.taskQueueTrigger = { invoker };
      expect(() => assertSupportedManifest(value, region)).toThrow("task-invoker-or-unknown-options");
    }
  });
});

describe("exact secret version metadata", () => {
  const endpoints = [{ secretEnvironmentVariables: [{ projectId, key: "SECRET", secret: "SECRET", version: "1" }] }];
  const metadata = () => ({ SECRET: { name: `projects/${projectId}/secrets/SECRET/versions/1`, state: "ENABLED" } });
  it("accepts exact same-project pinned/latest enabled metadata without any payload", () => {
    expect(assertSecretMetadata(endpoints, ["SECRET"], metadata(), projectId)).toEqual([metadata().SECRET && { name: "SECRET", resource: metadata().SECRET.name, state: "ENABLED" }]);
  });
  it.each(["DISABLED", "DESTROYED"])("blocks literal latest in %s state even if an older enabled pin exists", (state) => {
    const value = metadata(); value.SECRET = { ...value.SECRET, state, name: `projects/${projectId}/secrets/SECRET/versions/2` };
    expect(() => assertSecretMetadata(endpoints, ["SECRET"], value, projectId)).toThrow("secret-latest-version-or-state-drift");
  });
  it.each(["DISABLED", "DESTROYED"])("blocks a %s version even when latest still matches its pin", (state) => {
    const value = metadata(); value.SECRET.state = state;
    expect(() => assertSecretMetadata(endpoints, ["SECRET"], value, projectId)).toThrow("secret-latest-version-or-state-drift");
  });
  it.each(["latest", "not-numeric", ""])("rejects the unpinned secret version %s even if metadata matches", (version) => {
    const value = structuredClone(endpoints); value[0].secretEnvironmentVariables[0].version = version;
    const matching = metadata(); matching.SECRET.name = `projects/${projectId}/secrets/SECRET/versions/${version}`;
    expect(() => assertSecretMetadata(value, ["SECRET"], matching, projectId)).toThrow("cross-project-or-unpinned-secret");
  });
  it("blocks a newer enabled latest, missing metadata, cross-project refs, mixed pins, and unused new params", () => {
    const newer = metadata(); newer.SECRET.name = `projects/${projectId}/secrets/SECRET/versions/2`;
    expect(() => assertSecretMetadata(endpoints, ["SECRET"], newer, projectId)).toThrow("secret-latest");
    expect(() => assertSecretMetadata(endpoints, ["SECRET"], {}, projectId)).toThrow("secret-latest");
    const cross = structuredClone(endpoints); cross[0].secretEnvironmentVariables[0].projectId = "other";
    expect(() => assertSecretMetadata(cross, ["SECRET"], metadata(), projectId)).toThrow("cross-project");
    const mixed = [...endpoints, { secretEnvironmentVariables: [{ ...endpoints[0].secretEnvironmentVariables[0], version: "2" }] }];
    expect(() => assertSecretMetadata(mixed, ["SECRET"], metadata(), projectId)).toThrow("secret-latest");
    expect(() => assertSecretMetadata(endpoints, ["UNUSED"], metadata(), projectId)).toThrow("unbound-secret");
  });
});

describe("existing Scheduler endpoint aliases", () => {
  const contract = { projectId, region, endpointId: "reconcileSectionFiles", runUri: "https://reconcilesectionfiles-example.a.run.app",
    serviceAccount: "123-compute@developer.gserviceaccount.com" };
  it.each(["https://reconcilesectionfiles-example.a.run.app", "https://reconcilesectionfiles-example.a.run.app/",
    `https://${region}-${projectId}.cloudfunctions.net/reconcileSectionFiles`])("accepts only the verified same-endpoint target %s", (uri) => {
    expect(() => assertScheduledTarget({ uri, httpMethod: "POST", oidcToken: { serviceAccountEmail: contract.serviceAccount, audience: uri } }, contract)).not.toThrow();
  });
  it.each(["https://unrelated.run.app", `https://${region}-other-project.cloudfunctions.net/reconcileSectionFiles`,
    `https://${region}-${projectId}.cloudfunctions.net/anotherFunction`, "https://reconcilesectionfiles-example.a.run.app/?query=1"])("rejects target %s", (uri) => {
    expect(() => assertScheduledTarget({ uri, httpMethod: "POST", oidcToken: { serviceAccountEmail: contract.serviceAccount, audience: uri } }, contract)).toThrow("schedule-target-or-identity");
  });
  it("rejects changed identity/audience even on an accepted URI", () => {
    expect(() => assertScheduledTarget({ uri: contract.runUri, httpMethod: "POST", oidcToken: { serviceAccountEmail: "other", audience: contract.runUri } }, contract)).toThrow("schedule-target-or-identity");
    expect(() => assertScheduledTarget({ uri: contract.runUri, httpMethod: "POST", oidcToken: { serviceAccountEmail: contract.serviceAccount, audience: "https://other" } }, contract)).toThrow("schedule-target-or-identity");
  });
});

describe("attestation and resumed deployment ordering", () => {
  const receipt = () => ({ schemaVersion: GUARD_SCHEMA, status: "PASS", binding: baseDecision().binding, baseline: baseDecision().baseline, reviewSha256: null });
  it.each(["gitSha", "inputs", "cli", "buildSha256"])("rejects changed %s after preflight", (key) => {
    const saved = receipt(); const current = structuredClone(saved); current.binding[key] = "changed";
    expect(() => verifyGuardReceipt(saved, current)).toThrow("local-inputs-changed");
  });
  it("rejects provider/review drift and missing prior receipt", () => {
    const saved = receipt();
    expect(() => verifyGuardReceipt(saved, { ...saved, baseline: {} })).toThrow("provider-contract-changed");
    expect(() => verifyGuardReceipt(saved, { ...saved, reviewSha256: "new" })).toThrow("review-changed");
    expect(() => verifyGuardReceipt(null, saved)).toThrow("missing-passing");
  });
  it.each([undefined, "dataconnect", "functions"])("checks config before any remote mutation when resuming from %s", async (from) => {
    const plan = applyFromStage(createDeploymentPlan("dev", "a".repeat(40)), from);
    const steps = [];
    await expect(runDeploymentPlan(plan, async (step) => {
      steps.push(step.id);
      if (["functions-config-record", "functions-config-verify", "guarded-functions-deploy"].includes(step.kind)) throw new Error("BLOCKED");
      return { stdout: "" };
    })).rejects.toThrow("BLOCKED");
    expect(steps).not.toContain("deploy-dataconnect");
    expect(steps).not.toContain("deploy-hosting");
  });
});

// Each test creates a clean, self-contained repository. No ignored real project files,
// installed global CLI, credentials, internet, SDK, or provider are needed in CI.
async function fixture({ publicInvoker = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "functions-guard-test-")); directories.push(root);
  for (const directory of ["config", "functions/lib"]) await mkdir(path.join(root, directory), { recursive: true });
  const policy = { requiredEnvironmentKeys: ["APP_BASE_URL", "SECTION_FILES_BUCKET"], allowedEmptyEnvironmentKeys: ["OPTIONAL"],
    supportedTaskQueueTriggers: {}, externalSchedulerJobs: ["scanner"], appBaseUrls: { dev: "https://sodc-web.web.app" } };
  const values = { APP_BASE_URL: policy.appBaseUrls.dev, SECTION_FILES_BUCKET: `${projectId}.firebasestorage.app`, OPTIONAL: "" };
  const files = { ".gitignore": ".firebase\nfunctions/.env*\nfunctions/lib\n", ".firebaserc": { projects: { dev: projectId } },
    "firebase.json": { functions: [{ source: "functions", disallowLegacyRuntimeConfig: true, predeploy: ['npm --prefix "$RESOURCE_DIR" run build'] }] },
    "config/functions-config-guard.json": policy, "config/deployment-check.json": { region, expectedPublicInvokerFunctions: publicInvoker ? ["example"] : [], govNotifyDeliveryModeFunctions: [] },
    "functions/package.json": { main: "lib/index.js", engines: { node: "24" } }, "functions/package-lock.json": {}, "package-lock.json": {}, "functions/lib/index.js": "test" };
  for (const [file, value] of Object.entries(files)) await writeFile(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  const projectFile = path.join(root, `functions/.env.${projectId}`);
  await writeFile(projectFile, Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q"); git("add", "."); git("-c", "user.name=Guard Test", "-c", "user.email=guard@synthetic.invalid", "commit", "-qm", "fixture");
  const manifestResult = { manifest: { specVersion: "v1alpha1", endpoints: { example: { region: [region], platform: "gcfv2", callableTrigger: {} } },
    params: [{ name: "SECRET", type: "secret" }] }, sdk: { version: "fake" } };
  const sc = { availableCpu: "1", availableMemory: "256Mi", ingressSettings: "ALLOW_ALL", timeoutSeconds: 60,
    maxInstanceRequestConcurrency: 80, serviceAccountEmail: "123-compute@developer.gserviceaccount.com", allTrafficOnLatestRevision: true,
    service: `projects/${projectId}/locations/${region}/services/example`, uri: "https://example.run.app", revision: "revision",
    environmentVariables: { ...values }, secretEnvironmentVariables: [{ key: "SECRET", secret: "SECRET", projectId, version: "1" }] };
  const functions = [{ name: `projects/${projectId}/locations/${region}/functions/example`, state: "ACTIVE", buildConfig: { runtime: "nodejs24", entryPoint: "example" },
    serviceConfig: sc, labels: { "deployment-callable": "true" } }];
  const provider = { functions: vi.fn(async () => functions), schedulers: vi.fn(async () => [{ name: `projects/${projectId}/locations/${region}/jobs/scanner`, state: "ENABLED" }]),
    project: vi.fn(async () => ({ projectId, projectNumber: "123" })), firebaseConfig: vi.fn(async () => ({ projectId })),
    latestSecret: vi.fn(async () => ({ name: "projects/123/secrets/SECRET/versions/1", state: "ENABLED" })),
    invokerPolicy: vi.fn(async () => ({ version: 1, bindings: [{ role: "roles/run.invoker",
      members: [publicInvoker ? "allUsers" : "serviceAccount:123-compute@developer.gserviceaccount.com"] }] })) };
  const cli = { identity: { version: "fake" }, env: { hasUserEnvs: vi.fn((options) => !options.configDir), loadUserEnvs: vi.fn((options) => options.configDir ? {} : ({ ...values })) },
    discovery: { buildFromV1Alpha1: vi.fn((manifest) => manifest) },
    build: { toBackend: vi.fn(() => ({ endpoints: [{ id: "example", callableTrigger: {}, environmentVariables: {}, secretEnvironmentVariables: [{ key: "SECRET", secret: "SECRET", projectId }] }] })) },
    backend: { allEndpoints: (backend) => backend.endpoints, of: (...endpoints) => ({ endpoints }) },
    prepare: { inferDetailsFromExisting: (want, have, usedDotenv) => { if (!usedDotenv) want.endpoints[0].environmentVariables = { ...have.endpoints[0].environmentVariables, ...want.endpoints[0].environmentVariables }; },
      resolveCpuAndConcurrency: () => {}, resolveDefaultTimeout: () => {} },
    functions: { endpointFromFunction: (fn) => ({ ...fn.serviceConfig, environmentVariables: fn.serviceConfig.environmentVariables, secretEnvironmentVariables: fn.serviceConfig.secretEnvironmentVariables }),
      functionFromEndpoint: (endpoint) => ({ buildConfig: { entryPoint: "example" }, serviceConfig: {
        availableCpu: "1", availableMemory: "256Mi", ingressSettings: "ALLOW_ALL", timeoutSeconds: 60,
        maxInstanceRequestConcurrency: 80, serviceAccountEmail: "123-compute@developer.gserviceaccount.com",
        environmentVariables: endpoint.environmentVariables, secretEnvironmentVariables: endpoint.secretEnvironmentVariables } }) } };
  return { root, policy, values, files, projectFile, provider, cli, manifestResult, functions,
    assess: (options = {}) => collectAssessment({ root, environment: "dev", cli, provider, manifestResult, ...options }) };
}


async function creationFixture(mode = "preserve-existing") {
  const f = await fixture();
  const name = "deleteMyAccount";
  const serviceConfiguration = { availableCpu: "1", availableMemory: "256Mi", ingressSettings: "ALLOW_ALL", minInstanceCount: 0,
    maxInstanceCount: 20, maxInstanceRequestConcurrency: 80, timeoutSeconds: 540 };
  const creationPolicy = { runtime: "nodejs24", serviceConfiguration, identity: "default-compute", invokers: ["allUsers"], secretBindings: [] };
  f.policy.reviewableCallableCreations = { [name]: creationPolicy };
  await writeFile(path.join(f.root, "config/functions-config-guard.json"), JSON.stringify(f.policy));
  await writeFile(path.join(f.root, "config/deployment-check.json"), JSON.stringify({ region, expectedPublicInvokerFunctions: ["example", name], govNotifyDeliveryModeFunctions: [] }));
  execFileSync("git", ["add", "."], {cwd: f.root});
  execFileSync("git", ["-c", "user.name=Guard Test", "-c", "user.email=guard@synthetic.invalid", "commit", "-qm", "reviewable creation policy"], {cwd: f.root});
  f.manifestResult.manifest.endpoints[name] = {region: [region], platform: "gcfv2", callableTrigger: {}, entryPoint: name};
  const convertBackend = f.cli.build.toBackend.getMockImplementation();
  f.cli.build.toBackend.mockImplementation(() => ({endpoints: [...convertBackend().endpoints,
    {...f.manifestResult.manifest.endpoints[name], id: name, region, project: projectId, runtime: "nodejs24", entryPoint: name, environmentVariables: {}, secretEnvironmentVariables: []}]}));
  const convertFunction = f.cli.functions.functionFromEndpoint;
  f.cli.functions.functionFromEndpoint = (endpoint) => endpoint.id !== name ? convertFunction(endpoint) : {
    name: `projects/${projectId}/locations/${region}/functions/${name}`, buildConfig: {runtime: "nodejs24", entryPoint: name},
    serviceConfig: {...serviceConfiguration, serviceAccountEmail: null, environmentVariables: endpoint.environmentVariables, secretEnvironmentVariables: endpoint.secretEnvironmentVariables},
    labels: {"deployment-callable": "true"},
  };
  const options = {cli: f.cli, provider: f.provider, manifestResult: f.manifestResult, mode};
  async function review() {
    const proposal = await runFunctionsConfigGuard(f.root, "dev", {...options, propose: true});
    const reviewPath = path.join(f.root, ".firebase/creation-review.json"); await mkdir(path.dirname(reviewPath), {recursive: true});
    await writeFile(reviewPath, JSON.stringify({...proposal, reviewedBy: "operator", reason: "Create only the reviewed own-account callable"}));
    return {proposal, reviewPath};
  }
  return {...f, name, options, serviceConfiguration, review};
}

function materializeCreation(f) {
  f.functions.push({name: `projects/${projectId}/locations/${region}/functions/${f.name}`, state: "ACTIVE", buildConfig: {runtime: "nodejs24", entryPoint: f.name},
    labels: {"deployment-callable": "true"}, serviceConfig: {...f.serviceConfiguration, serviceAccountEmail: "123-compute@developer.gserviceaccount.com",
      environmentVariables: {}, secretEnvironmentVariables: [], allTrafficOnLatestRevision: true,
      service: `projects/${projectId}/locations/${region}/services/deletemyaccount`, uri: "https://deletemyaccount.run.app", revision: "created"}});
}

async function requireDeliveryModeFor(f, names = ["example"]) {
  const file = path.join(f.root, "config/deployment-check.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.govNotifyDeliveryModeFunctions = names;
  await writeFile(file, JSON.stringify(config));
  execFileSync("git", ["add", "."], { cwd: f.root });
  execFileSync("git", ["-c", "user.name=Guard Test", "-c", "user.email=guard@synthetic.invalid", "commit", "-qm", "delivery ceiling contract"], { cwd: f.root });
}

describe("mandatory delivery ceilings for configured consumers", () => {
  it.each(["dotenv", "preserve-existing"])("blocks missing, empty and invalid ceilings in %s even with a review", async (mode) => {
    const f = await fixture();
    await requireDeliveryModeFor(f);
    const reviewPath = path.join(f.root, ".firebase/missing-ceiling-review.json");
    await mkdir(path.dirname(reviewPath), { recursive: true });
    await writeFile(reviewPath, JSON.stringify({ mode: "preserve-existing", reviewedBy: "operator",
      reason: "Preserve the old missing ceiling; must not authorize a broken consumer" }));
    for (const value of [undefined, "", " \t ", "DISABLED"]) {
      for (const values of [f.values, f.functions[0].serviceConfig.environmentVariables]) {
        if (value === undefined) delete values.GOV_NOTIFY_DELIVERY_MODE;
        else values.GOV_NOTIFY_DELIVERY_MODE = value;
      }
      await expect(runFunctionsConfigGuard(f.root, "dev", { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult,
        mode, propose: true })).rejects.toThrow("missing-invalid-or-inconsistent-gov-notify-delivery-mode");
      await expect(runFunctionsConfigGuard(f.root, "dev", { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult,
        mode, reviewPath })).rejects.toThrow("missing-invalid-or-inconsistent-gov-notify-delivery-mode");
    }
  });

  it.each(["SIMULATION", "TEAM_TEST", "LIVE"])("allows a reviewed valid %s ceiling without inventing a default", async (mode) => {
    const f = await fixture();
    f.values.GOV_NOTIFY_DELIVERY_MODE = mode;
    await requireDeliveryModeFor(f);
    const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult };
    const proposal = await runFunctionsConfigGuard(f.root, "dev", { ...options, propose: true });
    expect(proposal.environmentChanges).toEqual([{ endpoint: "example", key: "GOV_NOTIFY_DELIVERY_MODE",
      before: { state: "absent" }, after: environmentProjection({ GOV_NOTIFY_DELIVERY_MODE: mode }).GOV_NOTIFY_DELIVERY_MODE }]);
    await expect(runFunctionsConfigGuard(f.root, "dev", options)).rejects.toThrow("unreviewed-application-environment-change");
    const reviewPath = path.join(f.root, ".firebase/ceiling-repair-review.json");
    await mkdir(path.dirname(reviewPath), { recursive: true });
    await writeFile(reviewPath, JSON.stringify({ ...proposal, mode: "change-environment", reviewedBy: "operator",
      reason: "Repair only the exact missing non-secret deployment ceiling" }));
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, reviewPath })).resolves.toHaveProperty("status", "PASS");
  });

  it("retains the reviewed empty environment of an unrelated callable creation", async () => {
    const f = await creationFixture();
    f.functions[0].serviceConfig.environmentVariables.GOV_NOTIFY_DELIVERY_MODE = "SIMULATION";
    await requireDeliveryModeFor(f);
    const { proposal, reviewPath } = await f.review();
    expect(proposal.endpointCreations[0].environment).toEqual({});
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...f.options, reviewPath })).resolves.toHaveProperty("status", "PASS");
  });
});

describe("reviewed callable endpoint creation", () => {
  it("proposes exact empty-env creation without fabricating live state and requires explicit review", async () => {
    const f = await creationFixture();
    const {proposal, reviewPath} = await f.review();
    expect(proposal.endpointCreations).toEqual([{name: f.name, projectId, region, platform: "gcfv2", runtime: "nodejs24", entryPoint: f.name,
      trigger: "callable", serviceConfiguration: {...f.serviceConfiguration, serviceAccountEmail: "123-compute@developer.gserviceaccount.com"},
      environment: {}, invokers: ["allUsers"], secretBindings: []}]);
    expect(proposal.environmentChanges).toEqual([]);
    expect(proposal.policyDeviations).toEqual([
      {endpoint: f.name, key: "APP_BASE_URL", reason: "required-nonempty"},
      {endpoint: f.name, key: "SECTION_FILES_BUCKET", reason: "required-nonempty"},
    ]);
    expect(f.provider.invokerPolicy).toHaveBeenCalledTimes(1); // No IAM read for a nonexistent service.
    await expect(runFunctionsConfigGuard(f.root, "dev", f.options)).rejects.toThrow("endpoint-creations-require-explicit-review");
    const receipt = await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    expect(receipt.baseline.functions.map(value => value.name)).toEqual(["example"]);
    expect(receipt.outcome.endpointCreations).toEqual(proposal.endpointCreations);
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath, verify: true})).resolves.toHaveProperty("status", "PASS");
  });
  it("binds canonical dotenv creation values without weakening existing preservation", async () => {
    const f = await creationFixture("dotenv");
    const {proposal, reviewPath} = await f.review();
    expect(proposal.endpointCreations[0].environment).toEqual(environmentProjection(f.values));
    expect(proposal.environmentChanges.every(value => value.endpoint === f.name)).toBe(true);
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath})).resolves.toHaveProperty("status", "PASS");
  });
  it("rejects a review omitting or altering the creation contract", async () => {
    const f = await creationFixture();
    const {proposal, reviewPath} = await f.review();
    for (const endpointCreations of [undefined, [], [{...proposal.endpointCreations[0], invokers: ["allAuthenticatedUsers"]}]]) {
      await writeFile(reviewPath, JSON.stringify({...proposal, endpointCreations, reviewedBy: "operator", reason: "Invalid creation scope"}));
      await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath})).rejects.toThrow("unreviewed-endpoint-creations");
    }
  });
  it.each(["maxInstanceCount", "serviceAccountEmail", "timeoutSeconds", "unexpectedOption"])("blocks an unreviewed creation %s", async key => {
    const f = await creationFixture(); const convert = f.cli.functions.functionFromEndpoint;
    f.cli.functions.functionFromEndpoint = endpoint => {
      const value = convert(endpoint);
      if (endpoint.id === f.name) value.serviceConfig[key] = key === "maxInstanceCount" ? null : key === "serviceAccountEmail" ? "custom@example.iam.gserviceaccount.com" : 999;
      return value;
    };
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, propose: true})).rejects.toThrow("new-endpoint-runtime-or-identity-not-reviewed");
  });
  it.each(["https", "task", "schedule", "private-invoker", "mixed-trigger", "secret"])("blocks unsupported %s creation", async kind => {
    const f = await creationFixture();
    const endpoint = f.manifestResult.manifest.endpoints[f.name];
    if (kind === "private-invoker") endpoint.callableTrigger = {invoker: ["private"]};
    else if (kind === "mixed-trigger") endpoint.httpsTrigger = {};
    else if (kind === "secret") {
      const convert = f.cli.functions.functionFromEndpoint;
      f.cli.functions.functionFromEndpoint = value => {
        const result = convert(value); if (value.id === f.name) result.serviceConfig.secretEnvironmentVariables = [{key: "SECRET", secret: "SECRET", projectId}];
        return result;
      };
    } else { delete endpoint.callableTrigger; endpoint[kind === "https" ? "httpsTrigger" : kind === "task" ? "taskQueueTrigger" : "scheduleTrigger"] = kind === "schedule" ? {schedule: "every 5 minutes"} : {}; }
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, propose: true})).rejects.toThrow();
  });
  it("rejects an unrelated missing endpoint and a removed deployed endpoint despite creation allowance", async () => {
    const f = await creationFixture();
    f.manifestResult.manifest.endpoints.unreviewed = {region: [region], platform: "gcfv2", callableTrigger: {}};
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, propose: true})).rejects.toThrow("endpoint-inventory-or-scope-change");
    delete f.manifestResult.manifest.endpoints.unreviewed;
    delete f.manifestResult.manifest.endpoints.example;
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, propose: true})).rejects.toThrow("endpoint-inventory-or-scope-change");
  });
  it("rejects the creation review and receipt if the endpoint appears before deployment verification", async () => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    materializeCreation(f);
    await expect(runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath, verify: true})).rejects.toThrow("review-does-not-match-exact-proposal");
    const fresh = await runFunctionsConfigGuard(f.root, "dev", {...f.options, propose: true});
    expect(fresh.endpointCreations).toEqual([]);
  });
  it("read-only verifies actual creation without accepting the stale pre-creation receipt as a new baseline", async () => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    const receipt = await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    await expect(verifyCreatedEndpointContracts(f.root, "dev", receipt, f.options)).rejects.toThrow("reviewed-endpoint-creation-not-complete");
    materializeCreation(f);
    f.functions[0].serviceConfig.revision = "expected-new-source-revision";
    const proof = await verifyCreatedEndpointContracts(f.root, "dev", receipt, f.options);
    expect(proof).toMatchObject({status: "PASS", providerWrites: false, createdEndpoints: [f.name]});
    const saved = JSON.parse(await readFile(guardPath(f.root, "dev"), "utf8"));
    expect(saved.baseline.functions).toHaveLength(1);
  });
  it("sanitizes unexpected metadata failures during read-only creation verification", async () => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    const receipt = await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    f.provider.functions.mockRejectedValueOnce(new Error("Bearer PRIVATE_PROVIDER_TOKEN"));
    await expect(verifyCreatedEndpointContracts(f.root, "dev", receipt, f.options)).rejects.toThrow(/^Functions configuration guard blocked: unsupported-creation-verification-input\.$/);
  });
  it.each(["created-env", "created-invoker", "prior-env", "source"])("rejects post-creation %s drift", async kind => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    const receipt = await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    materializeCreation(f);
    if (kind === "created-env") f.functions[1].serviceConfig.environmentVariables.OPTIONAL = "unexpected";
    else if (kind === "created-invoker") {
      const current = f.provider.invokerPolicy.getMockImplementation();
      f.provider.invokerPolicy.mockImplementation(async service => service.endsWith("/deletemyaccount") ? {bindings: [{role: "roles/run.invoker", members: ["allUsers", "serviceAccount:extra@example.invalid"]}]} : current(service));
    } else if (kind === "prior-env") f.functions[0].serviceConfig.environmentVariables.OPTIONAL = "changed";
    else {
      execFileSync("git", ["-c", "user.name=Guard Test", "-c", "user.email=guard@synthetic.invalid", "commit", "--allow-empty", "-qm", "different source revision"], {cwd: f.root});
    }
    await expect(verifyCreatedEndpointContracts(f.root, "dev", receipt, f.options)).rejects.toThrow();
  });
  it("hands the reviewed creation to the actual empty-config deployment path without template injection", async () => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    const beforeReceipt = await readFile(guardPath(f.root, "dev"), "utf8");
    const execute = vi.fn(async (_binary, args, {context}) => {
      const config = JSON.parse(await readFile(args[args.indexOf("--config") + 1], "utf8"));
      const {readdir} = await import("node:fs/promises");
      expect(await readdir(config.functions[0].configDir)).toEqual([]);
      expect(args.slice(0, 5)).toEqual(["deploy", "--only", "functions", "--project", "dev"]);
      materializeCreation(f);
      return completedExecution(context);
    });
    const verifyCreations = vi.fn((root, environment, receipt) => verifyCreatedEndpointContracts(root, environment, receipt, f.options));
    await deployGuardedFunctions(f.root, "dev", {
      guard: (root, environment, options) => runFunctionsConfigGuard(root, environment, {...f.options, reviewPath, ...options}),
      cliLoader: () => ({identity: f.cli.identity, executable: "/fake/firebase.js"}),
      verifyPreflight: vi.fn(async () => {}), verifyMigration: vi.fn(async () => {}), verifyCreations, execute,
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(verifyCreations).toHaveBeenCalledOnce();
    expect(verifyCreations.mock.invocationCallOrder[0]).toBeGreaterThan(execute.mock.invocationCallOrder[0]);
    const proof = JSON.parse(await readFile(path.join(f.root, ".firebase/functions-config-guard/dev-creation-verification.json"), "utf8"));
    expect(proof).toMatchObject({status: "PASS", providerWrites: false, createdEndpoints: [f.name]});
    expect(JSON.stringify(proof)).not.toContain(f.values.APP_BASE_URL);
    expect(await readFile(guardPath(f.root, "dev"), "utf8")).toBe(beforeReceipt);
  });
  it.each(["refusal", "exception"])("does not report Functions deployment success after post-creation verification %s", async failure => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    const proofPath = path.join(f.root, ".firebase/functions-config-guard/dev-creation-verification.json");
    await writeFile(proofPath, JSON.stringify({status: "PASS", stale: true}));
    let configPath;
    const execute = vi.fn(async (_binary, args, {context}) => {
      configPath = args[args.indexOf("--config") + 1];
      await expect(readFile(proofPath)).rejects.toThrow();
      return completedExecution(context);
    });
    const verifyCreations = vi.fn(async () => {
      if (failure === "exception") throw new Error("Creation did not match the reviewed provider contract");
      return {status: "FAIL"};
    });
    await expect(deployGuardedFunctions(f.root, "dev", {
      guard: (root, environment, options) => runFunctionsConfigGuard(root, environment, {...f.options, reviewPath, ...options}),
      cliLoader: () => ({identity: f.cli.identity, executable: "/fake/firebase.js"}),
      verifyPreflight: vi.fn(async () => {}), verifyMigration: vi.fn(async () => {}), verifyCreations, execute,
    })).rejects.toThrow(failure === "refusal" ? "created-endpoint-verification-failed" : "guarded-functions-command-failed");
    expect(execute).toHaveBeenCalledOnce();
    expect(verifyCreations).toHaveBeenCalledOnce();
    await expect(readFile(path.join(f.root, ".firebase/functions-config-guard/dev-creation-verification.json"))).rejects.toThrow();
    await expect(readFile(configPath)).rejects.toThrow();
  });
  it("keeps completion IN_PROGRESS until creation verification and the final local fence finish", async () => {
    const f = await creationFixture(); const {reviewPath} = await f.review();
    await runFunctionsConfigGuard(f.root, "dev", {...f.options, reviewPath});
    const file = path.join(f.root, ".firebase/functions-deployment-completion/dev.json");
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const states = [], readStatus = async () => JSON.parse(await readFile(file, "utf8")).status;
    let fences = 0;
    const guard = async (root, environment, options) => {
      const receipt = await runFunctionsConfigGuard(root, environment, {...f.options, reviewPath, ...options});
      return {...receipt, assertUnchanged: async () => {
        fences++;
        if (fences === 2) {
          const status = await readStatus(); states.push({point: "final-fence", status});
          expect(status).toBe("IN_PROGRESS");
        }
        await receipt.assertUnchanged();
      }};
    };
    const verifyCreations = vi.fn(async (root, environment, receipt) => {
      entered.resolve();
      await release.promise;
      const status = await readStatus(); states.push({point: "creation-verification", status});
      expect(status).toBe("IN_PROGRESS");
      return verifyCreatedEndpointContracts(root, environment, receipt, f.options);
    });
    const execute = vi.fn(async (_binary, _args, {context}) => {materializeCreation(f); return completedExecution(context);});
    const pending = deployGuardedFunctions(f.root, "dev", {guard, cliLoader: () => ({identity: f.cli.identity, executable: "/fake/firebase.js"}),
      verifyPreflight: vi.fn(async () => {}), verifyMigration: vi.fn(async () => {}), verifyCreations, execute});
    const settled = pending.then(value => ({value}), error => ({error}));
    try {
      await Promise.race([entered.promise, pending.then(() => {throw new Error("Deployment finished before creation verification");})]);
      expect(await readStatus()).toBe("IN_PROGRESS");
      expect(fences).toBe(1);
      release.resolve();
      await pending;
      expect(states).toEqual([{point: "creation-verification", status: "IN_PROGRESS"}, {point: "final-fence", status: "IN_PROGRESS"}]);
      expect(fences).toBe(2); expect(await readStatus()).toBe("PASS");
      expect(execute).toHaveBeenCalledOnce(); expect(verifyCreations).toHaveBeenCalledOnce();
    } finally {release.resolve(); await settled;}
  });
});

describe("offline actual guard orchestration with injected CLI/provider", () => {
  it("records and freshly verifies sanitized input-bound receipt using numeric same-project secrets", async () => {
    const f = await fixture();
    const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult };
    const first = await runFunctionsConfigGuard(f.root, "dev", options);
    expect(first.status).toBe("PASS");
    expect(first.baseline.secrets[0].resource).toContain(`projects/${projectId}/`);
    expect(JSON.stringify(first)).not.toContain(f.values.APP_BASE_URL);
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, verify: true })).resolves.toHaveProperty("status", "PASS");
    expect(f.provider.functions).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await readFile(guardPath(f.root, "dev"), "utf8")).binding.inputs[`functions/.env.${projectId}`]).toBe(bytesDigest(await readFile(f.projectFile)));
  });
  it("rejects foreign numeric secret project and disabled latest metadata", async () => {
    const f = await fixture(); f.provider.latestSecret.mockResolvedValue({ name: "projects/999/secrets/SECRET/versions/1", state: "ENABLED" });
    await expect(f.assess()).rejects.toThrow("secret-resource-project-mismatch");
    f.provider.latestSecret.mockResolvedValue({ name: "projects/123/secrets/SECRET/versions/2", state: "DISABLED" });
    await expect(f.assess()).rejects.toThrow("secret-latest-version-or-state-drift");
  });
  it("rejects missing project file even if an empty/common placeholder file exists", async () => {
    const f = await fixture(); await rm(f.projectFile); await writeFile(path.join(f.root, "functions/.env"), "");
    await expect(f.assess()).rejects.toThrow("missing-target-project-dotenv");
    expect(f.provider.functions).not.toHaveBeenCalled();
  });
  it("rejects simultaneous alias/project files before reading provider inventory", async () => {
    const f = await fixture(); await writeFile(path.join(f.root, "functions/.env.dev"), "APP_BASE_URL=PRIVATE");
    await expect(f.assess()).rejects.toThrow("conflicting-project-alias-dotenv");
    expect(f.provider.functions).not.toHaveBeenCalled();
  });
  it("uses the CLI file-existence result, including empty files, instead of counting parsed keys", async () => {
    const f = await fixture(); f.cli.env.loadUserEnvs.mockReturnValue({});
    const result = await f.assess({ mode: "preserve-existing" });
    expect(result.rows[0].after).toEqual(result.rows[0].before);
    expect(f.cli.env.hasUserEnvs).toHaveBeenCalledWith(expect.objectContaining({ configDir: expect.any(String) }));
    await expect(f.assess()).rejects.toThrow("wrong-project-bucket");
  });
  it("rejects a wrong environment origin with otherwise matching bucket", async () => {
    const f = await fixture(); f.cli.env.loadUserEnvs.mockReturnValue({ ...f.values, APP_BASE_URL: "https://www.sodc.net" });
    await expect(f.assess()).rejects.toThrow("wrong-environment-app-base-url");
  });
  it.each([
    ["SECTION_FILES_BUCKET", "sodc-web-production.firebasestorage.app", "wrong-project-bucket"],
    ["APP_BASE_URL", "https://www.sodc.net", "wrong-environment-app-base-url"],
    ["SECTION_FILES_BUCKET", " ", "wrong-project-bucket"],
    ["APP_BASE_URL", " ", "wrong-environment-app-base-url"],
  ])("blocks preservation proposals for a wrong inherited %s value %j", async (key, value, reason) => {
    const f = await fixture();
    const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult, mode: "preserve-existing" };
    const proposal = await runFunctionsConfigGuard(f.root, "dev", { ...options, propose: true });
    const reviewPath = path.join(f.root, ".firebase/review.json"); await mkdir(path.dirname(reviewPath), { recursive: true });
    await writeFile(reviewPath, JSON.stringify({ ...proposal, reviewedBy: "operator", reason: "Preserve the reviewed environment" }));
    f.functions[0].serviceConfig.environmentVariables[key] = value;
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, propose: true })).rejects.toThrow(reason);
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, reviewPath })).rejects.toThrow(reason);
  });
  it.each(["APP_BASE_URL", "SECTION_FILES_BUCKET"])("keeps absent/empty inherited %s visible and reviewable", async (key) => {
    const f = await fixture();
    const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult, mode: "preserve-existing" };
    for (const value of [undefined, ""]) {
      if (value === undefined) delete f.functions[0].serviceConfig.environmentVariables[key];
      else f.functions[0].serviceConfig.environmentVariables[key] = value;
      const proposal = await runFunctionsConfigGuard(f.root, "dev", { ...options, propose: true });
      expect(proposal.environmentChanges).toEqual([]);
      expect(proposal.policyDeviations).toEqual([{ endpoint: "example", key, reason: "required-nonempty" }]);
      await expect(runFunctionsConfigGuard(f.root, "dev", options)).rejects.toThrow("preservation-requires-explicit-review");
      const reviewPath = path.join(f.root, ".firebase/review.json"); await mkdir(path.dirname(reviewPath), { recursive: true });
      await writeFile(reviewPath, JSON.stringify({ ...proposal, reviewedBy: "operator", reason: "Keep this existing missing value" }));
      await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, reviewPath })).resolves.toHaveProperty("status", "PASS");
    }
  });
  it("checks the inherited environment rather than unused local dotenv values in preservation mode", async () => {
    const f = await fixture();
    f.cli.env.loadUserEnvs.mockImplementation((options) => options.configDir ? {} : ({
      ...f.values, APP_BASE_URL: "https://www.sodc.net", SECTION_FILES_BUCKET: "sodc-web-production.firebasestorage.app" }));
    await expect(f.assess({ mode: "preserve-existing" })).resolves.toHaveProperty("rows.0.after", environmentProjection(f.values));
  });
  it("does not leak parser values or raw provider errors", async () => {
    const f = await fixture(); f.cli.env.loadUserEnvs.mockImplementation(() => { throw new Error("PRIVATE_VALUE=should-not-print"); });
    await expect(f.assess()).rejects.toThrow(/^Functions configuration guard blocked: dotenv-resolution-failed\.$/);
    f.cli.env.loadUserEnvs.mockReturnValue(f.values); f.provider.functions.mockRejectedValue(new Error("Bearer PRIVATE_TOKEN"));
    await expect(runFunctionsConfigGuard(f.root, "dev", { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult })).rejects.toThrow(/^Functions configuration guard blocked: unsupported-or-invalid-input\.$/);
  });
  it("rejects empty or changed per-endpoint inventories", async () => {
    const f = await fixture(); f.provider.functions.mockResolvedValue([]);
    await expect(f.assess()).rejects.toThrow("empty-provider-inventory");
    f.provider.functions.mockResolvedValue([...f.functions, { ...f.functions[0], name: f.functions[0].name + "extra" }]);
    await expect(f.assess()).rejects.toThrow("endpoint-inventory-or-scope-change");
  });
  it("rejects runtime identity and invoker drift", async () => {
    const f = await fixture(); f.functions[0].serviceConfig.serviceAccountEmail = "custom@example.iam.gserviceaccount.com";
    await expect(f.assess()).rejects.toThrow("runtime-or-identity-contract-change");
    f.functions[0].serviceConfig.serviceAccountEmail = "123-compute@developer.gserviceaccount.com";
    f.provider.invokerPolicy.mockResolvedValue({ bindings: [] });
    await expect(f.assess()).rejects.toThrow("invoker-contract-mismatch");
  });
  it("normalizes only known reset defaults and requires exact review for provider-dependent maxima", async () => {
    const f = await fixture(); const convert = f.cli.functions.functionFromEndpoint;
    f.functions[0].serviceConfig.maxInstanceCount = 20;
    f.cli.functions.functionFromEndpoint = (endpoint) => {
      const value = convert(endpoint);
      Object.assign(value.serviceConfig, { ingressSettings: null, serviceAccountEmail: null, timeoutSeconds: null,
        minInstanceCount: null, maxInstanceCount: null, vpcConnector: null, vpcConnectorEgressSettings: null,
        directVpcNetworkInterface: null, directVpcEgress: null });
      return value;
    };
    const assessment = await f.assess();
    expect(assessment.providerDefaultResets).toEqual([{ endpoint: "example", field: "maxInstanceCount", currentSha256: digest(20), reason: "provider-dependent-reset" }]);
    expect(() => evaluateConfiguration({ binding: assessment.binding, endpoints: assessment.rows, policy: assessment.policy,
      baseline: assessment.baseline, providerDefaultResets: assessment.providerDefaultResets })).toThrow("provider-default-resets-require-review");
    f.functions[0].serviceConfig.timeoutSeconds = 120;
    await expect(f.assess()).rejects.toThrow("runtime-or-identity-contract-change");
  });
  it("rejects conditional public invoker bindings instead of treating them as unconditional", async () => {
    const f = await fixture(); f.provider.invokerPolicy.mockResolvedValue({ bindings: [{ role: "roles/run.invoker", members: ["allUsers"], condition: { expression: "false" } }] });
    await expect(f.assess()).rejects.toThrow("conditional-invoker-policy-not-supported");
  });
  it.each(["allUsers", "allAuthenticatedUsers"])("rejects downgraded conditional invoker aliases containing %s on a private Function", async (member) => {
    const f = await fixture({ publicInvoker: false });
    f.provider.invokerPolicy.mockResolvedValue({ version: 1, bindings: [
      { role: "roles/run.invoker", members: ["serviceAccount:123-compute@developer.gserviceaccount.com"] },
      { role: "roles/run.invoker_withcond_0123456789abcdef", members: [member] },
    ] });
    await expect(f.assess()).rejects.toThrow("conditional-invoker-policy-not-supported");
  });
  it.each([true, false])("accepts an unconditional version-1 invoker policy (public=%s)", async (publicInvoker) => {
    const f = await fixture({ publicInvoker });
    await expect(f.assess()).resolves.toHaveProperty("rows.0.name", "example");
  });
  it("blocks custom build/postdeploy hooks and unknown config fields before any provider inventory read", async () => {
    const f = await fixture();
    const file = path.join(f.root, "firebase.json");
    const config = JSON.parse(await readFile(file, "utf8"));
    config.functions[0].predeploy.push("node mutate-built-artifact.js");
    await writeFile(file, JSON.stringify(config));
    await expect(f.assess()).rejects.toThrow("unsupported-functions-config");
    expect(f.provider.functions).not.toHaveBeenCalled();
  });
  it("does not hide changed tracked source behind git assume-unchanged", async () => {
    const f = await fixture();
    execFileSync("git", ["update-index", "--assume-unchanged", "firebase.json"], { cwd: f.root });
    const configuration = JSON.parse(await readFile(path.join(f.root, "firebase.json"), "utf8"));
    configuration.ignoredByGit = true;
    await writeFile(path.join(f.root, "firebase.json"), JSON.stringify(configuration));
    await expect(f.assess()).rejects.toThrow("tracked-source-does-not-match-reviewed-commit");
  });
  it.each(["dotenv", "compiled", "source"])("rejects %s TOCTOU changes during read-only metadata collection", async (kind) => {
    const f = await fixture();
    f.provider.invokerPolicy.mockImplementation(async () => {
      const file = kind === "dotenv" ? f.projectFile : path.join(f.root, kind === "compiled" ? "functions/lib/index.js" : "firebase.json");
      await writeFile(file, "changed-after-initial-check");
      return { bindings: [{ role: "roles/run.invoker", members: ["allUsers"] }] };
    });
    await expect(f.assess()).rejects.toThrow(kind === "dotenv" ? "configuration-input-changed-during-guard" : kind === "compiled" ? "build-changed-during-guard" : "source-changed-during-guard");
  });
  it("rejects source and ignored dotenv changes between attestation and fresh resume", async () => {
    const f = await fixture(); const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult };
    await runFunctionsConfigGuard(f.root, "dev", options);
    await writeFile(f.projectFile, "ignored-changed-input");
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, verify: true })).rejects.toThrow("local-inputs-changed-since-preflight");
  });
  it("records REVIEW_REQUIRED without writing a passing receipt and rejects its placeholder review", async () => {
    const f = await fixture(); const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult, mode: "preserve-existing" };
    const proposal = await runFunctionsConfigGuard(f.root, "dev", { ...options, propose: true });
    expect(proposal.status).toBe("REVIEW_REQUIRED");
    await expect(readFile(guardPath(f.root, "dev"))).rejects.toThrow();
    const reviewPath = path.join(f.root, ".firebase/review.json"); await mkdir(path.dirname(reviewPath), { recursive: true }); await writeFile(reviewPath, JSON.stringify(proposal));
    await expect(runFunctionsConfigGuard(f.root, "dev", { ...options, reviewPath })).rejects.toThrow("invalid-review-record");
  });
});

describe("existing endpoint secret-binding contract changes", () => {
  async function secretFixture() {
    const f = await fixture();
    // Both secrets already exist and are bound somewhere in the deployed
    // project, matching the Notify repair's global secret inventory. This
    // reaches the per-endpoint equality check rather than failing earlier on
    // an entirely new/unbound parameter.
    const other = structuredClone(f.functions[0]);
    other.name = `projects/${projectId}/locations/${region}/functions/other`;
    other.buildConfig.entryPoint = "other";
    Object.assign(other.serviceConfig, {
      service: `projects/${projectId}/locations/${region}/services/other`,
      uri: "https://other.run.app",
      secretEnvironmentVariables: [{ key: "OTHER_SECRET", secret: "OTHER_SECRET", projectId, version: "1" }],
    });
    f.functions.push(other);
    f.manifestResult.manifest.params.push({ name: "OTHER_SECRET", type: "secret" });
    f.manifestResult.manifest.endpoints.example.secretEnvironmentVariables = [{ key: "SECRET" }];
    f.manifestResult.manifest.endpoints.other = {
      region: [region], platform: "gcfv2", callableTrigger: {}, secretEnvironmentVariables: [{ key: "OTHER_SECRET" }],
    };
    f.provider.latestSecret.mockImplementation(async (name) => ({ name: `projects/123/secrets/${name}/versions/1`, state: "ENABLED" }));
    f.cli.build.toBackend.mockImplementation((manifest) => ({ endpoints: Object.entries(manifest.endpoints).map(([id, endpoint]) => ({
      ...endpoint, id, environmentVariables: {},
      secretEnvironmentVariables: endpoint.secretEnvironmentVariables.map(({ key }) => ({ key, secret: key, projectId })),
    })) }));
    const convert = f.cli.functions.functionFromEndpoint;
    f.cli.functions.functionFromEndpoint = (endpoint) => ({ ...convert(endpoint), buildConfig: { entryPoint: endpoint.id } });
    await writeFile(path.join(f.root, "config/deployment-check.json"), JSON.stringify({
      ...f.files["config/deployment-check.json"], expectedPublicInvokerFunctions: ["example", "other"],
    }));
    execFileSync("git", ["add", "config/deployment-check.json"], { cwd: f.root });
    execFileSync("git", ["-c", "user.name=Guard Test", "-c", "user.email=guard@synthetic.invalid", "commit", "-qm", "existing secret bindings fixture"], { cwd: f.root });
    // Prove the rest of the fixture satisfies the actual collector before
    // changing only one endpoint's desired secret declarations.
    await expect(f.assess()).resolves.toHaveProperty("rows.length", 2);
    return f;
  }

  it.each([
    ["add", ["SECRET", "OTHER_SECRET"], false],
    ["remove", [], false],
    ["rename", ["OTHER_SECRET"], false],
    ["add", ["SECRET", "OTHER_SECRET"], true],
    ["remove", [], true],
    ["rename", ["OTHER_SECRET"], true],
  ])("blocks existing endpoint secret %s (%j; propose=%s) before returning a proposal or receipt", async (_change, keys, propose) => {
    const f = await secretFixture();
    f.manifestResult.manifest.endpoints.example.secretEnvironmentVariables = keys.map((key) => ({ key }));
    const returned = vi.fn();
    await expect(runFunctionsConfigGuard(f.root, "dev", {
      cli: f.cli, provider: f.provider, manifestResult: f.manifestResult, mode: "dotenv", propose,
    }).then(returned)).rejects.toThrow("secret-binding-contract-change");
    expect(returned).not.toHaveBeenCalled();
    await expect(readFile(guardPath(f.root, "dev"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

// These imports are intentionally exercised by fixture-only tests, never against PATH
// credentials. The production provider uses only explicit-project metadata GET resources.
describe("metadata and CLI boundary", () => {
  async function providerFixture() {
    const bin = await mkdtemp(path.join(tmpdir(), "functions-metadata-test-")); directories.push(bin);
    await writeFile(path.join(bin, "gcloud"), "#!/bin/sh\nprintf '%s' SYNTHETIC_TEST_TOKEN\n", { mode: 0o700 });
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
    const fetch = vi.fn(async () => Response.json({})); vi.stubGlobal("fetch", fetch);
    return { fetch, provider: metadataProvider(projectId, region) };
  }
  it("uses the selected project for metadata quota without changing the read-only boundary", async () => {
    const { fetch, provider } = await providerFixture();
    await provider.firebaseConfig();
    await provider.project();
    for (const [url, options] of fetch.mock.calls) {
      expect(url).toContain(`/projects/${projectId}`);
      expect(options).toMatchObject({method: "GET", redirect: "error", headers: {"x-goog-user-project": projectId}});
      expect(options).not.toHaveProperty("body");
    }
    fetch.mockResolvedValueOnce(Response.json({error: {message: "private provider detail"}}, {status: 403}));
    await expect(provider.firebaseConfig()).rejects.toThrow("provider-metadata-read-failed");
  });
  it("requests IAM policy version 3 so conditional invoker bindings retain their conditions", async () => {
    const { fetch, provider } = await providerFixture();
    await provider.invokerPolicy(`projects/${projectId}/locations/${region}/services/example`);
    expect(fetch).toHaveBeenCalledWith(
      `https://run.googleapis.com/v1/projects/${projectId}/locations/${region}/services/example:getIamPolicy?options.requestedPolicyVersion=3`,
      expect.objectContaining({ method: "GET", redirect: "error" }));
    expect(fetch.mock.calls[0][1]).not.toHaveProperty("body");
  });
  it("collects every Functions page and encodes provider page tokens", async () => {
    const { fetch, provider } = await providerFixture();
    fetch.mockResolvedValueOnce(Response.json({ functions: [{ name: "first" }], nextPageToken: "next/+=" }))
      .mockResolvedValueOnce(Response.json({ functions: [{ name: "second" }] }));
    await expect(provider.functions()).resolves.toEqual([{ name: "first" }, { name: "second" }]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `https://cloudfunctions.googleapis.com/v2/projects/${projectId}/locations/${region}/functions?pageSize=1000`,
      `https://cloudfunctions.googleapis.com/v2/projects/${projectId}/locations/${region}/functions?pageSize=1000&pageToken=next%2F%2B%3D`,
    ]);
  });
  it.each(["functions", "schedulers"])("blocks repeated %s page tokens without making a third request", async (inventory) => {
    const { fetch, provider } = await providerFixture();
    const key = inventory === "functions" ? "functions" : "jobs";
    fetch.mockImplementation(async () => {
      if (fetch.mock.calls.length > 2) throw new Error("bounded pagination fixture exhausted");
      return Response.json({ [key]: [], nextPageToken: "repeated" });
    });
    await expect(provider[inventory]()).rejects.toThrow("invalid-provider-pagination");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["functions", "schedulers"])("blocks an incomplete %s inventory even when the page contains results", async (inventory) => {
    const { fetch, provider } = await providerFixture();
    const key = inventory === "functions" ? "functions" : "jobs";
    fetch.mockResolvedValue(Response.json({ [key]: [{ name: "example" }], unreachable: [region] }));
    await expect(provider[inventory]()).rejects.toThrow("incomplete-provider-list");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("blocks a secret payload resource before fetch and permits only metadata", async () => {
    const { fetch, provider } = await providerFixture();
    await expect(provider.latestSecret("SECRET/versions/1:access")).rejects.toThrow("metadata-resource-not-allowed");
    expect(fetch).not.toHaveBeenCalled();
    await provider.latestSecret("SECRET");
    expect(fetch.mock.calls[0][0]).toBe(`https://secretmanager.googleapis.com/v1/projects/${projectId}/secrets/SECRET/versions/latest`);
  });
  it("requires a supported installed CLI before any provider operation", () => {
    expect(() => loadPinnedCli({ firebaseToolsVersion: "unsupported", firebaseToolsModules: {} }, "/does/not/exist/firebase")).toThrow("unsupported-firebase-cli-installation");
    expect(typeof metadataProvider).toBe("function");
    expect(REVIEW_SCHEMA).toBe("sodc-functions-config-review/v1");
    expect(environmentDelta({}, {})).toEqual([]);
  });
});

describe("guarded direct Functions mutation boundary", () => {
  async function readyRunner(mode = "dotenv") {
    const f = await fixture();
    const options = { cli: f.cli, provider: f.provider, manifestResult: f.manifestResult, mode };
    if (mode === "preserve-existing") {
      const proposal = await runFunctionsConfigGuard(f.root, "dev", { ...options, propose: true });
      const reviewPath = path.join(f.root, ".firebase/review.json"); await mkdir(path.dirname(reviewPath), { recursive: true });
      await writeFile(reviewPath, JSON.stringify({ ...proposal, reviewedBy: "operator", reason: "Preserve reviewed existing scope" }));
      options.reviewPath = reviewPath;
    }
    await runFunctionsConfigGuard(f.root, "dev", options);
    const dependencies = { guard: (root, environment, args) => runFunctionsConfigGuard(root, environment, { ...options, ...args }),
      cliLoader: () => ({ identity: f.cli.identity, executable: "/fake/firebase.js" }),
      verifyPreflight: vi.fn(async () => {}), verifyMigration: vi.fn(async () => {}),
      verifyCreations: vi.fn(async () => {throw new Error("Unexpected creation verification for an existing-only release");}), execute: vi.fn(async (_binary, _args, {context}) => completedExecution(context)) };
    return { ...f, dependencies };
  }
  it("uses the reviewed project alias, copies its RC, freezes exact dotenv inputs and awaits one Functions-only command", async () => {
    const f = await readyRunner(); let externalDirectory;
    const completionFile = path.join(f.root, ".firebase/functions-deployment-completion/dev.json");
    await mkdir(path.dirname(completionFile), {recursive: true});
    await writeFile(completionFile, JSON.stringify({status: "PASS", oldAttempt: true}));
    f.dependencies.execute.mockImplementation(async (binary, args, {context}) => {
      expect(binary).toBe("/fake/firebase.js");
      expect(args.slice(0, 5)).toEqual(["deploy", "--only", "functions", "--project", "dev"]);
      expect(args).toContain("--non-interactive"); expect(args).not.toContain("hosting");
      expect(args).toContain("--json");
      expect(JSON.parse(await readFile(completionFile, "utf8"))).toMatchObject({status: "IN_PROGRESS", context: {attemptId: context.attemptId}});
      const configPath = args[args.indexOf("--config") + 1]; externalDirectory = path.dirname(configPath);
      const rc = JSON.parse(await readFile(path.join(externalDirectory, ".firebaserc"), "utf8"));
      expect(rc.projects.dev).toBe(projectId);
      const config = JSON.parse(await readFile(configPath, "utf8"));
      expect(config.functions[0].source).toBe(path.join(f.root, "functions"));
      expect(config.functions[0]).not.toHaveProperty("predeploy");
      expect(await readFile(path.join(config.functions[0].configDir, `.env.${projectId}`), "utf8")).toBe(await readFile(f.projectFile, "utf8"));
      return completedExecution(context);
    });
    await deployGuardedFunctions(f.root, "dev", f.dependencies);
    expect(f.dependencies.execute).toHaveBeenCalledTimes(1); expect(f.dependencies.verifyPreflight).toHaveBeenCalledTimes(1);
    expect(f.dependencies.verifyCreations).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(completionFile, "utf8"))).toMatchObject({status: "PASS", diagnostics: {
      childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "COMPLETE", transportCode: null}});
    await expect(readFile(path.join(externalDirectory, "firebase.json"))).rejects.toThrow();
  });
  it("preserves via an actually empty configDir without deleting the tracked or ignored inputs", async () => {
    const f = await readyRunner("preserve-existing"); const before = await readFile(f.projectFile);
    f.dependencies.execute.mockImplementation(async (_binary, args, {context}) => {
      const config = JSON.parse(await readFile(args[args.indexOf("--config") + 1], "utf8"));
      const { readdir } = await import("node:fs/promises");
      expect(await readdir(config.functions[0].configDir)).toEqual([]);
      return completedExecution(context);
    });
    await deployGuardedFunctions(f.root, "dev", f.dependencies);
    expect(await readFile(f.projectFile)).toEqual(before);
  });
  it("never executes after a failed guard or failed preflight/migration receipt", async () => {
    const f = await readyRunner(); f.dependencies.verifyMigration.mockRejectedValue(new Error("migration missing"));
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("migration missing");
    expect(f.dependencies.execute).not.toHaveBeenCalled();
    f.dependencies.guard = vi.fn(async () => { throw new Error("guard block"); });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("guard block");
    expect(f.dependencies.execute).not.toHaveBeenCalled();
  });
  it("blocks ignored dotenv changes during the handoff after a successful fresh guard", async () => {
    const f = await readyRunner(); const guard = f.dependencies.guard;
    f.dependencies.guard = async (...args) => { const receipt = await guard(...args); await writeFile(f.projectFile, "PRIVATE_CHANGED"); return receipt; };
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("dotenv-changed-before-functions-command");
    expect(f.dependencies.execute).not.toHaveBeenCalled();
  });
  it("blocks source changes and a switched CLI immediately before the command", async () => {
    const f = await readyRunner();
    f.dependencies.cliLoader = () => ({ executable: "/fake/firebase.js", identity: { version: "changed" } });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("cli-changed-before-functions-command");
    expect(f.dependencies.execute).not.toHaveBeenCalled();
  });
  it("blocks an ignored build change after the fresh guard and before the final command", async () => {
    const f = await readyRunner();
    f.dependencies.verifyMigration.mockImplementation(async () => {
      await writeFile(path.join(f.root, "functions/lib/index.js"), "changed-after-guard");
    });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("build-changed-during-guard");
    expect(f.dependencies.execute).not.toHaveBeenCalled();
  });
  it("blocks alias changes before copying the private snapshot", async () => {
    const f = await readyRunner();
    f.dependencies.verifyMigration.mockImplementation(async () => {
      await writeFile(path.join(f.root, ".firebaserc"), JSON.stringify({ projects: { dev: "different-project" } }));
    });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("alias-changed-before-functions-command");
    expect(f.dependencies.execute).not.toHaveBeenCalled();
  });
  it("cleans private snapshots on command failure and performs no retry", async () => {
    const f = await readyRunner(); let configPath;
    f.dependencies.execute.mockImplementation(async (_binary, args) => { configPath = args[args.indexOf("--config") + 1]; return { status: 1 }; });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("functions-command-failed");
    expect(f.dependencies.execute).toHaveBeenCalledTimes(1);
    await expect(readFile(configPath)).rejects.toThrow();
  });
  it("rejects a premature zero exit, retains a non-PASS attempt and never retries", async () => {
    const f = await readyRunner(), file = path.join(f.root, ".firebase/functions-deployment-completion/dev.json");
    await mkdir(path.dirname(file), {recursive: true}); await writeFile(file, JSON.stringify({status: "PASS", oldAttempt: true}));
    f.dependencies.execute.mockResolvedValue({status: 0});
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("functions-completion-unconfirmed");
    expect(f.dependencies.execute).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(file, "utf8")).status).toBe("UNCONFIRMED");
  });
  it("records successful terminal JSON with a missing witness without accepting or retrying the deployment", async () => {
    const f = await readyRunner(), file = path.join(f.root, ".firebase/functions-deployment-completion/dev.json");
    f.dependencies.execute.mockImplementation(async (_binary, _args, {context}) => {
      const result = completedExecution(context); delete result.completion.witness;
      result.completion.code = "functions-witness-missing";
      Object.assign(result.completion.diagnostics, {witnessState: "MISSING", witnessBytesCapped: 0, transportCode: "functions-witness-missing"});
      return result;
    });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("functions-completion-unconfirmed");
    const proof = JSON.parse(await readFile(file, "utf8"));
    expect(proof).toMatchObject({status: "UNCONFIRMED", terminalSuccess: true, diagnostics: {
      childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "MISSING", transportCode: "functions-witness-missing"}});
    expect(proof).not.toHaveProperty("witness"); expect(f.dependencies.execute).toHaveBeenCalledOnce();
  });
  it("records unavailable diagnostics on an execute rejection without retaining its error or retrying", async () => {
    const f = await readyRunner(); f.dependencies.execute.mockRejectedValue(new Error("PRIVATE_EXECUTE_FAILURE"));
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("guarded-functions-command-failed");
    const bytes = await readFile(path.join(f.root, ".firebase/functions-deployment-completion/dev.json"), "utf8"), proof = JSON.parse(bytes);
    expect(proof).toMatchObject({status: "UNCONFIRMED", diagnostics: unavailableProcessDiagnostics()});
    expect(proof).not.toHaveProperty("terminalSuccess"); expect(bytes).not.toContain("PRIVATE_");
    expect(f.dependencies.execute).toHaveBeenCalledOnce();
  });
  it("preserves the original deployment error when recording the failure also fails", async () => {
    const f = await readyRunner(), directory = path.join(f.root, ".firebase/functions-deployment-completion"), retained = `${directory}-retained`;
    await mkdir(directory, {recursive: true});
    await writeFile(path.join(directory, "dev.json"), JSON.stringify({status: "PASS", oldAttempt: true}));
    const original = new GuardError("functions-command-failed"); let configPath;
    f.dependencies.execute.mockImplementation(async (_binary, args) => {
      configPath = args[args.indexOf("--config") + 1];
      // Keep the already-written IN_PROGRESS evidence, then make mkdir fail
      // deterministically; permissions alone are unreliable for privileged users.
      await rename(directory, retained);
      await writeFile(directory, "block synthetic failure-record directory");
      throw original;
    });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toBe(original);
    const proof = JSON.parse(await readFile(path.join(retained, "dev.json"), "utf8"));
    expect(proof.status).toBe("IN_PROGRESS"); expect(proof).not.toHaveProperty("oldAttempt");
    expect(f.dependencies.execute).toHaveBeenCalledOnce();
    await expect(readFile(configPath)).rejects.toThrow();
  });
  it("records that dispatch was not started when the last local fence blocks", async () => {
    const f = await readyRunner(), guard = f.dependencies.guard;
    f.dependencies.guard = async (...args) => {
      const receipt = await guard(...args);
      return {...receipt, assertUnchanged: async () => {throw new Error("PRIVATE_FINAL_FENCE_FAILURE");}};
    };
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("guarded-functions-command-failed");
    const bytes = await readFile(path.join(f.root, ".firebase/functions-deployment-completion/dev.json"), "utf8"), proof = JSON.parse(bytes);
    expect(proof).toMatchObject({status: "BLOCKED", diagnostics: unavailableProcessDiagnostics("NOT_STARTED")});
    expect(bytes).not.toContain("PRIVATE_"); expect(f.dependencies.execute).not.toHaveBeenCalled();
  });
  it("records partial endpoint outcomes without retaining the CLI error or manufacturing a PASS", async () => {
    const f = await readyRunner();
    f.dependencies.execute.mockImplementation(async (_binary, _args, {context}) => {
      const result = completedExecution(context); result.completion.witness.status = "PARTIAL";
      result.completion.witness.reason = "endpoint-errors"; result.completion.witness.endpoints[0].outcome = "failed";
      result.completion.diagnostics.witnessState = "PARTIAL";
      result.stderr = "PRIVATE_CLI_ERROR_DO_NOT_RETAIN"; return result;
    });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("functions-deployment-partial");
    const bytes = await readFile(path.join(f.root, ".firebase/functions-deployment-completion/dev.json"), "utf8"), proof = JSON.parse(bytes);
    expect(proof).toMatchObject({status: "PARTIAL", witness: {status: "PARTIAL", endpoints: [{id: "example", operation: "update", outcome: "failed"}]}});
    expect(bytes).not.toContain("PRIVATE_CLI_ERROR_DO_NOT_RETAIN"); expect(f.dependencies.execute).toHaveBeenCalledOnce();
  });
  it("rechecks the frozen build after CLI completion before recording PASS", async () => {
    const f = await readyRunner();
    f.dependencies.execute.mockImplementation(async (_binary, _args, {context}) => {
      await writeFile(path.join(f.root, "functions/lib/index.js"), "changed-after-dispatch"); return completedExecution(context);
    });
    await expect(deployGuardedFunctions(f.root, "dev", f.dependencies)).rejects.toThrow("build-changed-during-guard");
    expect(JSON.parse(await readFile(path.join(f.root, ".firebase/functions-deployment-completion/dev.json"), "utf8"))).toMatchObject({
      status: "UNCONFIRMED", terminalSuccess: true, witness: {status: "COMPLETE"}, diagnostics: {
        childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "COMPLETE"}});
    expect(f.dependencies.execute).toHaveBeenCalledOnce();
  });
});
