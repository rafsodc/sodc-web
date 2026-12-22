import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import observer from "./functions-deploy-observer-lib.cjs";
import { hashDirectory, loadPinnedCli, reviewedSourceFingerprint } from "./functions-config-guard.mjs";
import { GUARD_SCHEMA, GuardError, bytesDigest, digest, requireGuard, verifyGuardReceipt } from "./functions-config-guard-lib.mjs";
import { DEPLOYMENT_ENVIRONMENTS } from "./deploy-environment-lib.mjs";
import { sanitizeProcessDiagnostics, unavailableProcessDiagnostics } from "./functions-deploy-diagnostics.mjs";

export const COMPLETION_SCHEMA = "sodc-functions-deployment-completion/v1";
export function completionPath(root, environment) {
  requireGuard(Object.hasOwn(DEPLOYMENT_ENVIRONMENTS, environment), "unsupported-completion-environment");
  return path.join(root, ".firebase/functions-deployment-completion", `${environment}.json`);
}
const guardFile = (root, environment) => path.join(root, ".firebase/functions-config-guard", `${environment}.json`);
async function json(file) { return JSON.parse(await readFile(file, "utf8")); }
const inventory = receipt => [...receipt.baseline.functions.map(({name}) => ({id: name, kind: "existing"})),
  ...(receipt.outcome?.endpointCreations ?? []).map(({name}) => ({id: name, kind: "create"}))].sort((a, b) => a.id.localeCompare(b.id));

/** Sanitized scope only: no environment values, secret bindings, tokens or SDK objects. */
export async function deploymentContext(root, environment, receipt, cli) {
  const saved = await json(guardFile(root, environment));
  verifyGuardReceipt(saved, receipt);
  const configBytes = await readFile(path.join(root, "config/deployment-check.json"));
  requireGuard(bytesDigest(configBytes) === receipt.binding.inputs["config/deployment-check.json"], "audit-config-changed-before-functions-command");
  const { region } = JSON.parse(configBytes);
  const context = { schemaVersion: "sodc-functions-deploy-context/v1", attemptId: randomBytes(16).toString("hex"),
    bindingSha256: digest(receipt.binding), guardSha256: digest(saved), projectId: receipt.binding.projectId, region,
    cliExecutable: cli.executable,
    endpoints: inventory(receipt) };
  try { observer.validateContext(context); } catch { throw new GuardError("invalid-functions-completion-scope"); }
  requireGuard(context.projectId === DEPLOYMENT_ENVIRONMENTS[environment].projectId, "completion-project-mismatch");
  return context;
}

