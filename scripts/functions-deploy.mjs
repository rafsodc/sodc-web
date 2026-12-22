#!/usr/bin/env node
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { verifyAuthorizationMigration } from "./check-authorization-migration.mjs";
import { parseDeploymentEnvironment, verifyPreflightAttestation } from "./deploy-environment-lib.mjs";
import { loadPinnedCli, runFunctionsConfigGuard, verifyCreatedEndpointContracts } from "./functions-config-guard.mjs";
import { GUARD_SCHEMA, GuardError, bytesDigest, requireGuard } from "./functions-config-guard-lib.mjs";
import { assertDeploymentCompleted, completionObservation, COMPLETION_SCHEMA, deploymentContext, writeCompletion } from "./functions-deploy-completion.mjs";
import { runFunctionsDeployment } from "./functions-deploy-process.mjs";
import { unavailableProcessDiagnostics } from "./functions-deploy-diagnostics.mjs";

/** Hosting resumption must prove any reviewed creation actually completed, even
 * when the Functions command was skipped or its previous post-check failed. */
export async function verifyCreationsBeforeHosting(root, environment, {verifyCreations = verifyCreatedEndpointContracts} = {}) {
  let receipt;
  try {receipt = JSON.parse(await readFile(path.join(root, ".firebase/functions-config-guard", `${environment}.json`), "utf8"));}
  catch {throw new GuardError("missing-functions-guard-before-hosting");}
  requireGuard(receipt?.schemaVersion === GUARD_SCHEMA && receipt.status === "PASS" && receipt.binding?.environment === environment,
    "invalid-functions-guard-before-hosting");
  if (receipt.outcome?.endpointCreations?.length) {
    const proof = await verifyCreations(root, environment, receipt);
    requireGuard(proof?.status === "PASS", "created-endpoint-verification-failed");
    return proof;
  }
  return {status: "NOT_REQUIRED"};
}

/** The only supported direct Functions mutation path. A freshly checked receipt, pinned
 * executable and private snapshot of dotenv inputs are used by the same awaited command. */
