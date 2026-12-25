import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import https from "node:https";
import * as admin from "@dataconnect/admin-generated";
import * as logger from "firebase-functions/logger";
import { HttpsError } from "firebase-functions/v2/https";
import { getUserSecurityState } from "../../securityRepository";
import { getSectionForUser, getSectionMembersMerged, getSectionMemberNamesByIds } from "../../sections";

const { getUsers } = vi.hoisted(() => ({ getUsers: vi.fn() }));
vi.mock("firebase-admin", () => ({ auth: () => ({ getUsers }) }));

type Path = "bundle" | "refresh";
interface Person {
  id: string; firstName: string; lastName: string; email: string; mobileNumber: string | null;
  membershipStatus: string; rank: string | null; shareContactInfo: boolean; profileReviewedAt: string | null;
}
interface TimingRecord {
  schema: string; message: string; path: string; surface: string; outcome: string; errorCode: string | null;
  totalMs: number; stages: Record<string, number | null>; candidateCount: number | null; returnedCount: number | null;
  authBatchAttempts: number; authBatchSuccesses: number; authBatchMaxDurationMs: number | null;
}
const stageKeys = ["authorization", "access", "rateLimit", "populationRead", "inheritanceRead", "mergeProjection", "authVerification", "sectionRead", "callerGroupsRead", "callerStatusRead"];
const recordKeys = ["schema", "message", "path", "surface", "outcome", "errorCode", "totalMs", "stages", "candidateCount", "returnedCount", "authBatchAttempts", "authBatchSuccesses", "authBatchMaxDurationMs"];
const sectionId = "aaaaaaaa-1111-4111-8111-111111111111", groupId = "bbbbbbbb-2222-4222-8222-222222222222";
const callerUid = "DO_NOT_LOG_CALLER_650", sensitiveError = "DO_NOT_LOG_ERROR_650 do-not-log-error@example.invalid";
const paths: Path[] = ["bundle", "refresh"];
const sectionQuery = vi.spyOn(admin, "serviceGetSectionById"), groupQuery = vi.spyOn(admin, "serviceGetUserAccessGroupsById");
const statusQuery = vi.spyOn(admin, "getUserMembershipStatus"), membersQuery = vi.spyOn(admin, "getSectionMembers"), usersQuery = vi.spyOn(admin, "serviceListUsers");
const eventsQuery = vi.spyOn(admin, "serviceGetEventsForSection"), eventQuery = vi.spyOn(admin, "serviceGetEventById");
const ensureRate = vi.spyOn(admin, "ensureCallableRateLimitBucket"), consumeRate = vi.spyOn(admin, "consumeCallableRateLimit");
const authority = vi.mocked(getUserSecurityState), info = vi.mocked(logger.info), warn = vi.mocked(logger.warn), error = vi.mocked(logger.error);
const forbiddenFetch = vi.fn(() => { throw new Error("network-disabled"); });
const forbiddenHttp = vi.spyOn(http, "request").mockImplementation(() => { throw new Error("network-disabled"); });
const forbiddenHttps = vi.spyOn(https, "request").mockImplementation(() => { throw new Error("network-disabled"); });
const forbiddenHttpGet = vi.spyOn(http, "get").mockImplementation(() => { throw new Error("network-disabled"); });
const forbiddenHttpsGet = vi.spyOn(https, "get").mockImplementation(() => { throw new Error("network-disabled"); });
let order: string[];
const section = (type: string = "MEMBERS") => ({ id: sectionId, name: "DO_NOT_LOG_SECTION_NAME_650", type, description: "DO_NOT_LOG_DESCRIPTION_650",
  isOpenForRegistration: false, allowedUserGroups: null,
  purposeLinks: [{ purposes: ["ACCESS"], userGroup: { id: groupId, name: "DO_NOT_LOG_GROUP_NAME_650", membershipStatuses: null, subscribable: false } }] });
