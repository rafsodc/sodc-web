import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpsError } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { createDirectoryTiming, type DirectoryTimingPath, type DirectoryTimingRecord, type DirectoryTimingStage } from "../../directoryTiming";

const stageNames = ["authorization", "access", "rateLimit", "populationRead", "inheritanceRead", "mergeProjection", "authVerification", "sectionRead", "callerGroupsRead", "callerStatusRead"];
function fixture(path: DirectoryTimingPath = "section-content") {
  let clock = 0;
  const records: DirectoryTimingRecord[] = [], emit = vi.fn((record: DirectoryTimingRecord) => { records.push(record); });
  const timing = createDirectoryTiming(path, { now: () => clock, emit });
  return { timing, records, emit, at: (value: number) => { clock = value; } };
}
beforeEach(() => { vi.mocked(logger.info).mockReset(); });

describe("fixed directory timing schema", () => {
  it("keeps unvisited fields unknown and refresh/member surfaces explicit", () => {
    const current = fixture(); current.at(12); current.timing.finish();
    expect(current.records).toEqual([{ schema: "directory.handler.timing", message: "directory.handler.timing", path: "section-content", surface: "unresolved", outcome: "error", errorCode: null,
      totalMs: 12, stages: Object.fromEntries(stageNames.map(name => [name, null])), candidateCount: null, returnedCount: null,
      authBatchAttempts: 0, authBatchSuccesses: 0, authBatchMaxDurationMs: null }]);
    const refresh = fixture("members-refresh"); refresh.timing.outcome("success"); refresh.timing.finish();
    expect(refresh.records[0]).toMatchObject({ path: "members-refresh", surface: "members", outcome: "success" });
    const members = fixture(); members.timing.members(); members.timing.finish(); expect(members.records[0].surface).toBe("members");
  });
  it("measures asynchronous and synchronous work once and preserves result identity", async () => {
    const current = fixture(), value = { returned: "same object" };
    const asyncAction = vi.fn(async () => { current.at(5); return value; });
    const syncAction = vi.fn(() => { current.at(8); return value; });
    expect(await current.timing.measure("authorization", asyncAction)).toBe(value);
    expect(current.timing.measureSync("mergeProjection", syncAction)).toBe(value);
    current.at(10); current.timing.candidates(3); current.timing.returned(2); current.timing.outcome("success"); current.timing.finish();
    expect(asyncAction).toHaveBeenCalledOnce(); expect(syncAction).toHaveBeenCalledOnce();
    expect(current.records[0]).toMatchObject({ totalMs: 10, candidateCount: 3, returnedCount: 2, stages: { authorization: 5, mergeProjection: 3 } });
  });
  it("accumulates repeated stages and allows overlap without summing a false total", () => {
    const current = fixture(), stopAuthorization = current.timing.start("authorization");
    current.at(2); const stopAccess = current.timing.start("access");
    current.at(5); stopAuthorization(); current.at(8); stopAccess(); stopAccess();
    const second = current.timing.start("authorization"); current.at(10); second(); current.timing.finish();
    expect(current.records[0]).toMatchObject({ totalMs: 10, stages: { authorization: 7, access: 6 } });
  });
  it("attempts emission once even when a sink throws and leaves later methods inert", () => {
    let attempts = 0;
    const timing = createDirectoryTiming("members-refresh", { now: () => 1, emit: () => { attempts++; throw new Error("sink failure"); } });
    expect(() => { timing.finish(); timing.finish(); timing.candidates(4); timing.returned(3); timing.outcome("success"); timing.start("access")(); timing.finish(); }).not.toThrow();
    expect(attempts).toBe(1);
  });
  it("a stage completing after finish cannot change the emitted snapshot or emit again", () => {
    const current = fixture(), stop = current.timing.start("populationRead");
    current.at(5); current.timing.finish();
    const snapshot = JSON.stringify(current.records[0]);
    expect(current.records[0].stages.populationRead).toBeNull();
    current.at(12); stop(); current.timing.finish();
    expect(current.emit).toHaveBeenCalledOnce(); expect(current.records).toHaveLength(1);
    expect(JSON.stringify(current.records[0])).toBe(snapshot);
  });
  it("uses the default constant logger message without adding custom fields", () => {
    const timing = createDirectoryTiming("members-refresh"); timing.outcome("success"); timing.finish(); timing.finish();
    expect(logger.info).toHaveBeenCalledOnce();
    const [message, record] = vi.mocked(logger.info).mock.calls[0];
    expect(message).toBe("directory.handler.timing");
    expect(record).toMatchObject({ schema: "directory.handler.timing", message: "directory.handler.timing", surface: "members" });
    expect(Object.keys(record as object).sort()).toEqual(["schema", "message", "path", "surface", "outcome", "errorCode", "totalMs", "stages", "candidateCount", "returnedCount", "authBatchAttempts", "authBatchSuccesses", "authBatchMaxDurationMs"].sort());
  });
  it("explicit suppression emits no record, without changing measured work", async () => {
    const current = fixture(); current.timing.suppress();
    const action = vi.fn(async () => "completed");
    expect(await current.timing.measure("access", action)).toBe("completed"); current.timing.finish(); current.timing.finish();
    expect(action).toHaveBeenCalledOnce(); expect(current.emit).not.toHaveBeenCalled();
  });
});

