import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import observer from "./functions-deploy-observer-lib.cjs";

const STDOUT_LIMIT = 1024 * 1024;
const WITNESS_LIMIT = 512 * 1024;
const defaultObserver = fileURLToPath(new URL("./functions-deploy-observer.cjs", import.meta.url));

function boundedText(limit) {
  const decoder = new StringDecoder("utf8"), pieces = [];
  let bytes = 0, overflow = false;
  return {
    push(chunk) {
      bytes += chunk.length;
      if (bytes > limit) { overflow = true; return; }
      pieces.push(decoder.write(chunk));
    },
    end() { return overflow ? null : pieces.join("") + decoder.end(); },
    get overflow() { return overflow; },
  };
}

function terminalSuccess(text) {
  if (text === null) return false;
  try {
    const value = JSON.parse(text);
    // The pinned CLI writes these two literal fields. This also excludes duplicate
    // JSON members, which JSON.parse alone would silently collapse.
    const shape = /^\s*\{\s*"status"\s*:\s*"success"\s*,\s*"result"\s*:\s*\{\s*\}\s*\}\s*$/.test(text) ||
      /^\s*\{\s*"result"\s*:\s*\{\s*\}\s*,\s*"status"\s*:\s*"success"\s*\}\s*$/.test(text);
    return shape && value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).sort().join(",") === "result,status" && value.status === "success" &&
      value.result !== null && typeof value.result === "object" && !Array.isArray(value.result) && Object.keys(value.result).length === 0;
  } catch { return false; }
}

function parseWitness(text, context) {
  if (text === null) return { code: "functions-process-witness-overflow" };
  if (text.length === 0) return { code: "functions-witness-missing" };
  const lines = text.split("\n");
  if (lines.length !== 2 || lines[1] !== "" || !lines[0].trim()) return { code: "functions-witness-framing-invalid" };
  try { return { code: null, witness: observer.validateWitness(JSON.parse(lines[0]), context) }; }
  catch { return { code: "functions-witness-invalid" }; }
}

/** One child only. Raw CLI output and errors never escape this boundary. */
export async function runFunctionsDeployment(executable, args, { root, context, contextPath, observerPath = defaultObserver }) {
  let checkedContext;
  try { checkedContext = observer.validateContext(context); }
  catch {
    return { status: null, signal: null, error: "functions-process-context-invalid",
      completion: { terminalSuccess: false, code: "functions-process-context-invalid" } };
  }
  return new Promise(resolve => {
    const stdout = boundedText(STDOUT_LIMIT), witness = boundedText(WITNESS_LIMIT);
    let child, spawnFailed = false, streamFailed = false;
    try {
      child = spawn(process.execPath, ["--require", observerPath, executable, ...args], {
        cwd: root, env: { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: "1", SODC_FUNCTIONS_DEPLOY_CONTEXT: contextPath },
        stdio: ["inherit", "pipe", "pipe", "pipe"],
      });
    } catch {
      resolve({ status: null, signal: null, error: "functions-process-start-failed",
        completion: { terminalSuccess: false, code: "functions-process-start-failed" } });
      return;
    }
    child.on("error", () => { spawnFailed = true; });
    child.stdout.on("data", chunk => stdout.push(chunk));
    child.stderr.on("data", () => {}); // Drain without retaining even a bounded raw error.
    child.stdio[3].on("data", chunk => witness.push(chunk));
    for (const stream of [child.stdout, child.stderr, child.stdio[3]]) stream.on("error", () => { streamFailed = true; });
    child.on("close", (status, signal) => {
      const terminal = terminalSuccess(stdout.end()), proof = parseWitness(witness.end(), checkedContext);
      const code = spawnFailed ? "functions-process-start-failed" : stdout.overflow ? "functions-process-stdout-overflow" :
        witness.overflow ? "functions-process-witness-overflow" : streamFailed ? "functions-process-output-read-failed" :
          status !== 0 || signal !== null ? "functions-process-exit-failed" : !terminal ? "functions-terminal-result-invalid" : proof.code;
      resolve({ status, signal, ...(spawnFailed ? { error: "functions-process-start-failed" } : {}),
        completion: { terminalSuccess: terminal, ...(proof.witness ? { witness: proof.witness } : {}), code } });
    });
  });
}
