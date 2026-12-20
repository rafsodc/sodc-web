import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import observer from "./functions-deploy-observer-lib.cjs";

const { validateContext, validateWitness, installObserver } = observer;
const context = (endpoints = [{ id: "existingFn", kind: "existing" }]) => ({
  schemaVersion: "sodc-functions-deploy-context/v1", attemptId: "a".repeat(32), bindingSha256: "b".repeat(64),
  guardSha256: "c".repeat(64), projectId: "sodc-web", region: "europe-west2", cliExecutable: "/pinned/lib/bin/firebase.js", endpoints,
});
const endpoint = (id = "existingFn", overrides = {}) => ({ id, project: "sodc-web", region: "europe-west2", codebase: "default", platform: "gcfv2", ...overrides });
const plan = () => ({ default: { endpointsToCreate: [], endpointsToUpdate: [{ endpoint: endpoint(), unsafe: false }], endpointsToDelete: [], endpointsToSkip: [] } });
const summary = () => ({ totalTime: 1, results: [{ endpoint: endpoint(), durationMs: 1 }] });
function witness(checked = context(), overrides = {}) {
  return { schemaVersion: "sodc-functions-deploy-witness/v1", attemptId: checked.attemptId, bindingSha256: checked.bindingSha256,
    guardSha256: checked.guardSha256, projectId: checked.projectId, region: checked.region, status: "COMPLETE", reason: null,
    endpoints: checked.endpoints.map(row => ({ id: row.id, operation: row.kind === "create" ? "create" : "update", outcome: "success" })), ...overrides };
}
function fixture(action = () => Promise.resolve(summary()), checked = context(), sink) {
  class FakeFabricator {}
  FakeFabricator.prototype.applyPlan = vi.fn(action);
  const original = FakeFabricator.prototype.applyPlan, records = [];
  const emit = sink ?? vi.fn(record => records.push(record));
  installObserver(FakeFabricator, checked, emit);
  return { FakeFabricator, instance: new FakeFabricator(), original, records, emit };
}

describe("deployment observer strict schemas", () => {
  it("returns an immutable allowlist snapshot, independent of later input mutation", () => {
    const input = context(), checked = validateContext(input);
    input.endpoints[0].id = "changed";
    expect(checked.endpoints).toEqual([{ id: "existingFn", kind: "existing" }]);
    expect(Object.isFrozen(checked)).toBe(true); expect(Object.isFrozen(checked.endpoints[0])).toBe(true);
    expect(validateWitness(witness(), checked)).toEqual(witness());
  });
  it.each([
    value => { value.extra = "PRIVATE"; },
    value => { value.attemptId = "A".repeat(32); },
    value => { value.bindingSha256 = "b".repeat(63); },
    value => { value.guardSha256 = "G".repeat(64); },
    value => { value.projectId = "PRIVATE/project"; },
    value => { value.region = "wrong"; },
    value => { value.cliExecutable = "relative/firebase.js"; },
    value => { value.endpoints = []; },
    value => { value.endpoints = new Array(1); },
    value => { value.endpoints = Array.from({ length: 1001 }, (_, i) => ({ id: `fn${i}`, kind: "existing" })); },
    value => { value.endpoints.push({ ...value.endpoints[0] }); },
    value => { value.endpoints[0].kind = "delete"; },
    value => { value.endpoints[0].private = "PRIVATE"; },
    value => { value.endpoints[0].id = "not/a/function"; },
  ])("rejects malformed context without reflecting its values", mutate => {
    const input = context(); mutate(input);
    expect(() => validateContext(input)).toThrow("functions-deploy-context-invalid");
  });
  it("rejects hostile getters with only a fixed error", () => {
    const input = context(); Object.defineProperty(input, "projectId", { get() { throw new Error("PRIVATE_MESSAGE"); }, enumerable: true });
    expect(() => validateContext(input)).toThrow(/^functions-deploy-context-invalid$/);
  });
  it.each([
    { status: "PARTIAL", reason: "incomplete-results", endpoints: [] },
    { status: "PARTIAL", reason: "endpoint-errors", endpoints: [{ id: "existingFn", operation: "update", outcome: "failed" }] },
    { status: "REJECTED", reason: "plan-rejected", endpoints: [] },
    { status: "REJECTED", reason: "multiple-plans", endpoints: [] },
  ])("accepts a valid non-COMPLETE witness for parent classification", overrides => {
    expect(validateWitness(witness(context(), overrides), context()).status).toBe(overrides.status);
  });
  it.each([
    value => { value.extra = "PRIVATE"; },
    value => { value.attemptId = "d".repeat(32); },
    value => { value.bindingSha256 = "d".repeat(64); },
    value => { value.guardSha256 = "d".repeat(64); },
    value => { value.projectId = "other-project"; },
    value => { value.region = "us-central1"; },
    value => { value.endpoints = []; },
    value => { value.endpoints = new Array(1); },
    value => { value.endpoints.push({ ...value.endpoints[0] }); },
    value => { value.endpoints[0].id = "unexpected"; },
    value => { value.endpoints[0].operation = "create"; },
    value => { value.endpoints[0].outcome = "missing"; },
    value => { value.endpoints[0].message = "PRIVATE"; },
    value => { value.status = "PARTIAL"; value.reason = "PRIVATE_ERROR"; },
    value => { value.status = "REJECTED"; value.reason = "plan-rejected"; },
  ])("rejects invalid witnesses instead of treating them as completion", mutate => {
    const input = witness(); mutate(input);
    expect(() => validateWitness(input, context())).toThrow("functions-deploy-witness-invalid");
  });
  it("requires a successful create operation for reviewed creations", () => {
    const checked = context([{ id: "newFn", kind: "create" }]);
    expect(() => validateWitness(witness(checked), checked)).not.toThrow();
    const input = witness(checked); input.endpoints[0].operation = "skip";
    expect(() => validateWitness(input, checked)).toThrow("functions-deploy-witness-invalid");
  });
});