describe("batch observations", () => {
  it("records two batches and only one surrounding verification interval", async () => {
    const current = fixture(); current.timing.candidates(101);
    await current.timing.measure("authVerification", async () => {
      await current.timing.authBatch(100, async () => { current.at(10); return 100; });
      await current.timing.authBatch(1, async () => { current.at(15); return 1; });
    });
    current.timing.returned(101); current.timing.outcome("success"); current.timing.finish();
    expect(current.records[0]).toMatchObject({ totalMs: 15, stages: { authVerification: 15 }, candidateCount: 101, returnedCount: 101,
      authBatchAttempts: 2, authBatchSuccesses: 2, authBatchMaxDurationMs: 10 });
  });
  it("counts a failed batch attempt and its duration without inventing a successful return count", async () => {
    const current = fixture(), original = new Error("PRIVATE_ERROR_MESSAGE");
    const action = vi.fn(async () => { current.at(7); throw original; });
    await expect(current.timing.authBatch(100, action)).rejects.toBe(original);
    current.timing.outcome("error", original); current.timing.finish();
    expect(action).toHaveBeenCalledOnce(); expect(current.records[0]).toMatchObject({ authBatchAttempts: 1, authBatchSuccesses: 0, authBatchMaxDurationMs: 7, returnedCount: null, errorCode: null });
    expect(current.records[0].stages.authVerification).toBeNull();
  });
});

describe("error redaction and operation preservation", () => {
  it("preserves original asynchronous and synchronous errors, with stage time even on failure", async () => {
    const current = fixture(), original = new Error("PRIVATE_ERROR_MESSAGE");
    await expect(current.timing.measure("access", async () => { current.at(4); throw original; })).rejects.toBe(original);
    expect(() => current.timing.measureSync("mergeProjection", () => { current.at(9); throw original; })).toThrow(original);
    current.timing.outcome("content-error", original); current.timing.finish();
    expect(current.records[0]).toMatchObject({ stages: { access: 4, mergeProjection: 5 }, outcome: "content-error", errorCode: null });
    expect(JSON.stringify(current.records)).not.toContain("PRIVATE_ERROR_MESSAGE");
  });
  it("reads only one allowlisted HttpsError code and never message/details/toJSON", () => {
    const current = fixture(), original = new HttpsError("permission-denied", "PRIVATE_MESSAGE", { secret: "PRIVATE_DETAILS" });
    let reads = 0;
    Object.defineProperty(original, "code", { get: () => ++reads === 1 ? "permission-denied" : "PRIVATE_SECOND_CODE" });
    for (const key of ["message", "details", "toJSON"]) Object.defineProperty(original, key, { get: () => { throw new Error(`PRIVATE_${key}`); } });
    current.timing.outcome("denied", original); current.timing.finish();
    expect(reads).toBe(1); expect(current.records[0].errorCode).toBe("permission-denied");
    expect(JSON.stringify(current.records)).not.toContain("PRIVATE_");
  });
  it.each(["cancelled", "invalid-argument", "not-found", "resource-exhausted", "internal", "unauthenticated"] as const)("allows the fixed real HttpsError code %s", code => {
    const current = fixture(); current.timing.outcome("error", new HttpsError(code, "PRIVATE_MESSAGE")); current.timing.finish();
    expect(current.records[0].errorCode).toBe(code);
  });
  it("does not trust a code-shaped ordinary object or an unknown HttpsError code", () => {
    const fake = fixture(); fake.timing.outcome("error", { code: "permission-denied", message: "PRIVATE_MESSAGE" }); fake.timing.finish(); expect(fake.records[0].errorCode).toBeNull();
    const unknown = fixture(), error = new HttpsError("internal", "PRIVATE_MESSAGE"); Object.defineProperty(error, "code", { value: "PRIVATE_CODE" });
    unknown.timing.outcome("error", error); unknown.timing.finish(); expect(unknown.records[0].errorCode).toBeNull();
    const throwing = fixture(); Object.defineProperty(error, "code", { get: () => { throw new Error("PRIVATE_GETTER"); } });
    expect(() => { throwing.timing.outcome("error", error); throwing.timing.finish(); }).not.toThrow(); expect(throwing.records[0].errorCode).toBeNull();
  });
  it("a success outcome clears an earlier fixed error classification", () => {
    const current = fixture(); current.timing.outcome("error", new HttpsError("internal", "PRIVATE")); current.timing.outcome("success"); current.timing.finish();
    expect(current.records[0]).toMatchObject({ outcome: "success", errorCode: null });
  });
});