/** Replaces the latest attempt before dispatch; a failed attempt cannot retain an old PASS. */
export async function writeCompletion(root, environment, record) {
  const output = completionPath(root, environment);
  await mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
  const temporary = `${output}.${randomBytes(16).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, output);
  } finally { await rm(temporary, { force: true }); }
}

export function assertDeploymentCompleted(result, context) {
  requireGuard(result && !result.error && !result.signal && result.status === 0, "functions-command-failed");
  let witness;
  try { witness = result.completion?.witness; observer.validateWitness(witness, context); }
  catch { throw new GuardError("functions-completion-unconfirmed"); }
  requireGuard(witness.status !== "PARTIAL", "functions-deployment-partial");
  requireGuard(witness.status === "COMPLETE" && result.completion?.terminalSuccess === true && result.completion?.code === null,
    "functions-completion-unconfirmed");
  return witness;
}

export function completionObservation(result, context) {
  const observation = { diagnostics: sanitizeProcessDiagnostics(result?.completion?.diagnostics) ?? unavailableProcessDiagnostics() };
  if (typeof result?.completion?.terminalSuccess === "boolean") observation.terminalSuccess = result.completion.terminalSuccess;
  // Each channel is observed independently. Invalid witness evidence must not
  // overwrite what the terminal parser actually saw, nor become a PASS.
  try { observation.witness = observer.validateWitness(result?.completion?.witness, context); }
  catch { /* The process diagnostics retain the fixed witness rejection category. */ }
  return observation;
}

/** Local artifact fence only; this is not a fresh cloud-state or preservation audit. */
export async function verifyCompletionInputs(root, receipt, { cliLoader = loadPinnedCli } = {}) {
  const binding = receipt.binding;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  requireGuard(process.versions.node.split(".")[0] === "24" && git("rev-parse", "HEAD") === binding.gitSha &&
    git("rev-parse", "HEAD^{tree}") === binding.tree && !git("status", "--porcelain", "--untracked-files=all"), "completion-source-changed");
  requireGuard(await reviewedSourceFingerprint(root) === binding.trackedSourceSha256, "completion-source-changed");
  for (const [name, expected] of Object.entries(binding.inputs)) {
    const file = path.join(root, name);
    requireGuard((existsSync(file) ? bytesDigest(await readFile(file)) : null) === expected, "completion-input-changed");
  }
  requireGuard(await hashDirectory(path.join(root, "functions/lib")) === binding.buildSha256, "completion-build-changed");
  const cli = cliLoader(await json(path.join(root, "config/functions-config-guard.json")));
  requireGuard(digest(cli.identity) === digest(binding.cli), "completion-cli-changed");
  const sdkRoot = path.join(root, "functions/node_modules/firebase-functions");
  const sdkBytes = await readFile(path.join(sdkRoot, "package.json"));
  const sdk = JSON.parse(sdkBytes);
  const binary = path.resolve(sdkRoot, sdk.bin?.["firebase-functions"] ?? "missing");
  requireGuard(binary.startsWith(`${sdkRoot}${path.sep}`) && sdk.version === binding.sdk.version &&
    bytesDigest(sdkBytes) === binding.sdk.packageSha256 && bytesDigest(await readFile(binary)) === binding.sdk.binarySha256,
  "completion-sdk-changed");
}

/** Full-stack Hosting resumption requires the successful attempt, including existing-only releases. */
export async function verifyFunctionsCompletionBeforeHosting(root, environment, { verifyInputs = verifyCompletionInputs } = {}) {
  try {
    const [receipt, proof] = await Promise.all([json(guardFile(root, environment)), json(completionPath(root, environment))]);
    requireGuard(receipt.schemaVersion === GUARD_SCHEMA && receipt.status === "PASS" && receipt.binding?.environment === environment &&
      receipt.binding.projectId === DEPLOYMENT_ENVIRONMENTS[environment].projectId, "invalid-guard-for-functions-completion");
    requireGuard(proof.schemaVersion === COMPLETION_SCHEMA && proof.status === "PASS" && proof.environment === environment &&
      proof.context?.bindingSha256 === digest(receipt.binding) && proof.context.guardSha256 === digest(receipt),
    "missing-or-stale-functions-completion");
    observer.validateContext(proof.context);
    requireGuard(proof.context.projectId === receipt.binding.projectId && digest(proof.context.endpoints) === digest(inventory(receipt)),
      "completion-project-or-inventory-mismatch");
    const audit = await json(path.join(root, "config/deployment-check.json"));
    requireGuard(proof.context.region === audit.region && proof.context.cliExecutable === receipt.binding.cli.executable,
      "completion-region-or-cli-mismatch");
    assertDeploymentCompleted({ status: 0, completion: { witness: proof.witness, terminalSuccess: proof.terminalSuccess, code: null } }, proof.context);
    await verifyInputs(root, receipt);
    const [latestReceipt, latestProof] = await Promise.all([json(guardFile(root, environment)), json(completionPath(root, environment))]);
    requireGuard(digest(latestReceipt) === digest(receipt) && digest(latestProof) === digest(proof), "functions-completion-changed-during-check");
    return { status: "PASS", expectedEndpoints: proof.context.endpoints.length, providerWrites: false, liveStateChecked: false };
  } catch (error) {
    if (error instanceof GuardError) throw error;
    throw new GuardError("missing-or-invalid-functions-completion");
  }
}
