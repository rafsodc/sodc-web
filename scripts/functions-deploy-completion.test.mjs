import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { COMPLETION_SCHEMA, assertDeploymentCompleted, completionObservation, completionPath, verifyCompletionInputs, verifyFunctionsCompletionBeforeHosting, writeCompletion } from "./functions-deploy-completion.mjs";
import { unavailableProcessDiagnostics } from "./functions-deploy-diagnostics.mjs";
import { bytesDigest, digest } from "./functions-config-guard-lib.mjs";
import { hashDirectory, reviewedSourceFingerprint } from "./functions-config-guard.mjs";
import { applyFromStage, createDeploymentPlan, runDeploymentPlan } from "./deploy-environment-lib.mjs";

const roots = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true}))); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "completion-test-")); roots.push(root);
  const receipt = {schemaVersion: "sodc-functions-config-guard/v1", status: "PASS", binding: {
    environment: "dev", projectId: "sodc-web", gitSha: "a".repeat(40), cli: {executable: "/fake/firebase.js"}},
  baseline: {functions: [{name: "existing"}]}, outcome: {endpointCreations: []}};
  const context = {schemaVersion: "sodc-functions-deploy-context/v1", attemptId: "a".repeat(32),
    bindingSha256: digest(receipt.binding), guardSha256: digest(receipt), projectId: "sodc-web", region: "europe-west2",
    cliExecutable: "/fake/firebase.js", endpoints: [{id: "existing", kind: "existing"}]};
  const witness = {schemaVersion: "sodc-functions-deploy-witness/v1", attemptId: context.attemptId,
    bindingSha256: context.bindingSha256, guardSha256: context.guardSha256, projectId: context.projectId, region: context.region,
    status: "COMPLETE", reason: null, endpoints: [{id: "existing", operation: "update", outcome: "success"}]};
  const proof = {schemaVersion: COMPLETION_SCHEMA, status: "PASS", environment: "dev", context, witness, terminalSuccess: true,
    startedAt: "2026-12-20T00:00:00Z", completedAt: "2026-12-20T00:01:00Z"};
  const guard = path.join(root, ".firebase/functions-config-guard/dev.json");
  await mkdir(path.dirname(guard), {recursive: true}); await writeFile(guard, JSON.stringify(receipt));
  await mkdir(path.join(root, "config")); await writeFile(path.join(root, "config/deployment-check.json"), JSON.stringify({region: context.region}));
  const verifyInputs = vi.fn(async () => {});
  return {root, receipt, context, witness, proof, guard, verifyInputs};
}