describe("invalid diagnostics never change handler work", () => {
  it.each([NaN, Infinity, -Infinity, -1])("suppresses a clock returning %s", async invalid => {
    const emit = vi.fn(), timing = createDirectoryTiming("members-refresh", { now: () => invalid, emit }), action = vi.fn(async () => "same result");
    expect(await timing.measure("access", action)).toBe("same result"); timing.finish(); expect(action).toHaveBeenCalledOnce(); expect(emit).not.toHaveBeenCalled();
  });
  it("suppresses a throwing or backwards clock without replacing an original failure", async () => {
    const original = new Error("original"), emit = vi.fn(); let calls = 0;
    const timing = createDirectoryTiming("members-refresh", { now: () => { if (calls++ > 1) throw new Error("clock"); return calls; }, emit });
    await expect(timing.measure("access", async () => { throw original; })).rejects.toBe(original); expect(() => timing.finish()).not.toThrow(); expect(emit).not.toHaveBeenCalled();
    const backwards = fixture(); backwards.at(5); const stop = backwards.timing.start("access"); backwards.at(4); stop(); backwards.timing.finish(); expect(backwards.emit).not.toHaveBeenCalled();
  });
  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects unsafe count %s without exposing it", count => {
    for (const setter of ["candidates", "returned"] as const) {
      const current = fixture(); current.timing[setter](count); expect(current.timing.measureSync("mergeProjection", () => 3)).toBe(3);
      current.timing.finish(); expect(current.emit).not.toHaveBeenCalled();
    }
  });
  it("accepts zero and safe integer counts without inventing them for unvisited fields", () => {
    const current = fixture(); current.timing.candidates(0); current.timing.returned(0); current.timing.finish();
    expect(current.records[0]).toMatchObject({ candidateCount: 0, returnedCount: 0 });
  });
  it.each([0, 101, -1, NaN, 1.5])("invalid batch size %s still calls the action exactly once", async size => {
    const current = fixture(), action = vi.fn(async () => "same");
    expect(await current.timing.authBatch(size, action)).toBe("same"); current.timing.finish(); expect(action).toHaveBeenCalledOnce(); expect(current.emit).not.toHaveBeenCalled();
  });
  it("runtime strings cannot add an arbitrary stage, path or outcome to logs", async () => {
    const stage = fixture(); expect(await stage.timing.measure("PRIVATE_STAGE" as DirectoryTimingStage, async () => "same")).toBe("same"); stage.timing.finish(); expect(stage.emit).not.toHaveBeenCalled();
    const emit = vi.fn(), invalidPath = createDirectoryTiming("PRIVATE_PATH" as DirectoryTimingPath, { emit }); invalidPath.finish(); expect(emit).not.toHaveBeenCalled();
    const outcome = fixture(); outcome.timing.outcome("PRIVATE_OUTCOME" as never); outcome.timing.finish(); expect(outcome.emit).not.toHaveBeenCalled();
  });
  it("request-local instances stay independent when completions overlap", async () => {
    const first = fixture(), second = fixture("members-refresh"); let release: (() => void) | undefined;
    const pending = first.timing.measure("populationRead", () => new Promise<void>(resolve => { release = resolve; }));
    second.at(4); second.timing.candidates(8); second.timing.returned(7); second.timing.outcome("success"); second.timing.finish();
    first.at(9); release!(); await pending; first.timing.members(); first.timing.candidates(3); first.timing.outcome("content-error"); first.timing.finish();
    expect(first.records[0]).toMatchObject({ path: "section-content", totalMs: 9, candidateCount: 3, returnedCount: null, stages: { populationRead: 9 } });
    expect(second.records[0]).toMatchObject({ path: "members-refresh", totalMs: 4, candidateCount: 8, returnedCount: 7, stages: { populationRead: null } });
  });
});
