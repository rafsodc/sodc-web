import test from "node:test";
import assert from "node:assert/strict";
import {inspect} from "node:util";
import {assertLoadingReport, loadingFailureMessage} from "./diagnostics.mjs";

test("loading failures name passed checkpoints and the next expected check", () => {
  const message = loadingFailureMessage("entry", ["stripeAbsent", "exportsPresent"], {
    checks: {guardInstalled: true, stripeAbsent: true}, guard: {network: 0, filesystem: 1},
  });
  assert.match(message, /passed 2\/4 checks \[guardInstalled, stripeAbsent\]/);
  assert.match(message, /next=exportsPresent/);
  assert.match(message, /"network":0/);
  assert.match(message, /"filesystem":1/);
});

test("a complete report names every checkpoint without inventing a failure", () => {
  const message = loadingFailureMessage("entry", ["stripeAbsent"], {
    checks: {guardInstalled: true, stripeAbsent: true, guardCountsExpected: true},
  });
  assert.match(message, /passed 3\/3 checks/);
  assert.match(message, /next=none/);
});

test("diagnostics exclude unknown names, non-boolean checks and raw child content", () => {
  const marker = "PRIVATE_CHILD_CONTENT";
  const message = loadingFailureMessage("entry", ["stripeAbsent"], {
    case: marker, code: marker, error: new Error(marker), sdk: {key: marker},
    checks: {guardInstalled: true, stripeAbsent: marker, [marker]: true},
    guard: {network: {toString() {throw new Error(marker);}}, dns: marker, filesystem: 100, output: -1, [marker]: 1},
  });
  assert.match(message, /passed 1\/3 checks \[guardInstalled\]/);
  assert.match(message, /next=stripeAbsent/);
  assert.match(message, /"network":"unavailable"/);
  assert.match(message, /"filesystem":"unavailable"/);
  assert.ok(!message.includes(marker));
});

test("absent reports and invalid counters remain explicitly unavailable", () => {
  assert.match(loadingFailureMessage("entry", [], undefined), /passed 0\/2 checks/);
  for (const value of [null, false, "0", -1, 1.5, 100, Infinity, NaN]) {
    assert.match(loadingFailureMessage("entry", [], {guard: {network: value}}), /"network":"unavailable"/);
  }
});

function validReport() {
  return {schemaVersion: "sodc-stripe-loading-test/v1", case: "entry", status: "PASS", code: null,
    checks: {guardInstalled: true, stripeAbsent: true, guardCountsExpected: true},
    guard: {network: 0, dns: 0, child: 0, worker: 0, addon: 0, secretValue: 0, filesystem: 0, output: 0}};
}

test("a PASS report cannot override a nonzero child exit", () => {
  const report = validReport();
  assertLoadingReport("entry", ["stripeAbsent"], report, 0);
  assert.throws(() => assertLoadingReport("entry", ["stripeAbsent"], report, 1), {
    code: "ERR_ASSERTION", message: /; requirement=exit-status$/,
  });
});

test("guard counters must be numbers even when numeric strings satisfy positivity", () => {
  const report = validReport();
  report.case = "guards";
  report.checks = {guardInstalled: true, fileBlocked: true, guardCountsExpected: true};
  for (const name of Object.keys(report.guard)) report.guard[name] = 1;
  assertLoadingReport("guards", ["fileBlocked"], report, 0);
  report.guard.network = "1";
  assert.throws(() => assertLoadingReport("guards", ["fileBlocked"], report, 0), {
    code: "ERR_ASSERTION", message: /; requirement=guard-counts$/,
  });
});

test("real report assertions retain strict validation without printing untrusted values", () => {
  const marker = "PRIVATE_CHILD_CONTENT";
  assertLoadingReport("entry", ["stripeAbsent"], validReport(), 0);
  for (const mutate of [
    value => {value.schemaVersion = marker;}, value => {value.case = marker;},
    value => {value.status = marker;}, value => {value.code = marker;},
    value => {value[marker] = marker;}, value => {value.checks[marker] = true;},
    value => {value.checks.stripeAbsent = marker;}, value => {value.guard[marker] = 1;},
    value => {value.guard.network = marker;}, value => {value.checks = marker;},
    value => {value.guard = marker;}, value => {delete value.checks.stripeAbsent;},
    value => {value.guard.network = 1;},
  ]) {
    const report = validReport(); mutate(report);
    assert.throws(() => assertLoadingReport("entry", ["stripeAbsent"], report, 0), error => {
      assert.equal(error.code, "ERR_ASSERTION");
      assert.match(error.message, /Stripe loading entry: passed/);
      assert.ok(!inspect(error).includes(marker));
      return true;
    });
  }
  for (const report of [null, undefined, [], marker]) {
    assert.throws(() => assertLoadingReport("entry", ["stripeAbsent"], report, 0), /requirement=report-fields/);
  }
});

test("inherited checkpoints do not count as observed checks", () => {
  const report = validReport();
  report.checks = Object.create(report.checks);
  const message = loadingFailureMessage("entry", ["stripeAbsent"], report);
  assert.match(message, /passed 0\/3 checks/);
  assert.throws(() => assertLoadingReport("entry", ["stripeAbsent"], report, 0), /requirement=check-fields/);
});
