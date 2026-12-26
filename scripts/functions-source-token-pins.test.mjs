import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPinnedCli } from "./functions-config-guard.mjs";
import { bytesDigest } from "./functions-config-guard-lib.mjs";

const dependencies = ["lib/deploy/functions/release/sourceTokenScraper.js", "lib/deploy/functions/release/executor.js",
  "lib/throttler/throttler.js", "lib/experiments.js", "lib/throttler/queue.js", "lib/operation-poller.js"];
const temporary = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(folder => rm(folder, {recursive: true, force: true}))); });

it.each(dependencies)("requires the reviewed %s dependency in the actual deployment policy", async name => {
  const policy = JSON.parse(await readFile(new URL("../config/functions-config-guard.json", import.meta.url), "utf8"));
  expect(policy.firebaseToolsModules[name]).toMatch(/^[a-f0-9]{64}$/);
});

it.each(dependencies)("blocks changed %s before loading any vendor module", async name => {
  const policy = JSON.parse(await readFile(new URL("../config/functions-config-guard.json", import.meta.url), "utf8"));
  const root = await mkdtemp(path.join(tmpdir(), "source-token-pins-")); temporary.push(root);
  const entrypoint = path.join(root, "lib/bin/firebase.js"), bytes = "throw Error('UNREVIEWED_VENDOR_EXECUTED');\n";
  await mkdir(path.dirname(entrypoint), {recursive: true}); await writeFile(entrypoint, bytes);
  await writeFile(path.join(root, "package.json"), JSON.stringify({name: "firebase-tools", version: policy.firebaseToolsVersion}));
  const modules = {};
  for (const module of Object.keys(policy.firebaseToolsModules)) {
    const file = path.join(root, module); await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, bytes); modules[module] = bytesDigest(bytes);
  }
  await writeFile(path.join(root, name), bytes + "// changed\n");
  expect(() => loadPinnedCli({...policy, firebaseToolsEntrypointSha256: bytesDigest(bytes), firebaseToolsModules: modules}, entrypoint))
    .toThrow("unsupported-firebase-cli-semantics");
});