describe("Fabricator pass-through and coverage", () => {
  it("preserves receiver, arguments, original Promise and resolved result identities", async () => {
    const result = summary(), originalPromise = Promise.resolve(result), current = fixture(function () { return originalPromise; });
    const input = plan(), extra = { same: true }, returned = current.instance.applyPlan(input, extra);
    expect(returned).toBe(originalPromise); expect(await returned).toBe(result);
    expect(current.original).toHaveBeenCalledExactlyOnceWith(input, extra);
    expect(current.original.mock.contexts[0]).toBe(current.instance);
    expect(current.records).toEqual([witness()]);
  });
  it("accepts complete creates, updates and explicit skips without copying endpoint payloads", async () => {
    const checked = context([{ id: "existingFn", kind: "existing" }, { id: "skippedFn", kind: "existing" }, { id: "newFn", kind: "create" }]);
    const privateEndpoint = endpoint("newFn", { environmentVariables: { PRIVATE: "PRIVATE_VALUE" }, secretEnvironmentVariables: [{ private: "PRIVATE_BINDING" }] });
    const input = plan(); input.default.endpointsToCreate.push(privateEndpoint); input.default.endpointsToSkip.push(endpoint("skippedFn"));
    const result = { results: [{ endpoint: endpoint() }, { endpoint: privateEndpoint }] };
    const current = fixture(() => Promise.resolve(result), checked);
    await current.instance.applyPlan(input);
    expect(current.records[0]).toMatchObject({ status: "COMPLETE", reason: null, endpoints: [
      { id: "existingFn", operation: "update", outcome: "success" }, { id: "skippedFn", operation: "skip", outcome: "success" }, { id: "newFn", operation: "create", outcome: "success" },
    ] });
    expect(JSON.stringify(current.records)).not.toContain("PRIVATE");
  });
  it("reports a dropped changeset as PARTIAL even when the vendor resolves successfully", async () => {
    const result = { totalTime: 1, results: [] }, current = fixture(() => Promise.resolve(result));
    expect(await current.instance.applyPlan(plan())).toBe(result);
    expect(current.records[0]).toMatchObject({ status: "PARTIAL", reason: "incomplete-results", endpoints: [{ id: "existingFn", operation: "update", outcome: "missing" }] });
  });
  it("accepts a fully skipped existing inventory with no mutation results", async () => {
    const input = plan(); input.default.endpointsToUpdate = []; input.default.endpointsToSkip = [endpoint()];
    const current = fixture(() => Promise.resolve({ results: [] })); await current.instance.applyPlan(input);
    expect(current.records).toEqual([witness(context(), { endpoints: [{ id: "existingFn", operation: "skip", outcome: "success" }] })]);
  });
  it("reports per-endpoint failure without serializing the error", async () => {
    const original = new Error("PRIVATE_ERROR"), result = { results: [{ endpoint: endpoint(), error: original }] }, current = fixture(() => Promise.resolve(result));
    expect(await current.instance.applyPlan(plan())).toBe(result);
    expect(current.records[0]).toMatchObject({ status: "PARTIAL", reason: "endpoint-errors", endpoints: [{ id: "existingFn", operation: "update", outcome: "failed" }] });
    expect(JSON.stringify(current.records)).not.toContain("PRIVATE_ERROR");
  });
  it.each([
    { results: [{ endpoint: endpoint("unexpected") }] },
    { results: [{ endpoint: endpoint() }, { endpoint: endpoint() }] },
    { results: [{ endpoint: endpoint("existingFn", { project: "other-project" }) }] },
    { results: null },
    {},
  ])("does not accept malformed/unexpected returned results", async result => {
    const current = fixture(() => Promise.resolve(result)); await current.instance.applyPlan(plan());
    expect(current.records).toHaveLength(1); expect(current.records[0]).toMatchObject({ status: "PARTIAL", reason: "invalid-summary" });
    expect(current.records[0].endpoints.every(row => row.id === "existingFn")).toBe(true);
  });
  it("preserves synchronous result and thrown-error identities", () => {
    const result = summary(), success = fixture(() => result);
    expect(success.instance.applyPlan(plan())).toBe(result); expect(success.records[0].status).toBe("COMPLETE");
    const original = new Error("PRIVATE_ERROR"), failure = fixture(() => { throw original; });
    let caught; try { failure.instance.applyPlan(plan()); } catch (error) { caught = error; }
    expect(caught).toBe(original); expect(failure.records[0]).toMatchObject({ status: "PARTIAL", reason: "apply-plan-threw" });
  });
  it("preserves the original rejection and Promise identity", async () => {
    const original = new Error("PRIVATE_ERROR"), pending = Promise.reject(original), current = fixture(() => pending);
    const returned = current.instance.applyPlan(plan()); expect(returned).toBe(pending); await expect(returned).rejects.toBe(original);
    expect(current.records[0]).toMatchObject({ status: "PARTIAL", reason: "apply-plan-rejected" });
    expect(JSON.stringify(current.records)).not.toContain("PRIVATE_ERROR");
  });
  it("does not invent completion for a pending Promise or keep it alive with a timer", () => {
    const pending = new Promise(() => {}), current = fixture(() => pending);
    expect(current.instance.applyPlan(plan())).toBe(pending); expect(current.records).toEqual([]);
  });
  it("contains sink failures without retrying or changing vendor work", async () => {
    const emit = vi.fn(() => { throw new Error("PRIVATE_SINK_ERROR"); }), result = summary(), current = fixture(() => Promise.resolve(result), context(), emit);
    expect(await current.instance.applyPlan(plan())).toBe(result); expect(emit).toHaveBeenCalledOnce(); expect(current.original).toHaveBeenCalledOnce();
  });
  it("contains a rejecting asynchronous sink", async () => {
    const emit = vi.fn(async () => { throw new Error("PRIVATE_SINK_ERROR"); }), current = fixture(undefined, context(), emit);
    await current.instance.applyPlan(plan()); expect(emit).toHaveBeenCalledOnce();
  });
  it("contains a throwing sink during synchronous plan rejection without dispatch", () => {
    const sinkError = new Error("PRIVATE_SINK_ERROR"), emit = vi.fn(() => { throw sinkError; });
    const current = fixture(undefined, context(), emit), input = plan();
    input.default.endpointsToDelete.push(endpoint());
    let caught; try { current.instance.applyPlan(input); } catch (error) { caught = error; }
    expect(caught).not.toBe(sinkError); expect(caught?.message).toBe("functions-deploy-plan-rejected");
    expect(current.original).not.toHaveBeenCalled(); expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0]).toEqual([witness(context(), { status: "REJECTED", reason: "plan-rejected", endpoints: [] })]);
  });
  it("contains a throwing sink during synchronous vendor failure without replacing its error", () => {
    const originalError = new Error("PRIVATE_VENDOR_ERROR"), sinkError = new Error("PRIVATE_SINK_ERROR");
    const emit = vi.fn(() => { throw sinkError; }), current = fixture(() => { throw originalError; }, context(), emit);
    let caught; try { current.instance.applyPlan(plan()); } catch (error) { caught = error; }
    expect(caught).toBe(originalError); expect(caught).not.toBe(sinkError);
    expect(current.original).toHaveBeenCalledOnce(); expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0]).toEqual([witness(context(), { status: "PARTIAL", reason: "apply-plan-threw", endpoints: [{ id: "existingFn", operation: "update", outcome: "missing" }] })]);
  });
  it("emits a second rejected record and refuses a second plan before dispatch", async () => {
    let release; const pending = new Promise(resolve => { release = resolve; }), current = fixture(() => pending);
    const first = current.instance.applyPlan(plan());
    expect(() => current.instance.applyPlan(plan())).toThrow("functions-deploy-observer-multiple-plans");
    expect(current.original).toHaveBeenCalledOnce(); expect(current.records).toEqual([witness(context(), { status: "REJECTED", reason: "multiple-plans", endpoints: [] })]);
    release(summary()); await first;
    expect(current.records).toHaveLength(2); expect(current.records[1].status).toBe("COMPLETE");
  });
  it("refuses installation twice on the same class", () => {
    const current = fixture(); expect(() => installObserver(current.FakeFabricator, context(), vi.fn())).toThrow("functions-deploy-observer-already-installed");
  });
});

