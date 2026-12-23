"use strict";
/* global require, process, global, console */
/* eslint-disable @typescript-eslint/no-require-imports -- Fresh CommonJS child loads the actual CommonJS production build. */
const path = require("node:path"), {Module, createRequire} = require("node:module");
const guard = global.__stripeLoadingGuard, functionsRoot = process.env.STRIPE_LOADING_FUNCTIONS_ROOT;
const fromFunctions = createRequire(path.join(functionsRoot, "package.json"));
const stripeRoot = path.join(functionsRoot, "node_modules", "stripe") + path.sep;
const cases = new Set(["entry", "missing-undefined", "missing-empty", "real-clients", "cjs", "esm", "load-error", "guards"]);
const selected = process.argv[2], checks = {};
function check(value, name) { if (!value) throw new Error("CHILD_CHECK_FAILED"); checks[name] = true; }
const stripeFiles = () => Object.keys(require.cache).filter(file => file.startsWith(stripeRoot)).sort();
const factory = () => require(path.join(functionsRoot, "lib", "paymentConfig.js"));
const own = (value, name) => Object.prototype.hasOwnProperty.call(value, name);
async function main() {
  check(guard && cases.has(selected) && process.permission, "guardInstalled");
  if (selected === "entry") {
    const entry = require(path.join(functionsRoot, "lib", "index.js"));
    check(stripeFiles().length === 0, "stripeAbsentAfterEntry");
    const names = ["getSectionForUser", "getSectionMembersMerged", "stripeWebhookPayments"];
    check(names.every(name => typeof entry[name] === "function"), "selectedExports");
    check(names.slice(0, 2).every(name => own(entry[name].__endpoint, "callableTrigger")) && own(entry.stripeWebhookPayments.__endpoint, "httpsTrigger"), "selectedTriggers");
    const {stripeSecret, stripeWebhookPaymentsSecret} = factory();
    check(stripeSecret.name === "STRIPE_SECRET" && stripeWebhookPaymentsSecret.name === "STRIPE_WEBHOOK_SECRET_PAYMENTS", "secretDeclarations");
    const {loadStack} = require(path.join(functionsRoot, "node_modules", "firebase-functions", "lib", "runtime", "loader.js"));
    const stack = await loadStack(functionsRoot);
    check(names.every(name => own(stack.endpoints, name)), "discoveredTargets");
    check(stripeFiles().length === 0, "stripeAbsentAfterDiscovery");
  } else if (selected.startsWith("missing-")) {
    const {requireStripe} = factory(), {HttpsError} = fromFunctions("firebase-functions/v2/https");
    check(stripeFiles().length === 0, "stripeAbsentBeforeValidation");
    let error; try { requireStripe(selected === "missing-empty" ? "" : undefined); } catch (caught) { error = caught; }
    check(error instanceof HttpsError && error.code === "failed-precondition" && error.message === "Stripe is not configured on the server", "unchangedErrorContract");
    check(stripeFiles().length === 0, "stripeAbsentAfterValidation");
  } else if (selected === "real-clients") {
    const {requireStripe} = factory(); check(stripeFiles().length === 0, "stripeAbsentBeforeFactory");
    const firstKey = "synthetic_offline_first", secondKey = "synthetic_offline_second";
    const first = requireStripe(firstKey), firstFiles = stripeFiles(), second = requireStripe(secondKey);
    check(first && second && typeof first.then === "undefined" && typeof second.then === "undefined", "synchronous");
    check(first !== second, "freshClients");
    check(first._authenticator?._apiKey === firstKey && second._authenticator?._apiKey === secondKey, "suppliedKeysApplied");
    check(firstFiles.length > 0 && JSON.stringify(firstFiles) === JSON.stringify(stripeFiles()), "sdkCacheStable");
    const loaded = fromFunctions("stripe"), realConstructor = loaded && loaded.__esModule ? loaded.default : loaded;
    // Stripe's public CommonJS constructor returns an instance of its core class.
    const reference = new realConstructor("synthetic_offline_reference");
    check(first.constructor === reference.constructor && second.constructor === reference.constructor, "realConstructor");
  } else if (["cjs", "esm", "load-error"].includes(selected)) {
    let loads = 0, decoyUsed = false;
    const expectedError = new Error("SYNTHETIC_SDK_LOAD_FAILURE");
    class Intended { constructor(key) { this.key = key; } }
    class Decoy { constructor() { decoyUsed = true; } }
    Intended.default = Decoy; Intended.__esModule = false;
    const mocked = selected === "cjs" ? Intended : {__esModule: "synthetic-truthy", default: Intended};
    const original = Module._load;
    Module._load = function (name) {
      if (name === "stripe") { loads++; if (selected === "load-error") throw expectedError; return mocked; }
      return Reflect.apply(original, this, arguments);
    };
    const {requireStripe} = factory(); check(loads === 0, "notLoadedAtModuleEntry");
    if (selected === "load-error") {
      let error; try { requireStripe("synthetic_offline_input"); } catch (caught) { error = caught; }
      check(error === expectedError, "originalErrorPreserved"); check(loads === 1, "noLoadRetry");
    } else {
      const first = requireStripe("synthetic_offline_first"), second = requireStripe("synthetic_offline_second");
      check(first instanceof Intended && second instanceof Intended && !decoyUsed, "intendedConstructor");
      check(first !== second && typeof first.then === "undefined", "freshSynchronousClients");
      check(first.key === "synthetic_offline_first" && second.key === "synthetic_offline_second", "suppliedKeysApplied");
    }
    check(stripeFiles().length === 0, "fakeDoesNotLoadRealSdk");
  } else if (selected === "guards") {
    const attempt = async (name, action) => { let refused = false; try { await action(); } catch (error) { refused = error.code === "STRIPE_LOADING_BLOCKED"; } check(refused, name); };
    await attempt("httpBlocked", () => require("node:http").get("http://192.0.2.1:9"));
    await attempt("httpsBlocked", () => require("node:https").request("https://example.invalid"));
    await attempt("http2Blocked", () => require("node:http2").connect("https://example.invalid"));
    await attempt("netBlocked", () => require("node:net").connect(9, "192.0.2.1"));
    await attempt("tlsBlocked", () => require("node:tls").connect({host: "example.invalid", port: 9}));
    await attempt("udpBlocked", () => require("node:dgram").createSocket("udp4"));
    await attempt("dnsBlocked", () => require("node:dns").lookup("example.invalid", () => {}));
    await attempt("dnsPromiseBlocked", () => require("node:dns").promises.resolve("example.invalid"));
    await attempt("fetchBlocked", () => global.fetch("https://example.invalid"));
    await attempt("childBlocked", () => require("node:child_process").spawn(process.execPath));
    await attempt("workerBlocked", () => new (require("node:worker_threads").Worker)("", {eval: true}));
    await attempt("addonBlocked", () => process.dlopen({}, "synthetic-missing-addon"));
    const forbidden = process.env.STRIPE_LOADING_FORBIDDEN_FILE;
    check(!process.permission.has("fs.read", forbidden), "canaryOutsideReadFence");
    await attempt("fileBlocked", () => require("node:fs").readFileSync(forbidden));
    const params = fromFunctions("firebase-functions/params");
    await attempt("secretValueBlocked", () => params.defineSecret("STRIPE_LOADING_SYNTHETIC_SECRET").value());
    const esmNet = await import("node:net"), esmDns = await import("node:dns/promises"), esmFs = await import("node:fs/promises");
    await attempt("esmNetBlocked", () => esmNet.connect(9, "192.0.2.1"));
    await attempt("esmDnsBlocked", () => esmDns.resolve("example.invalid"));
    await attempt("esmFileBlocked", () => esmFs.readFile(forbidden));
    console.warn("SYNTHETIC_OUTPUT_CANARY"); process.stdout.write("SYNTHETIC_OUTPUT_CANARY"); process.stderr.write("SYNTHETIC_OUTPUT_CANARY");
    check(guard.snapshot().output === 3, "unexpectedOutputObserved");
  }
  const observed = guard.snapshot();
  check(selected === "guards" ? Object.values(observed).every(value => value > 0) : Object.values(observed).every(value => value === 0), "guardCountsExpected");
  guard.emit({schemaVersion: "sodc-stripe-loading-test/v1", case: selected, status: "PASS", code: null, checks, guard: observed});
}
main().catch(() => {
  guard.emit({schemaVersion: "sodc-stripe-loading-test/v1", case: cases.has(selected) ? selected : "invalid", status: "FAIL", code: "CHILD_TEST_FAILED", checks, guard: guard.snapshot()});
  process.exitCode = 1;
});
