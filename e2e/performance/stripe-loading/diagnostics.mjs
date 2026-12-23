import assert from "node:assert/strict";

const counters = ["network", "dns", "child", "worker", "addon", "secretValue", "filesystem", "output"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const boundedCount = value => Number.isSafeInteger(value) && value >= 0 && value < 100;
const exactKeys = (value, expected) => record(value) && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));

/** Child fields are untrusted. Print only trusted checkpoint names, strict
 * booleans and bounded counters; never echo child errors, keys or SDK objects. */
export function loadingFailureMessage(selected, expected, report) {
  const names = ["guardInstalled", ...expected, "guardCountsExpected"];
  const passed = names.filter(name => own(own(report, "checks"), name) === true);
  const next = names.find(name => own(own(report, "checks"), name) !== true) ?? "none";
  const guard = Object.fromEntries(counters.map(name => {
    const value = own(own(report, "guard"), name);
    return [name, boundedCount(value) ? value : "unavailable"];
  }));
  return `Stripe loading ${selected}: passed ${passed.length}/${names.length} checks [${passed.join(", ")}]; next=${next}; guard=${JSON.stringify(guard)}`;
}

/** Assert booleans, never child values: assert.equal/deepEqual would include
 * their untrusted actual values in the error even with a safe custom message. */
export function assertLoadingReport(selected, expected, report, exitStatus) {
  const diagnostic = loadingFailureMessage(selected, expected, report);
  const require = (condition, name) => assert.ok(condition, `${diagnostic}; requirement=${name}`);
  require(exactKeys(report, ["schemaVersion", "case", "status", "code", "checks", "guard"]), "report-fields");
  require(report.schemaVersion === "sodc-stripe-loading-test/v1", "schema");
  require(report.case === selected, "selected-case");
  require(report.status === "PASS", "status");
  require(report.code === null, "code");
  require(exitStatus === 0, "exit-status");
  require(exactKeys(report.guard, counters), "guard-fields");
  require(counters.every(name => boundedCount(report.guard[name])), "guard-counts");
  const names = ["guardInstalled", ...expected, "guardCountsExpected"];
  require(exactKeys(report.checks, names), "check-fields");
  require(names.every(name => report.checks[name] === true), "checks-passed");
  require(counters.every(name => selected === "guards" ? report.guard[name] > 0 : report.guard[name] === 0), "expected-guard-counts");
}