describe("Functions CLI completion and full Hosting resume", () => {
  it.each(["apply-plan-not-started-at-exit", "apply-plan-pending-at-exit"])("keeps %s unconfirmed and blocks Hosting even with a forged PASS label", async reason => {
    const f = await fixture();
    const witness = {...f.witness, status: "INTERRUPTED", reason,
      endpoints: reason === "apply-plan-not-started-at-exit" ? [] : [{id: "existing", operation: "update", outcome: "missing"}]};
    const result = {status: 0, completion: {witness, terminalSuccess: true, code: null}};
    expect(completionObservation(result, f.context).witness).toEqual(witness);
    expect(() => assertDeploymentCompleted(result, f.context)).toThrow("functions-completion-unconfirmed");
    expect(() => assertDeploymentCompleted({...result, status: 1}, f.context)).toThrow("functions-command-failed");
    await writeCompletion(f.root, "dev", {...f.proof, witness});
    await expect(verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs})).rejects.toThrow("functions-completion-unconfirmed");
    expect(f.verifyInputs).not.toHaveBeenCalled();
  });
  it.each([undefined, {status: 0}, {completion: {terminalSuccess: "PRIVATE_NOT_A_BOOLEAN"}}])("does not invent a terminal result when an adapter supplies none", async result => {
    const f = await fixture(), observation = completionObservation(result, f.context);
    expect(observation).toEqual({diagnostics: unavailableProcessDiagnostics()});
    expect(observation).not.toHaveProperty("terminalSuccess");
  });
  it.each([undefined, {}, {status: "COMPLETE"}])("retains terminal success independently of invalid witness %j", async witness => {
    const f = await fixture(), result = {status: 0, completion: {terminalSuccess: true, code: "functions-witness-invalid", witness}};
    expect(completionObservation(result, f.context)).toEqual({terminalSuccess: true, diagnostics: unavailableProcessDiagnostics()});
    expect(() => assertDeploymentCompleted(result, f.context)).toThrow("functions-completion-unconfirmed");
  });
  it("retains validated witness evidence independently of a failed terminal result and nonzero exit", async () => {
    const f = await fixture(), result = {status: 7, completion: {terminalSuccess: false, witness: f.witness, code: "functions-process-exit-failed"}};
    expect(completionObservation(result, f.context)).toEqual({terminalSuccess: false, witness: f.witness, diagnostics: unavailableProcessDiagnostics()});
    expect(() => assertDeploymentCompleted(result, f.context)).toThrow("functions-command-failed");
  });
  it("retains only validated diagnostics, never arbitrary transport details", async () => {
    const f = await fixture(), diagnostics = {...unavailableProcessDiagnostics(), rawError: "PRIVATE_TRANSPORT_MARKER"};
    const observed = completionObservation({status: 0, completion: {terminalSuccess: true, diagnostics},
      error: "PRIVATE_ERROR_MARKER", signal: "PRIVATE_SIGNAL_MARKER", stdout: "PRIVATE_STDOUT_MARKER"}, f.context);
    expect(observed).toEqual({terminalSuccess: true, diagnostics: unavailableProcessDiagnostics()});
    expect(JSON.stringify(observed)).not.toContain("PRIVATE_");
  });
  it("requires process exit, complete witness and terminal success independently", async () => {
    const f = await fixture(), result = {status: 0, completion: {witness: f.witness, terminalSuccess: true, code: null}};
    expect(assertDeploymentCompleted(result, f.context)).toBe(f.witness);
    expect(() => assertDeploymentCompleted({status: 0}, f.context)).toThrow("functions-completion-unconfirmed");
    expect(() => assertDeploymentCompleted({...result, status: 1}, f.context)).toThrow("functions-command-failed");
    expect(() => assertDeploymentCompleted({...result, signal: "SIGTERM"}, f.context)).toThrow("functions-command-failed");
    expect(() => assertDeploymentCompleted({...result, completion: {...result.completion, terminalSuccess: false}}, f.context)).toThrow("functions-completion-unconfirmed");
    expect(() => assertDeploymentCompleted({...result, completion: {...result.completion, code: "output-overflow"}}, f.context)).toThrow("functions-completion-unconfirmed");
  });
  it("does not accept a complete-looking zero-exit result with a missing endpoint", async () => {
    const f = await fixture();
    expect(() => assertDeploymentCompleted({status: 0, completion: {witness: {...f.witness, endpoints: []}, terminalSuccess: true, code: null}}, f.context)).toThrow("functions-completion-unconfirmed");
  });
  it("classifies an explicit incomplete result as partial even with terminal success and exit zero", async () => {
    const f = await fixture(), witness = {...f.witness, status: "PARTIAL", reason: "incomplete-results",
      endpoints: [{id: "existing", operation: "update", outcome: "missing"}]};
    expect(() => assertDeploymentCompleted({status: 0, completion: {witness, terminalSuccess: true, code: null}}, f.context)).toThrow("functions-deployment-partial");
  });
  it("allows current completion and calls the independent local-input fence", async () => {
    const f = await fixture(); await writeCompletion(f.root, "dev", f.proof);
    await expect(verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs})).resolves.toEqual({status: "PASS", expectedEndpoints: 1, providerWrites: false, liveStateChecked: false});
    expect(f.verifyInputs).toHaveBeenCalledWith(f.root, f.receipt);
  });
  it.each(["unavailable", "observed"])("allows a current PASS with %s diagnostics without using them as evidence", async kind => {
    const f = await fixture(), diagnostics = unavailableProcessDiagnostics();
    if (kind === "observed") Object.assign(diagnostics, {childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "COMPLETE",
      outputReadFailed: false, stdoutBytesCapped: 32, witnessBytesCapped: 500, stderrObserved: false});
    await writeCompletion(f.root, "dev", {...f.proof, diagnostics});
    await expect(verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs})).resolves.toEqual({
      status: "PASS", expectedEndpoints: 1, providerWrites: false, liveStateChecked: false});
    expect(f.verifyInputs).toHaveBeenCalledWith(f.root, f.receipt);
  });
  it("does not use success-shaped diagnostics to satisfy missing terminal or witness evidence", async () => {
    const f = await fixture(), diagnostics = {...unavailableProcessDiagnostics(), childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "COMPLETE"};
    expect(() => assertDeploymentCompleted({status: 0, completion: {diagnostics}}, f.context)).toThrow("functions-completion-unconfirmed");
    for (const missing of ["terminalSuccess", "witness"]) {
      const proof = {...f.proof, diagnostics}; delete proof[missing];
      await writeCompletion(f.root, "dev", proof);
      await expect(verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs})).rejects.toThrow("functions-completion-unconfirmed");
    }
    expect(f.verifyInputs).not.toHaveBeenCalled();
  });
  it.each(["IN_PROGRESS", "PARTIAL", "UNCONFIRMED", "BLOCKED"])("replaces a previous PASS with %s before another dispatch", async status => {
    const f = await fixture(); await writeCompletion(f.root, "dev", f.proof);
    await writeCompletion(f.root, "dev", {...f.proof, status});
    expect(JSON.parse(await readFile(completionPath(f.root, "dev"), "utf8")).status).toBe(status);
    await expect(verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs})).rejects.toThrow("missing-or-stale-functions-completion");
    expect(f.verifyInputs).not.toHaveBeenCalled();
  });
  it.each(["missing", "guard", "scope", "region", "cli", "build"])("blocks full Hosting resume after %s completion drift", async change => {
    const f = await fixture(); if (change !== "missing") await writeCompletion(f.root, "dev", f.proof);
    if (change === "guard") await writeFile(f.guard, JSON.stringify({...f.receipt, checkedAt: "changed"}));
    if (change === "scope") await writeCompletion(f.root, "dev", {...f.proof, context: {...f.context, endpoints: [{id: "other", kind: "existing"}]}, witness: {...f.witness, endpoints: [{id: "other", operation: "update", outcome: "success"}]}});
    if (change === "region") await writeCompletion(f.root, "dev", {...f.proof, context: {...f.context, region: "us-central1"}, witness: {...f.witness, region: "us-central1"}});
    if (change === "cli") await writeCompletion(f.root, "dev", {...f.proof, context: {...f.context, cliExecutable: "/different/firebase.js"}});
    if (change === "build") f.verifyInputs.mockRejectedValue(new Error("PRIVATE_LOCAL_FAILURE"));
    const visited = [], plan = applyFromStage(createDeploymentPlan("dev", "a".repeat(40)), "hosting");
    const failure = change === "missing" || change === "build" ? "missing-or-invalid-functions-completion" : change === "guard" ? "missing-or-stale-functions-completion"
      : change === "scope" ? "completion-project-or-inventory-mismatch" : "completion-region-or-cli-mismatch";
    await expect(runDeploymentPlan(plan, async step => {
      visited.push(step.id);
      if (step.kind === "functions-completion-verify") await verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs});
      return {stdout: ""};
    })).rejects.toThrow(failure);
    if (change === "build") expect(f.verifyInputs).toHaveBeenCalledOnce();
    expect(visited).toContain("functions-completion-before-hosting"); expect(visited).not.toContain("deploy-hosting");
  });
  it.each(["guard", "proof"])("rechecks %s after waiting for local inputs", async change => {
    const f = await fixture(); await writeCompletion(f.root, "dev", f.proof);
    f.verifyInputs.mockImplementation(async () => {
      if (change === "guard") await writeFile(f.guard, JSON.stringify({...f.receipt, checkedAt: "changed"}));
      else await writeCompletion(f.root, "dev", {...f.proof, status: "UNCONFIRMED"});
    });
    await expect(verifyFunctionsCompletionBeforeHosting(f.root, "dev", {verifyInputs: f.verifyInputs})).rejects.toThrow("functions-completion-changed-during-check");
  });
});