export async function deployGuardedFunctions(root, environment, { guard = runFunctionsConfigGuard,
  cliLoader = loadPinnedCli, verifyPreflight = verifyPreflightAttestation, verifyMigration = verifyAuthorizationMigration,
  verifyCreations = verifyCreatedEndpointContracts,
  execute = runFunctionsDeployment } = {}) {
  const receipt = await guard(root, environment, { verify: true });
  await verifyPreflight(root, { environment, projectId: receipt.binding.projectId, gitSha: receipt.binding.gitSha });
  await verifyMigration(root, { projectId: receipt.binding.projectId, gitSha: receipt.binding.gitSha });
  const directory = await mkdtemp(path.join(tmpdir(), "sodc-guarded-functions-"));
  let context, startedAt, observation, dispatched = false;
  try {
    await mkdir(path.join(directory, "env"), { mode: 0o700 });
    const configuration = JSON.parse(await readFile(path.join(root, "firebase.json"), "utf8"));
    requireGuard(bytesDigest(await readFile(path.join(root, "firebase.json"))) === receipt.binding.inputs["firebase.json"],
      "config-changed-before-functions-command");
    if (receipt.binding.mode === "dotenv") {
      for (const [file, hash] of Object.entries(receipt.binding.inputs)) {
        if (!file.startsWith("functions/.env") || hash === null) continue;
        const bytes = await readFile(path.join(root, file));
        requireGuard(bytesDigest(bytes) === hash, "dotenv-changed-before-functions-command");
        await copyFile(path.join(root, file), path.join(directory, "env", path.basename(file)));
        requireGuard(bytesDigest(await readFile(path.join(directory, "env", path.basename(file)))) === hash,
          "dotenv-snapshot-does-not-match");
      }
    }
    // No tracked placeholder is removed or rewritten. configDir is a supported pinned-CLI
    // setting; it freezes the checked inputs, or remains empty for reviewed preservation.
    const functions = configuration.functions.map((entry) => {
      const copy = { ...entry, source: path.join(root, entry.source), configDir: path.join(directory, "env") };
      // The full preflight already built and hash-bound this artifact. Rebuilding after
      // the final guard would reopen the discovery/packaging race this runner closes.
      delete copy.predeploy;
      return copy;
    });
    const file = path.join(directory, "firebase.json");
    await writeFile(file, `${JSON.stringify({ functions })}\n`, { mode: 0o600 });
    const firebaseRc = await readFile(path.join(root, ".firebaserc"));
    requireGuard(bytesDigest(firebaseRc) === receipt.binding.inputs[".firebaserc"], "alias-changed-before-functions-command");
    await writeFile(path.join(directory, ".firebaserc"), firebaseRc, { mode: 0o600 });
    const policy = JSON.parse(await readFile(path.join(root, "config/functions-config-guard.json"), "utf8"));
    const cli = cliLoader(policy);
    requireGuard(JSON.stringify(cli.identity) === JSON.stringify(receipt.binding.cli), "cli-changed-before-functions-command");
    requireGuard(typeof receipt.assertUnchanged === "function", "missing-final-input-check");
    const hasCreations = receipt.outcome?.endpointCreations?.length > 0;
    const creationProofPath = path.join(root, ".firebase/functions-config-guard", `${environment}-creation-verification.json`);
    // This file describes the latest attempt; a failed attempt must not leave an
    // older PASS proof that could be mistaken for verification of this release.
    if (hasCreations) await rm(creationProofPath, {force: true});
    context = await deploymentContext(root, environment, receipt, cli);
    const contextPath = path.join(directory, "completion-context.json");
    await writeFile(contextPath, `${JSON.stringify(context)}\n`, {mode: 0o600, flag: "wx"});
    startedAt = new Date().toISOString();
    await writeCompletion(root, environment, {schemaVersion: COMPLETION_SCHEMA, status: "IN_PROGRESS", environment, context, startedAt});
    await receipt.assertUnchanged();
    dispatched = true;
    const result = await execute(cli.executable, ["deploy", "--only", "functions", "--project", environment,
      "--config", file, "--non-interactive", "--json"], { root, context, contextPath });
    observation = completionObservation(result, context);
    const witness = assertDeploymentCompleted(result, context);
    if (hasCreations) {
      // The enclosing full release must stop before Hosting if provider creation
      // did not produce exactly the reviewed contract and preserve existing ones.
      const proof = await verifyCreations(root, environment, receipt);
      requireGuard(proof?.status === "PASS", "created-endpoint-verification-failed");
      await mkdir(path.dirname(creationProofPath), {recursive: true, mode: 0o700});
      await writeFile(creationProofPath, `${JSON.stringify(proof, null, 2)}\n`, {mode: 0o600});
    }
    await receipt.assertUnchanged();
    await writeCompletion(root, environment, {schemaVersion: COMPLETION_SCHEMA, status: "PASS", environment, context, startedAt,
      completedAt: new Date().toISOString(), terminalSuccess: true, witness, diagnostics: observation.diagnostics});
    return result;
  } catch (error) {
    if (context) {
      // A best-effort failure record never replaces the original failure. The
      // previously written IN_PROGRESS already prevents reuse of an old PASS.
      const status = error instanceof GuardError && error.code === "functions-deployment-partial" ? "PARTIAL"
        : dispatched ? "UNCONFIRMED" : "BLOCKED";
      const recordedObservation = observation ?? { diagnostics: unavailableProcessDiagnostics(dispatched ? "UNAVAILABLE" : "NOT_STARTED") };
      try { await writeCompletion(root, environment, {schemaVersion: COMPLETION_SCHEMA, status, environment, context, startedAt,
        completedAt: new Date().toISOString(), ...recordedObservation}); } catch { /* Leave the non-PASS attempt in place. */ }
    }
    if (error instanceof GuardError) throw error;
    throw new GuardError("guarded-functions-command-failed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const { environment, fromStage } = parseDeploymentEnvironment(process.argv.slice(2));
    requireGuard(!fromStage, "direct-functions-command-does-not-accept-resume");
    console.log(`Deploying reviewed Functions to ${environment}; awaiting complete CLI outcomes.`);
    await deployGuardedFunctions(root, environment);
    console.log("Functions CLI completion confirmed. Provider audit and runtime acceptance remain separate.");
  })().catch((error) => {
    console.error(error instanceof GuardError ? error.message : "Functions deployment blocked: invalid-input.");
    process.exitCode = 1;
  });
}
