/* global process, URL */
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const root = realpathSync(path.resolve(here, "../../..")), functionsRoot = path.join(root, "functions");
const counts = ["network", "dns", "child", "worker", "addon", "secretValue", "filesystem", "output"];
const expectedChecks = {
  entry: ["stripeAbsentAfterEntry", "selectedExports", "selectedTriggers", "secretDeclarations", "discoveredTargets", "stripeAbsentAfterDiscovery"],
  "missing-undefined": ["stripeAbsentBeforeValidation", "unchangedErrorContract", "stripeAbsentAfterValidation"],
  "missing-empty": ["stripeAbsentBeforeValidation", "unchangedErrorContract", "stripeAbsentAfterValidation"],
  "real-clients": ["stripeAbsentBeforeFactory", "synchronous", "freshClients", "suppliedKeysApplied", "sdkCacheStable", "realConstructor"],
  cjs: ["notLoadedAtModuleEntry", "intendedConstructor", "freshSynchronousClients", "suppliedKeysApplied", "fakeDoesNotLoadRealSdk"],
  esm: ["notLoadedAtModuleEntry", "intendedConstructor", "freshSynchronousClients", "suppliedKeysApplied", "fakeDoesNotLoadRealSdk"],
  "load-error": ["notLoadedAtModuleEntry", "originalErrorPreserved", "noLoadRetry", "fakeDoesNotLoadRealSdk"],
  guards: ["httpBlocked", "httpsBlocked", "http2Blocked", "netBlocked", "tlsBlocked", "udpBlocked", "dnsBlocked", "dnsPromiseBlocked", "fetchBlocked", "childBlocked",
    "workerBlocked", "addonBlocked", "canaryOutsideReadFence", "fileBlocked", "secretValueBlocked", "esmNetBlocked", "esmDnsBlocked", "esmFileBlocked", "unexpectedOutputObserved"],
};

function runCase(selected) {
  assert.equal(process.versions.node.split(".")[0], "24", "Run the real-build suite with Node 24");
  const temporary = realpathSync(mkdtempSync(path.join(tmpdir(), "stripe-loading-test-")));
  const scratch = path.join(temporary, "child-home"), forbidden = path.join(temporary, "forbidden-canary.txt");
  mkdirSync(scratch, {mode: 0o700}); writeFileSync(forbidden, "INVENTED_FILE_CANARY", {mode: 0o600});
  try {
    const allowed = [path.join(functionsRoot, "lib"), path.join(functionsRoot, "node_modules"),
      path.join(functionsRoot, "src", "dataconnect-admin-generated"), path.join(functionsRoot, "src", "security-admin-generated"),
      path.join(functionsRoot, "package.json"), path.join(root, "package.json"), here, scratch].map(value => realpathSync(value));
    // The parent's HOME/environment is unchanged. Only this isolated child sees
    // an empty scratch home and explicit, noncredential demo configuration.
    const env = {HOME: scratch, TMPDIR: scratch, TMP: scratch, TEMP: scratch, XDG_CONFIG_HOME: scratch, PATH: path.dirname(process.execPath), LANG: "C", TZ: "UTC",
      NODE_ENV: "production", GCLOUD_PROJECT: "demo-sodc-stripe-loading", GOOGLE_CLOUD_PROJECT: "demo-sodc-stripe-loading",
      FIREBASE_CONFIG: JSON.stringify({projectId: "demo-sodc-stripe-loading"}), METADATA_SERVER_DETECTION: "none", FUNCTION_TARGET: "getSectionForUser",
      STRIPE_LOADING_FUNCTIONS_ROOT: functionsRoot, STRIPE_LOADING_FORBIDDEN_FILE: forbidden};
    const result = spawnSync(process.execPath, ["--permission", ...allowed.map(value => `--allow-fs-read=${value}`),
      "--require", path.join(here, "offline-guard.cjs"), path.join(here, "child.cjs"), selected],
    {cwd: scratch, env, encoding: "utf8", timeout: 15_000, maxBuffer: 128 * 1024});
    assert.equal(Boolean(result.error), false, "The isolated child must finish without a parent transport error");
    assert.equal(result.signal, null, "The isolated child must finish without a signal");
    assert.equal(result.stderr.length, 0, "The child must not emit unstructured stderr");
    let report;
    try { report = JSON.parse(result.stdout); } catch { assert.fail("The child must emit one structured report"); }
    assert.deepEqual(Object.keys(report).sort(), ["schemaVersion", "case", "status", "code", "checks", "guard"].sort());
    assert.equal(report.schemaVersion, "sodc-stripe-loading-test/v1"); assert.equal(report.case, selected);
    assert.equal(report.status, "PASS"); assert.equal(report.code, null); assert.equal(result.status, 0);
    assert.deepEqual(Object.keys(report.guard).sort(), [...counts].sort());
    for (const name of counts) assert.ok(Number.isSafeInteger(report.guard[name]) && report.guard[name] >= 0 && report.guard[name] < 100);
    assert.deepEqual(Object.keys(report.checks).sort(), ["guardInstalled", "guardCountsExpected", ...expectedChecks[selected]].sort());
    assert.ok(Object.values(report.checks).every(value => value === true));
    if (selected === "guards") assert.ok(Object.values(report.guard).every(value => value > 0));
    else assert.ok(Object.values(report.guard).every(value => value === 0));
  } finally { rmSync(temporary, {recursive: true, force: true}); }
}

for (const selected of Object.keys(expectedChecks)) test(`production Stripe loading: ${selected}`, () => runCase(selected));