describe("completion local artifact fence", () => {
  async function localFixture() {
    const root = await mkdtemp(path.join(tmpdir(), "completion-local-test-")); roots.push(root);
    const git = (...args) => execFileSync("git", args, {cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
    for (const dir of ["config", "functions/lib", "functions/node_modules/firebase-functions/bin"]) await mkdir(path.join(root, dir), {recursive: true});
    const sdkPackage = JSON.stringify({version: "7.2.5", bin: {"firebase-functions": "bin/discover.js"}});
    const files = {".gitignore": ".firebase\nfunctions/lib\nfunctions/node_modules\nfunctions/.env\n", "source.js": "reviewed-source",
      "config/functions-config-guard.json": "{}", "functions/lib/index.js": "reviewed-build", "functions/.env": "OPTIONAL=synthetic\n",
      "functions/node_modules/firebase-functions/package.json": sdkPackage, "functions/node_modules/firebase-functions/bin/discover.js": "reviewed-sdk"};
    for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(root, name), bytes);
    git("init", "-q"); git("add", "."); git("-c", "user.name=Completion Test", "-c", "user.email=completion@example.invalid", "commit", "-qm", "fixture");
    const identity = {executable: "/fake/firebase.js", version: "synthetic"}, cliLoader = vi.fn(() => ({identity}));
    const binding = {gitSha: git("rev-parse", "HEAD"), tree: git("rev-parse", "HEAD^{tree}"), trackedSourceSha256: await reviewedSourceFingerprint(root),
      inputs: {"config/functions-config-guard.json": bytesDigest("{}"), "functions/.env": bytesDigest(files["functions/.env"])},
      buildSha256: await hashDirectory(path.join(root, "functions/lib")), cli: identity,
      sdk: {version: "7.2.5", packageSha256: bytesDigest(sdkPackage), binarySha256: bytesDigest("reviewed-sdk")}};
    return {root, binding, git, cliLoader};
  }
  it("accepts only the bound current local source, build, CLI and SDK", async () => {
    const f = await localFixture(); await expect(verifyCompletionInputs(f.root, {binding: f.binding}, {cliLoader: f.cliLoader})).resolves.toBeUndefined();
    expect(f.cliLoader).toHaveBeenCalledOnce();
  });
  it.each(["tracked", "hidden-tracked", "dotenv", "build", "cli", "sdk-package", "sdk-binary"])("rejects %s drift without a provider read", async kind => {
    const f = await localFixture();
    if (kind === "tracked" || kind === "hidden-tracked") {
      if (kind === "hidden-tracked") f.git("update-index", "--assume-unchanged", "source.js");
      await writeFile(path.join(f.root, "source.js"), "changed-source");
    } else if (kind === "dotenv") await writeFile(path.join(f.root, "functions/.env"), "OPTIONAL=PRIVATE_CHANGED_VALUE\n");
    else if (kind === "build") await writeFile(path.join(f.root, "functions/lib/index.js"), "changed-build");
    else if (kind === "cli") f.cliLoader.mockReturnValue({identity: {version: "changed"}});
    else if (kind === "sdk-package") await writeFile(path.join(f.root, "functions/node_modules/firebase-functions/package.json"), JSON.stringify({version: "7.2.6"}));
    else await writeFile(path.join(f.root, "functions/node_modules/firebase-functions/bin/discover.js"), "changed-sdk");
    const code = kind === "hidden-tracked" ? "tracked-source-does-not-match-reviewed-commit" : kind === "tracked" ? "completion-source-changed"
      : kind === "dotenv" ? "completion-input-changed" : kind === "build" ? "completion-build-changed" : kind === "cli" ? "completion-cli-changed" : "completion-sdk-changed";
    await expect(verifyCompletionInputs(f.root, {binding: f.binding}, {cliLoader: f.cliLoader})).rejects.toThrow(code);
  });
});
