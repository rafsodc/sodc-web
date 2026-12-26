"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Shared with the Node CommonJS preload. */
const { isAbsolute } = require("node:path");

const CONTEXT_SCHEMA = "sodc-functions-deploy-context/v1";
const WITNESS_SCHEMA = "sodc-functions-deploy-witness/v1";
const INTERRUPTED_REASONS = Object.freeze(["apply-plan-not-started-at-exit", "apply-plan-pending-at-exit"]);
const REASONS = Object.freeze(["plan-rejected", "multiple-plans", "apply-plan-threw", "apply-plan-rejected", "invalid-summary", "incomplete-results", "endpoint-errors", ...INTERRUPTED_REASONS]);
const installed = new WeakSet();
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const fail = code => { throw new Error(code); };
function plain(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function keys(value, expected) {
  return plain(value) && Reflect.ownKeys(value).length === expected.length && expected.every(key => own(value, key));
}
function denseArray(value) {
  return Array.isArray(value) && Object.keys(value).length === value.length && Reflect.ownKeys(value).length === value.length + 1;
}
const idValid = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(value);
const hex = (value, count) => typeof value === "string" && new RegExp(`^[a-f0-9]{${count}}$`).test(value);

function validateContext(value) {
  try {
    if (!keys(value, ["schemaVersion", "attemptId", "bindingSha256", "guardSha256", "projectId", "region", "cliExecutable", "endpoints"]) ||
      value.schemaVersion !== CONTEXT_SCHEMA || !hex(value.attemptId, 32) || !hex(value.bindingSha256, 64) || !hex(value.guardSha256, 64) ||
      typeof value.projectId !== "string" || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value.projectId) ||
      typeof value.region !== "string" || !/^[a-z]+-[a-z]+[1-9][0-9]*$/.test(value.region) ||
      typeof value.cliExecutable !== "string" || !isAbsolute(value.cliExecutable) || value.cliExecutable.includes("\0") ||
      !denseArray(value.endpoints) || value.endpoints.length < 1 || value.endpoints.length > 1000) fail("functions-deploy-context-invalid");
    const seen = new Set();
    const endpoints = value.endpoints.map(row => {
      if (!keys(row, ["id", "kind"]) || !idValid(row.id) || !["existing", "create"].includes(row.kind) || seen.has(row.id)) fail("functions-deploy-context-invalid");
      seen.add(row.id); return Object.freeze({ id: row.id, kind: row.kind });
    });
    return Object.freeze({ schemaVersion: CONTEXT_SCHEMA, attemptId: value.attemptId, bindingSha256: value.bindingSha256,
      guardSha256: value.guardSha256, projectId: value.projectId, region: value.region, cliExecutable: value.cliExecutable,
      endpoints: Object.freeze(endpoints) });
  } catch { fail("functions-deploy-context-invalid"); }
}

function validateWitness(value, context) {
  const checked = validateContext(context);
  try {
    if (!keys(value, ["schemaVersion", "attemptId", "bindingSha256", "guardSha256", "projectId", "region", "status", "reason", "endpoints"]) ||
      value.schemaVersion !== WITNESS_SCHEMA || ["attemptId", "bindingSha256", "guardSha256", "projectId", "region"].some(key => value[key] !== checked[key]) ||
      !["COMPLETE", "PARTIAL", "REJECTED", "INTERRUPTED"].includes(value.status) || !denseArray(value.endpoints) || value.endpoints.length > checked.endpoints.length ||
      (value.status === "COMPLETE" ? value.reason !== null : !REASONS.includes(value.reason))) fail("functions-deploy-witness-invalid");
    if (value.status === "REJECTED" && (!["plan-rejected", "multiple-plans"].includes(value.reason) || value.endpoints.length !== 0)) fail("functions-deploy-witness-invalid");
    if (value.status === "PARTIAL" && ["plan-rejected", "multiple-plans", ...INTERRUPTED_REASONS].includes(value.reason)) fail("functions-deploy-witness-invalid");
    if (value.status === "INTERRUPTED" && (!INTERRUPTED_REASONS.includes(value.reason) ||
      (value.reason === "apply-plan-not-started-at-exit" ? value.endpoints.length !== 0 : value.endpoints.length !== checked.endpoints.length))) fail("functions-deploy-witness-invalid");
    const expected = new Map(checked.endpoints.map(row => [row.id, row.kind])), seen = new Set();
    const endpoints = value.endpoints.map(row => {
      if (!keys(row, ["id", "operation", "outcome"]) || !expected.has(row.id) || seen.has(row.id) ||
        !["create", "update", "skip"].includes(row.operation) || !["success", "failed", "missing"].includes(row.outcome) ||
        (expected.get(row.id) === "create" ? row.operation !== "create" : !["update", "skip"].includes(row.operation))) fail("functions-deploy-witness-invalid");
      seen.add(row.id); return Object.freeze({ id: row.id, operation: row.operation, outcome: row.outcome });
    });
    if (value.status === "COMPLETE" && (endpoints.length !== expected.size || endpoints.some(row => row.outcome !== "success"))) fail("functions-deploy-witness-invalid");
    if (value.status === "INTERRUPTED" && endpoints.some(row => row.outcome !== "missing")) fail("functions-deploy-witness-invalid");
    return Object.freeze({ schemaVersion: WITNESS_SCHEMA, attemptId: checked.attemptId, bindingSha256: checked.bindingSha256,
      guardSha256: checked.guardSha256, projectId: checked.projectId, region: checked.region, status: value.status, reason: value.reason,
      endpoints: Object.freeze(endpoints) });
  } catch { fail("functions-deploy-witness-invalid"); }
}