const person = (n: number, overrides: Partial<Person> = {}): Person => ({ id: `DO_NOT_LOG_MEMBER_650_${n}`, firstName: "DO_NOT_LOG_FIRST_650", lastName: `DO_NOT_LOG_LAST_650_${n}`,
  email: `do-not-log-member-${n}@example.invalid`, mobileNumber: "+447700900650", membershipStatus: "REGULAR", rank: null,
  shareContactInfo: true, profileReviewedAt: new Date().toISOString(), ...overrides });
const roster = (rows: Person[], statuses: string[] = []) => ({ data: { section: { ...section(), purposeLinks: [{ purposes: ["MEMBER"], userGroup: {
  id: groupId, name: "DO_NOT_LOG_GROUP_NAME_650", membershipStatuses: statuses, users: rows.map(user => ({ user })),
} }] } } });
function setRoster(rows: Person[], statuses: string[] = [], inherited: Person[] = []) {
  membersQuery.mockImplementation(async () => { order.push("population"); return roster(rows, statuses) as never; });
  usersQuery.mockImplementation(async () => { order.push("inheritance"); return { data: { users: inherited } } as never; });
}
function request(path: Path, token: Record<string, unknown> = {}, data: Record<string, unknown> = {}) {
  return { auth: { uid: callerUid, token: { enabled: true, securityVersion: 1, admin: false, ...token } },
    data: { sectionId, ...(path === "bundle" ? { content: "SECTION" } : {}), ...data } };
}
function call(path: Path, token: Record<string, unknown> = {}, data: Record<string, unknown> = {}) {
  return path === "bundle" ? getSectionForUser.run(request(path, token, data) as never) : getSectionMembersMerged.run(request(path, token, data) as never);
}
const flush = async () => { for (let index = 0; index < 30; index++) await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function timing(path: Path): TimingRecord {
  expect(info).toHaveBeenCalledTimes(1);
  expect(info.mock.calls[0]).toHaveLength(2);
  expect(info.mock.calls[0][0]).toBe("directory.handler.timing");
  const record = info.mock.calls[0][1] as TimingRecord;
  expect(Object.keys(record).sort()).toEqual([...recordKeys].sort());
  expect(record.schema).toBe("directory.handler.timing");
  expect(record.message).toBe("directory.handler.timing");
  expect(record.path).toBe(path === "bundle" ? "section-content" : "members-refresh");
  expect(["members", "unresolved"]).toContain(record.surface);
  expect(["success", "denied", "error", "content-error"]).toContain(record.outcome);
  expect(Object.keys(record.stages).sort()).toEqual([...stageKeys].sort());
  for (const value of [record.totalMs, ...Object.values(record.stages), record.authBatchMaxDurationMs]) {
    if (value === null) continue;
    expect(Number.isFinite(value)).toBe(true); expect(value).toBeGreaterThanOrEqual(0);
  }
  for (const value of [record.candidateCount, record.returnedCount, record.authBatchAttempts, record.authBatchSuccesses]) {
    if (value === null) continue;
    expect(Number.isSafeInteger(value)).toBe(true); expect(value).toBeGreaterThanOrEqual(0);
  }
  const serialized = JSON.stringify(record);
  for (const marker of [sectionId, groupId, callerUid, "DO_NOT_LOG", "example.invalid", "+447700900650", sensitiveError]) expect(serialized).not.toContain(marker);
  return record;
}

beforeAll(() => { vi.stubGlobal("fetch", forbiddenFetch); });
beforeEach(() => {
  vi.clearAllMocks(); order = [];
  info.mockReset(); warn.mockReset(); error.mockReset();
  authority.mockReset().mockImplementation(async ({ userId }) => { order.push("authority"); return { data: { userSecurityState: {
    userId, securityVersion: 1, membershipStatus: "REGULAR", desiredEnabled: true, desiredAdmin: false, accessReady: true,
    adminReady: true, operationId: "DO_NOT_LOG_OPERATION_650", syncStatus: "READY", user: { membershipStatus: "REGULAR" },
  } } } as never; });
  sectionQuery.mockReset().mockImplementation(async () => { order.push("section"); return { data: { section: section() } } as never; });
  groupQuery.mockReset().mockImplementation(async () => { order.push("groups"); return { data: { user: { userGroups: [{ userGroup: { id: groupId } }] } } } as never; });
  statusQuery.mockReset().mockImplementation(async () => { order.push("status"); return { data: { user: { membershipStatus: "REGULAR" } } } as never; });
  ensureRate.mockReset().mockImplementation(async () => { order.push("ensure"); return { data: {} } as never; });
  consumeRate.mockReset().mockImplementation(async () => { order.push("consume"); return { data: {} } as never; });
  membersQuery.mockReset(); usersQuery.mockReset(); setRoster([person(0)]);
  getUsers.mockReset().mockImplementation(async (ids: { uid: string }[]) => { order.push(`auth:${ids.length}`); return { users: ids.map(({ uid }) => ({ uid, emailVerified: true })) }; });
  eventsQuery.mockReset().mockResolvedValue({ data: { section: { events: [] } } } as never);
  eventQuery.mockReset().mockResolvedValue({ data: { event: { id: "event", section: { id: sectionId }, ticketTypes: [] } } } as never);
});
afterEach(() => { for (const spy of [forbiddenFetch, forbiddenHttp, forbiddenHttps, forbiddenHttpGet, forbiddenHttpsGet]) expect(spy).not.toHaveBeenCalled(); });
afterAll(() => { vi.unstubAllGlobals(); for (const spy of [forbiddenHttp, forbiddenHttps, forbiddenHttpGet, forbiddenHttpsGet]) spy.mockRestore(); });

describe("directory timing real-handler integration", () => {
  it("retains the real SDK callable wrappers and region", () => {
    for (const fn of [getSectionForUser, getSectionMembersMerged]) {
      expect(fn.__endpoint.platform).toBe("gcfv2"); expect(fn.__endpoint.region).toEqual(["europe-west2"]); expect(fn.__endpoint.callableTrigger).toBeDefined();
    }
    expect(info).not.toHaveBeenCalled();
  });

  describe.each(paths)("%s", path => {
    it("emits one identifier-free completion with real candidate/returned and batch counts", async () => {
      const rows = Array.from({ length: 201 }, (_, n) => person(n)); setRoster(rows);
      const result = await call(path);
      if (path === "bundle") expect(result).toMatchObject({ hasAccess: true, content: { kind: "MEMBERS", status: "ready", members: expect.any(Array) } });
      else expect(result).toMatchObject({ members: expect.any(Array) });
      const record = timing(path);
      expect(record).toMatchObject({ surface: "members", outcome: "success", errorCode: null, candidateCount: 201, returnedCount: 201, authBatchAttempts: 3, authBatchSuccesses: 3 });
      expect(record.authBatchMaxDurationMs).not.toBeNull();
      expect(record.stages.authorization).not.toBeNull(); expect(record.stages.rateLimit).not.toBeNull(); expect(record.stages.populationRead).not.toBeNull();
      expect(record.stages.authVerification).not.toBeNull(); expect(record.stages.inheritanceRead).toBeNull();
      expect(getUsers.mock.calls.map(([ids]) => ids.length)).toEqual([100, 100, 1]);
      expect(warn).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
    });

    it("keeps three Auth batches in flight, replenishes freed slots and preserves roster order", async () => {
      const rows = Array.from({ length: 401 }, (_, n) => person(n));
      const batches = Array.from({ length: 5 }, (_, index) => rows.slice(index * 100, (index + 1) * 100));
      const replies = batches.map(batch => ({ users: [...batch].reverse().map(({ id }) => ({ uid: id, emailVerified: true })) }));
      const started = batches.map(() => deferred<void>()), releases = replies.map(() => deferred<typeof replies[number]>());
      setRoster(rows);
      let batchIndex = 0, inFlight = 0, maximumInFlight = 0, settled = false;
      getUsers.mockImplementation(async () => {
        const index = batchIndex++;
        if (!started[index]) throw new Error("Unexpected additional Auth batch");
        inFlight++; maximumInFlight = Math.max(maximumInFlight, inFlight);
        started[index].resolve();
        try { return await releases[index].promise; } finally { inFlight--; }
      });
      const pending = call(path);
      // Observe a handler rejection immediately, even if an assertion fails before
      // the normal await. Cleanup releases every dependency without a timer.
      const completed = pending.then(value => { settled = true; return { value, error: null }; }, caught => { settled = true; return { value: null, error: caught }; });
      try {
        await started[0].promise; await flush();
        // Cap two admits only two; unbounded Promise.all admits all five.
        expect(getUsers).toHaveBeenCalledTimes(3);
        expect(inFlight).toBe(3);
        expect(info).not.toHaveBeenCalled();
        releases[1].resolve(replies[1]); await flush();
        expect(getUsers).toHaveBeenCalledTimes(4);
        expect(getUsers.mock.calls[3][0]).toEqual(batches[3].map(({ id }) => ({ uid: id })));
        expect(inFlight).toBe(3);
        releases[2].resolve(replies[2]); await flush();
        expect(getUsers).toHaveBeenCalledTimes(5);
        expect(getUsers.mock.calls[4][0]).toEqual(batches[4].map(({ id }) => ({ uid: id })));
        expect(inFlight).toBe(3);
        releases[4].resolve(replies[4]); await flush();
        expect(inFlight).toBe(2); expect(settled).toBe(false); expect(info).not.toHaveBeenCalled();
        releases[3].resolve(replies[3]); await flush();
        expect(inFlight).toBe(1);
        expect(settled).toBe(false);
        expect(info).not.toHaveBeenCalled();
        releases[0].resolve(replies[0]);
        const result = await pending;
        const members = "members" in result ? result.members
          : result.content?.kind === "MEMBERS" && result.content.status === "ready" ? result.content.members : null;
        if (members === null) throw new Error("Expected a complete directory response");
        expect(members).toHaveLength(401);
        expect(members.map(member => member.id)).toEqual(rows.map(member => member.id));
        expect(getUsers.mock.calls.flatMap(([ids]) => ids.map(({ uid }: { uid: string }) => uid))).toEqual(rows.map(member => member.id));
        expect(getUsers.mock.calls.map(([ids]) => ids.length)).toEqual([100, 100, 100, 100, 1]);
        expect(maximumInFlight).toBe(3); expect(inFlight).toBe(0);
        expect(timing(path)).toMatchObject({ surface: "members", outcome: "success", errorCode: null,
          candidateCount: 401, returnedCount: 401, authBatchAttempts: 5, authBatchSuccesses: 5 });
      } finally {
        releases.forEach((release, index) => release.resolve(replies[index]));
        await completed;
      }
    });

    it.each(["first", "later", "simultaneous"] as const)("stops queued Auth work and drains started batches after a %s failure", async failure => {
      const rows = Array.from({ length: 501 }, (_, n) => person(n));
      const batches = Array.from({ length: 6 }, (_, index) => rows.slice(index * 100, (index + 1) * 100));
      const replies = batches.map(batch => ({ users: batch.map(({ id }) => ({ uid: id, emailVerified: true })) }));
      const releases = replies.map(() => deferred<typeof replies[number]>());
      const original = new HttpsError("unavailable", sensitiveError), secondary = new HttpsError("permission-denied", "Secondary private failure");
      let inFlight = 0, maximumInFlight = 0, settled = false;
      setRoster(rows);
      getUsers.mockImplementation(async () => {
        const index = getUsers.mock.calls.length - 1;
        inFlight++; maximumInFlight = Math.max(maximumInFlight, inFlight);
        try { return await releases[index].promise; } finally { inFlight--; }
      });
      const pending = call(path);
      const completed = pending.then(value => { settled = true; return { value, error: null }; }, caught => { settled = true; return { value: null, error: caught }; });
      try {
        await flush(); expect(getUsers).toHaveBeenCalledTimes(3); expect(inFlight).toBe(3);
        if (failure === "later") {
          releases[0].resolve(replies[0]); await flush();
          expect(getUsers).toHaveBeenCalledTimes(4); expect(inFlight).toBe(3);
          releases[1].reject(original);
        } else if (failure === "simultaneous") {
          releases[1].reject(original); releases[0].reject(secondary);
        } else releases[0].reject(original);
        await flush();
        const expectedAttempts = failure === "later" ? 4 : 3;
        expect(getUsers).toHaveBeenCalledTimes(expectedAttempts);
        expect(settled).toBe(false); expect(info).not.toHaveBeenCalled();
        if (failure !== "simultaneous") releases[failure === "later" ? 3 : 1].reject(secondary);
        await flush();
        // Even after both failures are observed, the third admitted peer must drain.
        expect(settled).toBe(false); expect(info).not.toHaveBeenCalled();
        expect(getUsers).toHaveBeenCalledTimes(expectedAttempts);
        releases[2].resolve(replies[2]);
        const outcome = await completed;
        if (path === "bundle") {
          expect(outcome.value).toMatchObject({ hasAccess: true, content: { kind: "MEMBERS", status: "error" } });
          expect(outcome.value).not.toHaveProperty("content.members");
        } else expect(outcome.error).toBe(original);
        expect(getUsers).toHaveBeenCalledTimes(expectedAttempts);
        expect(inFlight).toBe(0); expect(maximumInFlight).toBe(3);
        expect(timing(path)).toMatchObject({ surface: "members", outcome: path === "bundle" ? "content-error" : "error",
          errorCode: "unavailable", candidateCount: 501, returnedCount: null, authBatchAttempts: expectedAttempts,
          authBatchSuccesses: failure === "later" ? 2 : 1 });
      } finally {
        releases.forEach((release, index) => release.resolve(replies[index]));
        await completed;
      }
    });

    it("distinguishes an empty successful directory from unobserved counts", async () => {
      setRoster([]); await call(path);
      expect(timing(path)).toMatchObject({ outcome: "success", candidateCount: 0, returnedCount: 0, authBatchAttempts: 0, authBatchSuccesses: 0, authBatchMaxDurationMs: null });
      expect(getUsers).not.toHaveBeenCalled();
    });

    it("does not change access/population orchestration or log before completion", async () => {
      const gate = deferred<{ data: { section: ReturnType<typeof section> } }>();
      sectionQuery.mockImplementation(() => { order.push("section"); return gate.promise as never; });
      const pending = call(path); await flush();
      expect(order).toEqual(path === "bundle" ? ["authority", "section", "groups", "status"] : ["authority", "ensure", "consume", "section", "population", "groups", "status"]);
      expect(info).not.toHaveBeenCalled(); expect(getUsers).not.toHaveBeenCalled();
      gate.resolve({ data: { section: section() } }); await pending;
      expect(order).toEqual(path === "bundle" ? ["authority", "section", "groups", "status", "ensure", "consume", "population", "auth:1"]
        : ["authority", "ensure", "consume", "section", "population", "groups", "status", "auth:1"]);
      timing(path);
      expect(ensureRate.mock.calls[0][0]).toMatchObject({ functionName: "getSectionMembersMerged", userId: callerUid });
      expect(consumeRate).toHaveBeenCalledTimes(1);
    });

    it("counts deduplicated inherited candidates and keeps private contacts withheld", async () => {
      const privateRow = person(1, { shareContactInfo: false }), staleRow = person(2, { profileReviewedAt: "2000-01-01T00:00:00.000Z" });
      setRoster([person(0), privateRow], ["REGULAR"], [person(0), staleRow]);
      const result = await call(path);
      const members = path === "bundle" ? (result as { content: { members: Person[] } }).content.members : (result as { members: Person[] }).members;
      expect(members).toHaveLength(3);
      for (const row of members.filter(member => member.id !== person(0).id)) expect(row).toMatchObject({ sharesContactInfo: false, email: null, mobileNumber: null });
      expect(timing(path)).toMatchObject({ candidateCount: 3, returnedCount: 3, authBatchAttempts: 1, authBatchSuccesses: 1 });
      expect(timing(path).stages.inheritanceRead).not.toBeNull();
    });

    it("records missing/unverified filtering without exposing identities", async () => {
      setRoster([person(0), person(1), person(2)]);
      getUsers.mockResolvedValue({ users: [{ uid: person(0).id, emailVerified: true }, { uid: person(1).id, emailVerified: false }], notFound: [{ uid: person(2).id }] });
      await call(path); expect(timing(path)).toMatchObject({ candidateCount: 3, returnedCount: 1, authBatchAttempts: 1, authBatchSuccesses: 1 });
    });

    it.each(["disabled", "stale", "revoked", "unavailable"])("records an early %s authority outcome with no roster work", async failure => {
      if (failure === "revoked") authority.mockResolvedValue({ data: { userSecurityState: null } } as never);
      if (failure === "unavailable") authority.mockRejectedValue(new Error(sensitiveError));
      const code = failure === "unavailable" ? "unavailable" : failure === "stale" ? "unauthenticated" : "permission-denied";
      await expect(call(path, failure === "disabled" ? { enabled: false } : failure === "stale" ? { securityVersion: 0 } : {})).rejects.toMatchObject({ code });
      expect(timing(path)).toMatchObject({ surface: path === "bundle" ? "unresolved" : "members", outcome: "error", errorCode: code,
        candidateCount: null, returnedCount: null, authBatchAttempts: 0, authBatchSuccesses: 0 });
      expect(sectionQuery).not.toHaveBeenCalled(); expect(membersQuery).not.toHaveBeenCalled(); expect(getUsers).not.toHaveBeenCalled();
    });

    it("retains access denial and emits no roster identities", async () => {
      groupQuery.mockResolvedValue({ data: { user: { userGroups: [] } } } as never);
      if (path === "bundle") expect(await call(path)).toEqual({ section: null, hasAccess: false, canModerate: false });
      else await expect(call(path)).rejects.toMatchObject({ code: "permission-denied" });
      expect(timing(path)).toMatchObject({ outcome: path === "bundle" ? "denied" : "error", errorCode: path === "bundle" ? null : "permission-denied", returnedCount: null, authBatchAttempts: 0 });
      expect(getUsers).not.toHaveBeenCalled();
    });

    it("retains not-found failure before a bundle surface is known", async () => {
      sectionQuery.mockResolvedValue({ data: { section: null } } as never);
      await expect(call(path)).rejects.toMatchObject({ code: "not-found" });
      expect(timing(path)).toMatchObject({ surface: path === "bundle" ? "unresolved" : "members", outcome: "error", errorCode: "not-found", returnedCount: null });
    });

    it.each(["ensure", "consume"])("logs a %s rate failure without changing content/error behaviour", async stage => {
      const original = new HttpsError("resource-exhausted", sensitiveError);
      (stage === "ensure" ? ensureRate : consumeRate).mockRejectedValue(original);
      if (path === "bundle") expect(await call(path)).toMatchObject({ hasAccess: true, content: { kind: "MEMBERS", status: "error" } });
      else await expect(call(path)).rejects.toBe(original);
      expect(timing(path)).toMatchObject({ outcome: path === "bundle" ? "content-error" : "error", errorCode: "resource-exhausted", candidateCount: null, returnedCount: null, authBatchAttempts: 0 });
      if (path === "bundle") { expect(warn).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled(); }
      if (stage === "ensure") expect(consumeRate).not.toHaveBeenCalled();
      expect(membersQuery).not.toHaveBeenCalled();
    });

    it.each(["ensure", "consume"])("preserves an ordinary %s transport failure at the pre-existing rate boundary", async stage => {
      const original = new Error(sensitiveError);
      (stage === "ensure" ? ensureRate : consumeRate).mockRejectedValue(original);
      if (path === "bundle") expect(await call(path)).toMatchObject({ hasAccess: true, content: { kind: "MEMBERS", status: "error" } });
      else await expect(call(path)).rejects.toBe(original);
      expect(timing(path)).toMatchObject({ outcome: path === "bundle" ? "content-error" : "error", errorCode: null,
        candidateCount: null, returnedCount: null, authBatchAttempts: 0 });
      expect(warn).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
      expect(membersQuery).not.toHaveBeenCalled();
    });

    it.each(["population", "inheritance"])("logs a failed %s read without returning partial data or error text", async stage => {
      setRoster([person(0)], stage === "inheritance" ? ["REGULAR"] : []);
      (stage === "population" ? membersQuery : usersQuery).mockRejectedValue(new Error(sensitiveError));
      if (path === "bundle") expect(await call(path)).toMatchObject({ hasAccess: true, content: { kind: "MEMBERS", status: "error" } });
      else await expect(call(path)).rejects.toMatchObject({ code: "internal", message: "Internal server error" });
      expect(timing(path)).toMatchObject({ outcome: path === "bundle" ? "content-error" : "error", errorCode: path === "bundle" ? null : "internal", returnedCount: null, authBatchAttempts: 0 });
      expect(getUsers).not.toHaveBeenCalled();
      if (path === "bundle") { expect(warn).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled(); }
    });

    it("records a later failed Auth batch without calling a partial result successful", async () => {
      setRoster(Array.from({ length: 101 }, (_, n) => person(n)));
      getUsers.mockImplementationOnce(async (ids: { uid: string }[]) => ({ users: ids.map(({ uid }) => ({ uid, emailVerified: true })) })).mockRejectedValueOnce(new Error(sensitiveError));
      if (path === "bundle") expect(await call(path)).toMatchObject({ hasAccess: true, content: { kind: "MEMBERS", status: "error" } });
      else await expect(call(path)).rejects.toMatchObject({ code: "internal" });
      const record = timing(path);
      expect(record).toMatchObject({ outcome: path === "bundle" ? "content-error" : "error", errorCode: path === "bundle" ? null : "internal", candidateCount: 101, returnedCount: null, authBatchAttempts: 2, authBatchSuccesses: 1 });
      expect(record.stages.authVerification).not.toBeNull(); expect(record.authBatchMaxDurationMs).not.toBeNull();
    });

    it("keeps successful data unchanged when completion logging throws", async () => {
      info.mockImplementation(() => { throw new Error(sensitiveError); });
      const result = await call(path);
      if (path === "bundle") expect(result).toMatchObject({ content: { status: "ready", members: [expect.objectContaining({ id: person(0).id })] } });
      else expect(result).toMatchObject({ members: [expect.objectContaining({ id: person(0).id })] });
      timing(path);
    });

    it("preserves an original access error even when completion logging throws", async () => {
      const original = new HttpsError("unavailable", sensitiveError); sectionQuery.mockRejectedValue(original);
      info.mockImplementation(() => { throw new Error("logging transport failure"); });
      await expect(call(path)).rejects.toBe(original); expect(timing(path)).toMatchObject({ outcome: "error", errorCode: "unavailable" });
    });
  });

  it.each([undefined, "EVENT", "EVENTS-SECTION"])("does not log metadata/event surface %s", async mode => {
    if (mode !== undefined) sectionQuery.mockResolvedValue({ data: { section: section("EVENTS") } } as never);
    const data = mode === "EVENT" ? { content: "EVENT", eventId: "event" } : mode === "EVENTS-SECTION" ? { content: "SECTION" } : { content: undefined };
    await getSectionForUser.run(request("bundle", {}, data) as never);
    expect(info).not.toHaveBeenCalled();
  });

  it("does not emit directory timing when the name picker uses the same population helper", async () => {
    const result = await getSectionMemberNamesByIds.run({ ...request("refresh", { admin: true }), data: { sectionId, ids: [person(0).id] } } as never);
    expect(result.users).toEqual([{ id: person(0).id, firstName: person(0).firstName, lastName: person(0).lastName }]);
    expect(getUsers).toHaveBeenCalledTimes(1); expect(info).not.toHaveBeenCalled();
  });

  it("keeps a failed Refresh completion immutable when parallel sibling reads settle later", async () => {
    const sectionRead = deferred<unknown>(), populationRead = deferred<unknown>(), callerGroupsRead = deferred<unknown>(), callerStatusRead = deferred<unknown>();
    const sectionValue = { data: { section: section() } }, populationValue = roster([person(0)]);
    const groupsValue = { data: { user: { userGroups: [{ userGroup: { id: groupId } }] } } }, statusValue = { data: { user: { membershipStatus: "REGULAR" } } };
    sectionQuery.mockImplementation(() => sectionRead.promise as never);
    membersQuery.mockImplementation(() => populationRead.promise as never);
    groupQuery.mockImplementation(() => callerGroupsRead.promise as never);
    statusQuery.mockImplementation(() => callerStatusRead.promise as never);
    const original = new HttpsError("unavailable", sensitiveError);
    const pending = call("refresh");
    // Attach the outcome before releasing any gate, including on assertion failure.
    const outcome = pending.then(value => ({ value, error: null }), caught => ({ value: null, error: caught }));
    try {
      await flush();
      for (const spy of [sectionQuery, membersQuery, groupQuery, statusQuery]) expect(spy).toHaveBeenCalledTimes(1);
      expect(info).not.toHaveBeenCalled();
      sectionRead.reject(original);
      expect((await outcome).error).toBe(original);
      const record = timing("refresh"), beforeSiblings = JSON.stringify(info.mock.calls[0]);
      expect(record).toMatchObject({ outcome: "error", errorCode: "unavailable", candidateCount: null, returnedCount: null,
        authBatchAttempts: 0, authBatchSuccesses: 0 });
      expect(record.stages.sectionRead).not.toBeNull();
      for (const stage of ["populationRead", "callerGroupsRead", "callerStatusRead", "mergeProjection", "authVerification"]) expect(record.stages[stage]).toBeNull();
      populationRead.resolve(populationValue);
      callerGroupsRead.reject(new HttpsError("internal", sensitiveError));
      callerStatusRead.resolve(statusValue);
      await flush();
      expect(info).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(info.mock.calls[0])).toBe(beforeSiblings);
      expect(getUsers).not.toHaveBeenCalled();
    } finally {
      sectionRead.resolve(sectionValue); populationRead.resolve(populationValue);
      callerGroupsRead.resolve(groupsValue); callerStatusRead.resolve(statusValue);
      await Promise.allSettled([sectionRead.promise, populationRead.promise, callerGroupsRead.promise, callerStatusRead.promise, pending, outcome]);
    }
  });

  it("keeps a resolved EVENTS content failure outside directory telemetry", async () => {
    sectionQuery.mockResolvedValue({ data: { section: section("EVENTS") } } as never);
    eventsQuery.mockRejectedValue(new Error("Unrelated event read failed"));
    expect(await call("bundle")).toMatchObject({ hasAccess: true, content: { kind: "EVENTS", status: "error" } });
    expect(info).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith("getSectionForUser content read failed", expect.objectContaining({ kind: "EVENTS" }));
  });
});
