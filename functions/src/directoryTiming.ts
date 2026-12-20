import { performance } from "node:perf_hooks";
import { HttpsError } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";

export type DirectoryTimingPath = "section-content" | "members-refresh";
export type DirectoryTimingStage = "authorization" | "access" | "rateLimit" | "populationRead" | "inheritanceRead" |
  "mergeProjection" | "authVerification" | "sectionRead" | "callerGroupsRead" | "callerStatusRead";
export type DirectoryTimingOutcome = "success" | "denied" | "error" | "content-error";
const stages: readonly DirectoryTimingStage[] = ["authorization", "access", "rateLimit", "populationRead", "inheritanceRead",
  "mergeProjection", "authVerification", "sectionRead", "callerGroupsRead", "callerStatusRead"];
const errorCodes = new Set(["cancelled", "unknown", "invalid-argument", "deadline-exceeded", "not-found", "already-exists",
  "permission-denied", "resource-exhausted", "failed-precondition", "aborted", "out-of-range", "unimplemented", "internal",
  "unavailable", "data-loss", "unauthenticated"]);

export interface DirectoryTimingRecord {
  schema: "directory.handler.timing";
  message: "directory.handler.timing";
  path: DirectoryTimingPath;
  surface: "unresolved" | "members";
  outcome: DirectoryTimingOutcome;
  errorCode: string | null;
  totalMs: number;
  stages: Record<DirectoryTimingStage, number | null>;
  candidateCount: number | null;
  returnedCount: number | null;
  authBatchAttempts: number;
  authBatchSuccesses: number;
  authBatchMaxDurationMs: number | null;
}

interface DirectoryTimingOptions {
  now?: () => number;
  emit?: (record: DirectoryTimingRecord) => void;
}

function safeErrorCode(error: unknown): string | null {
  try {
    if (error instanceof HttpsError) {
      const code = error.code;
      if (errorCodes.has(code)) return code;
    }
  } catch { /* A diagnostic must never inspect an arbitrary error payload. */ }
  return null;
}

/** Request-local, fixed-schema observations only. Invalid diagnostics suppress emission. */
export function createDirectoryTiming(path: DirectoryTimingPath, options: DirectoryTimingOptions = {}) {
  let suppressed = path !== "section-content" && path !== "members-refresh", finished = false;
  let now: () => number = () => performance.now();
  let emit: (record: DirectoryTimingRecord) => void = record => { logger.info("directory.handler.timing", record); };
  try {
    if (options.now !== undefined) now = options.now;
    if (options.emit !== undefined) emit = options.emit;
  } catch { suppressed = true; }
  const durations = Object.fromEntries(stages.map(stage => [stage, null])) as Record<DirectoryTimingStage, number | null>;
  let previousClock: number | null = null;
  const readClock = (): number | null => {
    try {
      const value = now();
      if (!Number.isFinite(value) || value < 0 || previousClock !== null && value < previousClock) {
        suppressed = true; return null;
      }
      previousClock = value; return value;
    } catch { suppressed = true; return null; }
  };
  const createdAt = readClock();
  let surface: DirectoryTimingRecord["surface"] = path === "members-refresh" ? "members" : "unresolved";
  let outcome: DirectoryTimingOutcome = "error", errorCode: string | null = null;
  let candidateCount: number | null = null, returnedCount: number | null = null;
  let authBatchAttempts = 0, authBatchSuccesses = 0, authBatchMaxDurationMs: number | null = null;
  const elapsed = (startedAt: number | null): number | null => {
    const endedAt = readClock();
    return startedAt === null || endedAt === null ? null : endedAt - startedAt;
  };
  const validCount = (count: number) => Number.isSafeInteger(count) && count >= 0;
  function start(stage: DirectoryTimingStage): () => void {
    if (finished) return () => {};
    if (!stages.includes(stage)) { suppressed = true; return () => {}; }
    const startedAt = readClock(); let stopped = false;
    return () => {
      if (stopped || finished) return;
      stopped = true;
      const duration = elapsed(startedAt);
      if (duration === null) return;
      const sum = (durations[stage] ?? 0) + duration;
      if (Number.isFinite(sum)) durations[stage] = sum;
      else suppressed = true;
    };
  }
  return {
    start,
    async measure<T>(stage: DirectoryTimingStage, action: () => Promise<T>): Promise<T> {
      const stop = start(stage);
      try { return await action(); } finally { stop(); }
    },
    measureSync<T>(stage: DirectoryTimingStage, action: () => T): T {
      const stop = start(stage);
      try { return action(); } finally { stop(); }
    },
    async authBatch<T>(size: number, action: () => Promise<T>): Promise<T> {
      if (!Number.isSafeInteger(size) || size < 1 || size > 100) suppressed = true;
      if (!finished) {
        if (authBatchAttempts < Number.MAX_SAFE_INTEGER) authBatchAttempts++; else suppressed = true;
      }
      const startedAt = readClock();
      try {
        const result = await action();
        if (!finished) {
          if (authBatchSuccesses < Number.MAX_SAFE_INTEGER) authBatchSuccesses++; else suppressed = true;
        }
        return result;
      } finally {
        const duration = elapsed(startedAt);
        if (!finished && duration !== null) authBatchMaxDurationMs = Math.max(authBatchMaxDurationMs ?? 0, duration);
      }
    },
    candidates(count: number): void {
      if (finished) return;
      if (validCount(count)) candidateCount = count; else suppressed = true;
    },
    returned(count: number): void {
      if (finished) return;
      if (validCount(count)) returnedCount = count; else suppressed = true;
    },
    members(): void { if (!finished) surface = "members"; },
    suppress(): void { suppressed = true; },
    outcome(next: DirectoryTimingOutcome, error?: unknown): void {
      if (finished) return;
      if (!["success", "denied", "error", "content-error"].includes(next)) { suppressed = true; return; }
      outcome = next; errorCode = next === "success" ? null : safeErrorCode(error);
    },
    finish(): void {
      if (finished) return;
      finished = true;
      if (suppressed) return;
      const totalMs = elapsed(createdAt);
      if (suppressed || totalMs === null || !Number.isFinite(totalMs)) return;
      const record: DirectoryTimingRecord = { schema: "directory.handler.timing", message: "directory.handler.timing", path,
        surface, outcome, errorCode, totalMs, stages: { ...durations }, candidateCount, returnedCount,
        authBatchAttempts, authBatchSuccesses, authBatchMaxDurationMs };
      try { emit(record); } catch { /* No retry: logger failures cannot affect the caller. */ }
    },
  };
}

export type DirectoryTiming = ReturnType<typeof createDirectoryTiming>;