function endpointIdentity(endpoint, context) {
  if (!plain(endpoint) || !idValid(endpoint.id) || endpoint.project !== context.projectId || endpoint.region !== context.region ||
    ![undefined, "default"].includes(endpoint.codebase) || endpoint.platform !== "gcfv2") fail("functions-deploy-plan-rejected");
  return endpoint.id;
}
function planOperations(plan, context) {
  if (!plain(plan) || Object.keys(plan).length < 1 || Object.keys(plan).length > 1000) fail("functions-deploy-plan-rejected");
  const expected = new Map(context.endpoints.map(row => [row.id, row.kind])), operations = new Map();
  for (const group of Object.values(plan)) {
    if (!keys(group, ["endpointsToCreate", "endpointsToUpdate", "endpointsToDelete", "endpointsToSkip"]) ||
      Object.values(group).some(rows => !Array.isArray(rows) || rows.length > 1000) || group.endpointsToDelete.length !== 0) fail("functions-deploy-plan-rejected");
    for (const [field, operation] of [["endpointsToCreate", "create"], ["endpointsToUpdate", "update"], ["endpointsToSkip", "skip"]]) {
      for (const row of group[field]) {
        if (operation === "update" && (!plain(row) || own(row, "deleteAndRecreate") || !own(row, "endpoint"))) fail("functions-deploy-plan-rejected");
        const id = endpointIdentity(operation === "update" ? row.endpoint : row, context);
        if (!expected.has(id) || operations.has(id) || (expected.get(id) === "create" ? operation !== "create" : operation === "create")) fail("functions-deploy-plan-rejected");
        operations.set(id, operation);
      }
    }
  }
  if (operations.size !== expected.size) fail("functions-deploy-plan-rejected");
  return operations;
}

function installObserver(Fabricator, context, emit) {
  const checked = validateContext(context);
  if (typeof Fabricator !== "function" || !Fabricator.prototype || typeof Fabricator.prototype.applyPlan !== "function" || typeof emit !== "function") fail("functions-deploy-observer-invalid");
  if (installed.has(Fabricator)) fail("functions-deploy-observer-already-installed");
  const original = Fabricator.prototype.applyPlan;
  let invoked = false, settledObserved = false, interruptionObserved = false, plannedOperations;
  const publish = (status, reason, endpoints) => {
    if (status !== "INTERRUPTED") settledObserved = true;
    try {
      const returned = emit(validateWitness({ schemaVersion: WITNESS_SCHEMA, attemptId: checked.attemptId, bindingSha256: checked.bindingSha256,
        guardSha256: checked.guardSha256, projectId: checked.projectId, region: checked.region, status, reason, endpoints }, checked));
      if (returned && typeof returned.catch === "function") returned.catch(() => {});
    } catch { /* A missing witness makes the parent unconfirmed; never change vendor dispatch. */ }
  };
  Fabricator.prototype.applyPlan = function (...args) {
    // A shutdown observation is final, even if another listener revives Node.
    // Refuse new work before validation/dispatch so a no-plan report stays true.
    if (interruptionObserved) fail("functions-deploy-observer-interrupted");
    if (invoked) { publish("REJECTED", "multiple-plans", []); fail("functions-deploy-observer-multiple-plans"); }
    invoked = true;
    let operations;
    try { operations = planOperations(args[0], checked); }
    catch { publish("REJECTED", "plan-rejected", []); fail("functions-deploy-plan-rejected"); }
    plannedOperations = operations;
    const missing = () => checked.endpoints.map(({ id }) => ({ id, operation: operations.get(id), outcome: "missing" }));
    let completionObserved = false;
    const complete = (status, reason, endpoints) => {
      if (completionObserved || interruptionObserved) return;
      completionObserved = true; publish(status, reason, endpoints);
    };
    const observe = summary => {
      const rows = missing(), byId = new Map(rows.map(row => [row.id, row])), seen = new Set();
      for (const row of rows) if (row.operation === "skip") row.outcome = "success";
      let invalid = false;
      try {
        if (!plain(summary) || !Array.isArray(summary.results) || summary.results.length > checked.endpoints.length) throw new Error();
        for (const result of summary.results) {
          const id = endpointIdentity(result?.endpoint, checked), row = byId.get(id);
          if (!row || row.operation === "skip" || seen.has(id)) throw new Error();
          seen.add(id); row.outcome = result.error === undefined ? "success" : "failed";
        }
      } catch { invalid = true; }
      const reason = invalid ? "invalid-summary" : rows.some(row => row.outcome === "failed") ? "endpoint-errors" : rows.some(row => row.outcome === "missing") ? "incomplete-results" : null;
      complete(reason ? "PARTIAL" : "COMPLETE", reason, rows);
    };
    let returned;
    try { returned = Reflect.apply(original, this, args); }
    catch (error) { complete("PARTIAL", "apply-plan-threw", missing()); throw error; }
    try {
      if (returned && typeof returned.then === "function") {
        returned.then(observe, () => complete("PARTIAL", "apply-plan-rejected", missing())).catch(() => {});
      } else observe(returned);
    } catch { complete("PARTIAL", "invalid-summary", missing()); }
    return returned;
  };
  installed.add(Fabricator);
  return Object.freeze({ reportBeforeExit() {
    if (settledObserved || interruptionObserved) return false;
    interruptionObserved = true;
    // A valid plan establishes only intended operations, never their outcomes.
    const endpoints = plannedOperations ? checked.endpoints.map(({ id }) => ({ id, operation: plannedOperations.get(id), outcome: "missing" })) : [];
    publish("INTERRUPTED", plannedOperations ? "apply-plan-pending-at-exit" : "apply-plan-not-started-at-exit", endpoints);
    return true;
  } });
}

module.exports = { CONTEXT_SCHEMA, WITNESS_SCHEMA, REASONS, validateContext, validateWitness, installObserver };
