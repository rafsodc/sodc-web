import { describe, expect, it, vi } from "vitest";
import { PROCESS_DIAGNOSTICS_SCHEMA, STDOUT_LIMIT, WITNESS_LIMIT, sanitizeProcessDiagnostics, unavailableProcessDiagnostics } from "./functions-deploy-diagnostics.mjs";

const observed = () => ({schemaVersion: PROCESS_DIAGNOSTICS_SCHEMA, childState: "EXIT_ZERO", terminalState: "SUCCESS", witnessState: "COMPLETE",
  transportCode: null, outputReadFailed: false, stdoutBytesCapped: 32, witnessBytesCapped: 500, stderrObserved: false});

describe("persisted Functions process diagnostics", () => {
  it("copies only validated data and distinguishes unavailable observations from empty output", () => {
    const value = observed(), copy = sanitizeProcessDiagnostics(value);
    expect(copy).toEqual(value); expect(copy).not.toBe(value);
    value.terminalState = "INVALID"; expect(copy.terminalState).toBe("SUCCESS");
    expect(sanitizeProcessDiagnostics(unavailableProcessDiagnostics())).toEqual({schemaVersion: PROCESS_DIAGNOSTICS_SCHEMA,
      childState: "UNAVAILABLE", terminalState: "UNAVAILABLE", witnessState: "UNAVAILABLE", transportCode: null,
      outputReadFailed: null, stdoutBytesCapped: null, witnessBytesCapped: null, stderrObserved: null});
    expect(sanitizeProcessDiagnostics(unavailableProcessDiagnostics("NOT_STARTED"))?.childState).toBe("NOT_STARTED");
  });
  it.each([
    ["schemaVersion", "PRIVATE_SCHEMA"], ["childState", "PRIVATE_CHILD"], ["terminalState", "PRIVATE_TERMINAL"],
    ["witnessState", "PRIVATE_WITNESS"], ["transportCode", "PRIVATE_ERROR"], ["outputReadFailed", "PRIVATE_ERROR"],
    ["stderrObserved", "PRIVATE_OUTPUT"], ["stdoutBytesCapped", -1], ["stdoutBytesCapped", 1.5],
    ["stdoutBytesCapped", STDOUT_LIMIT + 2], ["witnessBytesCapped", WITNESS_LIMIT + 2],
    ["witnessBytesCapped", Number.MAX_SAFE_INTEGER + 1], ["witnessBytesCapped", Infinity], ["stdoutBytesCapped", "32"],
  ])("rejects invalid %s without retaining the value", (field, value) => {
    expect(sanitizeProcessDiagnostics({...observed(), [field]: value})).toBeUndefined();
  });
  it("accepts saturated counters, never arbitrary output lengths", () => {
    const value = {...observed(), stdoutBytesCapped: STDOUT_LIMIT + 1, witnessBytesCapped: WITNESS_LIMIT + 1};
    expect(sanitizeProcessDiagnostics(value)).toEqual(value);
  });
  it.each([null, undefined, [], new Error("PRIVATE_ERROR"), "PRIVATE_VALUE"])("does not serialize a non-record diagnostic value", value => {
    expect(sanitizeProcessDiagnostics(value)).toBeUndefined();
  });
  it("rejects extra, missing, symbolic and inherited fields", () => {
    expect(sanitizeProcessDiagnostics({...observed(), stderr: "PRIVATE_STDERR"})).toBeUndefined();
    const missing = observed(); delete missing.outputReadFailed;
    expect(sanitizeProcessDiagnostics(missing)).toBeUndefined();
    expect(sanitizeProcessDiagnostics({...observed(), [Symbol("PRIVATE_FIELD")]: "PRIVATE_CONTENT"})).toBeUndefined();
    expect(sanitizeProcessDiagnostics(Object.assign(Object.create({raw: "PRIVATE_CONTENT"}), observed()))).toBeUndefined();
  });
  it("does not invoke diagnostic getters and refuses failed object inspection", () => {
    const getter = vi.fn(() => {throw new Error("PRIVATE_GETTER");}), value = observed();
    Object.defineProperty(value, "transportCode", {get: getter});
    expect(sanitizeProcessDiagnostics(value)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
    const proxy = new Proxy({}, {getPrototypeOf() {throw new Error("PRIVATE_INSPECTION");}});
    expect(sanitizeProcessDiagnostics(proxy)).toBeUndefined();
  });
});
