export const PROCESS_DIAGNOSTICS_SCHEMA = "sodc-functions-process-diagnostics/v1";
export const STDOUT_LIMIT = 1024 * 1024;
export const WITNESS_LIMIT = 512 * 1024;

const childStates = new Set(["NOT_STARTED", "START_FAILED", "EXIT_ZERO", "EXIT_NONZERO", "SIGNALED", "UNAVAILABLE"]);
const terminalStates = new Set(["SUCCESS", "MISSING", "INVALID", "OVERFLOW", "UNAVAILABLE"]);
const witnessStates = new Set(["COMPLETE", "PARTIAL", "REJECTED", "INTERRUPTED", "MISSING", "FRAMING_INVALID", "INVALID", "OVERFLOW", "UNAVAILABLE"]);
const transportCodes = new Set([null, "functions-process-context-invalid", "functions-process-start-failed",
  "functions-process-stdout-overflow", "functions-process-witness-overflow", "functions-process-output-read-failed",
  "functions-process-exit-failed", "functions-terminal-result-invalid", "functions-witness-missing",
  "functions-witness-framing-invalid", "functions-witness-invalid"]);
const fields = ["schemaVersion", "childState", "terminalState", "witnessState", "transportCode", "outputReadFailed",
  "stdoutBytesCapped", "witnessBytesCapped", "stderrObserved"];
const unknownOrBoolean = value => value === null || typeof value === "boolean";
const boundedCount = (value, limit) => value === null || (Number.isSafeInteger(value) && value >= 0 && value <= limit + 1);

/** Unknown means no observation, not an inferred clean exit or empty stream. */
export function unavailableProcessDiagnostics(childState = "UNAVAILABLE") {
  return {schemaVersion: PROCESS_DIAGNOSTICS_SCHEMA, childState: childState === "NOT_STARTED" ? "NOT_STARTED" : "UNAVAILABLE",
    terminalState: "UNAVAILABLE", witnessState: "UNAVAILABLE", transportCode: null, outputReadFailed: null,
    stdoutBytesCapped: null, witnessBytesCapped: null, stderrObserved: null};
}

/** Copy only fixed data fields. Never serialize errors, accessors or extra output. */
export function sanitizeProcessDiagnostics(value) {
  try {
    if (!value || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return undefined;
    const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
    if (keys.length !== fields.length || fields.some(key => !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key], "value"))) return undefined;
    const result = Object.fromEntries(fields.map(key => [key, descriptors[key].value]));
    if (result.schemaVersion !== PROCESS_DIAGNOSTICS_SCHEMA || !childStates.has(result.childState) ||
      !terminalStates.has(result.terminalState) || !witnessStates.has(result.witnessState) || !transportCodes.has(result.transportCode) ||
      !unknownOrBoolean(result.outputReadFailed) || !unknownOrBoolean(result.stderrObserved) ||
      !boundedCount(result.stdoutBytesCapped, STDOUT_LIMIT) || !boundedCount(result.witnessBytesCapped, WITNESS_LIMIT)) return undefined;
    return result;
  } catch { return undefined; }
}