describe("plan fencing before any original dispatch", () => {
  it.each([
    input => { input.default.endpointsToDelete.push(endpoint()); },
    input => { input.default.endpointsToUpdate[0].deleteAndRecreate = endpoint(); },
    input => { input.default.endpointsToUpdate[0].deleteAndRecreate = undefined; },
    input => { input.default.endpointsToUpdate[0].endpoint.project = "other-project"; },
    input => { input.default.endpointsToUpdate[0].endpoint.region = "us-central1"; },
    input => { input.default.endpointsToUpdate[0].endpoint.codebase = "other"; },
    input => { delete input.default.endpointsToUpdate[0].endpoint.platform; },
    input => { input.default.endpointsToUpdate[0].endpoint.id = "unexpected"; },
    input => { input.default.endpointsToUpdate.push(input.default.endpointsToUpdate[0]); },
    input => { input.default.endpointsToUpdate = []; },
    input => { input.default.endpointsToCreate.push(input.default.endpointsToUpdate.pop().endpoint); },
    input => { input.default.extra = []; },
  ])("rejects forbidden or incomplete plans before invoking the vendor", mutate => {
    const input = plan(); mutate(input); const current = fixture();
    expect(() => current.instance.applyPlan(input)).toThrow("functions-deploy-plan-rejected");
    expect(current.original).not.toHaveBeenCalled();
    expect(current.records).toEqual([witness(context(), { status: "REJECTED", reason: "plan-rejected", endpoints: [] })]);
  });
  it("never substitutes skip/update for a reviewed creation", () => {
    const checked = context([{ id: "existingFn", kind: "create" }]), current = fixture(undefined, checked);
    expect(() => current.instance.applyPlan(plan())).toThrow("functions-deploy-plan-rejected"); expect(current.original).not.toHaveBeenCalled();
  });
});

const temporary = [];
afterEach(() => { for (const folder of temporary.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function childFixture({ brokenFd = false, invalidContext = false, wrongExecutable = false } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), "sodc-observer-offline-")); temporary.push(folder);
  const bin = path.join(folder, "lib/bin"), release = path.join(folder, "lib/deploy/functions/release");
  mkdirSync(bin, { recursive: true }); mkdirSync(release, { recursive: true });
  const executable = path.join(bin, "firebase.js");
  writeFileSync(path.join(release, "fabricator.js"), "exports.Fabricator = class { applyPlan(plan) { return Promise.resolve({results: plan.default.endpointsToUpdate.map(row => ({endpoint: row.endpoint}))}); } };\n");
  writeFileSync(executable, `${brokenFd ? "require('node:fs').closeSync(3);" : ""}
    const {Fabricator} = require('../deploy/functions/release/fabricator.js');
    new Fabricator().applyPlan(${JSON.stringify(plan())}).then(() => process.stdout.write(JSON.stringify({status:'success',result:{}})));\n`);
  const file = path.join(folder, "context.json"), checked = { ...context(), cliExecutable: wrongExecutable ? path.join(folder, "wrong.js") : executable };
  writeFileSync(file, invalidContext ? "PRIVATE_INVALID_JSON" : JSON.stringify(checked), { mode: 0o600 }); chmodSync(file, 0o600);
  const preload = fileURLToPath(new URL("./functions-deploy-observer.cjs", import.meta.url));
  return spawnSync(process.execPath, ["--require", preload, executable], { encoding: "utf8", timeout: 5000,
    stdio: ["ignore", "pipe", "pipe", "pipe"], env: { PATH: process.env.PATH, SODC_FUNCTIONS_DEPLOY_CONTEXT: file } });
}
describe("CommonJS preload offline transport", () => {
  it("emits one newline-delimited sanitized witness only on fd3", () => {
    const result = childFixture(); expect(result.status).toBe(0); expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({ status: "success", result: {} });
    const lines = result.output[3].trim().split("\n"); expect(lines).toHaveLength(1);
    expect(validateWitness(JSON.parse(lines[0]), context())).toEqual(witness());
  });
  it("lets the vendor finish when fd3 is unavailable; missing evidence stays missing", () => {
    const result = childFixture({ brokenFd: true }); expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).status).toBe("success"); expect(result.output[3]).toBe("");
  });
  it.each([{ invalidContext: true }, { wrongExecutable: true }])("fails initialization with no context/error-value leakage", options => {
    const result = childFixture(options); expect(result.status).not.toBe(0); expect(result.stdout).toBe(""); expect(result.output[3]).toBe("");
    expect(result.stderr).toContain("functions-deploy-observer-initialization-failed"); expect(result.stderr).not.toContain("PRIVATE_INVALID_JSON");
  });
});
