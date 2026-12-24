import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import http from "node:http";
import https from "node:https";
import * as data from "@dataconnect/admin-generated";
import * as logger from "firebase-functions/logger";
import {HttpsError} from "firebase-functions/v2/https";
import {getUserSecurityState} from "../../securityRepository";
import {getSectionForUser, getSectionMembersMerged, type SectionMemberResponse} from "../../sections";

const {getUsers} = vi.hoisted(() => ({getUsers: vi.fn()}));
vi.mock("firebase-admin", () => ({auth: () => ({getUsers})}));

type Path = "bundle" | "refresh";
type Identifier = {uid: string};
type AuthReply = {users: {uid: string; emailVerified: boolean}[]; notFound: Identifier[]};
interface Person {
  id: string; firstName: string; lastName: string; membershipStatus: string; rank: null;
  email: string; mobileNumber: string; shareContactInfo: boolean; profileReviewedAt: string | null;
}
const sectionId = "aaaaaaaa-1111-4111-8111-111111111111";
const secondSectionId = "aaaaaaaa-1111-4111-8111-222222222222";
const accessGroup = "bbbbbbbb-2222-4222-8222-222222222222";
const paths: Path[] = ["bundle", "refresh"];
const sectionQuery = vi.spyOn(data, "serviceGetSectionById"), groupQuery = vi.spyOn(data, "serviceGetUserAccessGroupsById");
const statusQuery = vi.spyOn(data, "getUserMembershipStatus"), membersQuery = vi.spyOn(data, "getSectionMembers");
const inheritedQuery = vi.spyOn(data, "serviceListUsers"), ensureRate = vi.spyOn(data, "ensureCallableRateLimitBucket");
const consumeRate = vi.spyOn(data, "consumeCallableRateLimit"), authority = vi.mocked(getUserSecurityState);
const info = vi.mocked(logger.info);
const forbiddenFetch = vi.fn(() => {throw new Error("network-disabled");});
const forbiddenHttp = vi.spyOn(http, "request").mockImplementation(() => {throw new Error("network-disabled");});
const forbiddenHttps = vi.spyOn(https, "request").mockImplementation(() => {throw new Error("network-disabled");});
const forbiddenHttpGet = vi.spyOn(http, "get").mockImplementation(() => {throw new Error("network-disabled");});
const forbiddenHttpsGet = vi.spyOn(https, "get").mockImplementation(() => {throw new Error("network-disabled");});
const person = (n: number, prefix = "invented-member-"): Person => ({id: `${prefix}${n}`, firstName: "Invented", lastName: `Person ${n}`,
  membershipStatus: "REGULAR", rank: null, email: `invented-${n}@example.invalid`, mobileNumber: "+447700900650",
  shareContactInfo: true, profileReviewedAt: new Date().toISOString()});
const people = (count: number, prefix?: string) => Array.from({length: count}, (_, n) => person(n, prefix));
const section = (id = sectionId) => ({id, name: "Invented directory", type: "MEMBERS", description: null,
  isOpenForRegistration: false, allowedUserGroups: null,
  purposeLinks: [{purposes: ["ACCESS"], userGroup: {id: accessGroup, membershipStatuses: null, subscribable: false}}]});
const roster = (rows: Person[], statuses: string[] = [], extra: Person[] = [], id = sectionId) => ({data: {section: {
  ...section(id), purposeLinks: [{purposes: ["MEMBER"], userGroup: {id: "invented-members", membershipStatuses: statuses,
    users: rows.map(user => ({user}))}}, {purposes: ["MEMBER"], userGroup: {id: "invented-other-members", membershipStatuses: [],
    users: extra.map(user => ({user}))}}],
}}});
function setPopulation(rows: Person[], statuses: string[] = [], inherited: Person[] = [], extra: Person[] = []) {
  membersQuery.mockResolvedValue(roster(rows, statuses, extra) as never);
  inheritedQuery.mockResolvedValue({data: {users: inherited}} as never);
}
function invoke(path: Path, token: Record<string, unknown> = {}, id = sectionId, uid = "invented-caller") {
  const request = {auth: {uid, token: {enabled: true, securityVersion: 1, admin: false, ...token}},
    data: {sectionId: id, ...(path === "bundle" ? {content: "SECTION"} : {})}};
  return path === "bundle" ? getSectionForUser.run(request as never) : getSectionMembersMerged.run(request as never);
}
function responseRows(value: unknown): SectionMemberResponse[] {
  if (!value || typeof value !== "object") throw new Error("Expected a complete directory response");
  if ("members" in value && Array.isArray(value.members)) return value.members as SectionMemberResponse[];
  const content = "content" in value ? value.content : null;
  if (content && typeof content === "object" && "status" in content && content.status === "ready" &&
      "members" in content && Array.isArray(content.members)) return content.members as SectionMemberResponse[];
  throw new Error("Expected a complete directory response");
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {resolve = done; reject = fail;});
  return {promise, resolve, reject};
}
const flush = async () => {for (let n = 0; n < 30; n++) await Promise.resolve();};
const reply = (ids: Identifier[], excluded = new Set<string>()): AuthReply => ({
  users: [...ids].reverse().filter(({uid}) => !excluded.has(uid)).map(({uid}) => ({uid, emailVerified: true})),
  notFound: ids.filter(({uid}) => excluded.has(uid)),
});
function gated(rows: Person[]) {
  const expected = Array.from({length: Math.ceil(rows.length / 100)}, (_, i) => rows.slice(i * 100, i * 100 + 100).map(({id}) => ({uid: id})));
  const gates = expected.map(() => deferred<AuthReply>()), started = expected.map(() => deferred<void>());
  const inputs: Identifier[][] = [];
  let active = 0, maximum = 0;
  const implementation = (ids: Identifier[]) => {
    const index = inputs.length; inputs.push(ids.map(({uid}) => ({uid})));
    if (!gates[index]) throw new Error("Unexpected additional verification batch");
    active++; maximum = Math.max(maximum, active); started[index].resolve();
    return gates[index].promise.then(value => {active--; return value;}, error => {active--; throw error;});
  };
  return {implementation, inputs, gates, started, expected, active: () => active, maximum: () => maximum,
    resolve: (index: number, excluded?: Set<string>) => gates[index].resolve(reply(inputs[index] ?? expected[index], excluded)),
    drain: () => gates.forEach((gate, index) => gate.resolve(reply(inputs[index] ?? expected[index])))};
}
function observe(promise: Promise<unknown>) {
  let settled = false;
  const done = promise.then(value => {settled = true; return {ok: true as const, value};},
    error => {settled = true; return {ok: false as const, error};});
  return {done, settled: () => settled};
}
async function expectFailure(path: Path, observed: ReturnType<typeof observe>, original?: HttpsError) {
  const result = await observed.done;
  if (path === "bundle") {
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the existing content-error envelope");
    expect(result.value).toMatchObject({hasAccess: true, content: {kind: "MEMBERS", status: "error"}});
    expect((result.value as {content: object}).content).not.toHaveProperty("members");
  } else {
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Expected a rejected Refresh");
    if (original) expect(result.error).toBe(original);
    else expect(result.error).toMatchObject({code: "internal", message: "Internal server error"});
  }
}

beforeAll(() => {vi.stubGlobal("fetch", forbiddenFetch);});
beforeEach(() => {
  vi.clearAllMocks(); info.mockReset(); vi.mocked(logger.warn).mockReset(); vi.mocked(logger.error).mockReset();
  authority.mockReset().mockImplementation(async ({userId}) => ({data: {userSecurityState: {userId, securityVersion: 1,
    membershipStatus: "REGULAR", desiredEnabled: true, desiredAdmin: false, accessReady: true, adminReady: true,
    syncStatus: "READY", operationId: "invented-operation", user: {membershipStatus: "REGULAR"}}}} as never));
  sectionQuery.mockReset().mockImplementation(async ({id}) => ({data: {section: section(id)}} as never));
  groupQuery.mockReset().mockResolvedValue({data: {user: {userGroups: [{userGroup: {id: accessGroup}}]}}} as never);
  statusQuery.mockReset().mockResolvedValue({data: {user: {membershipStatus: "REGULAR"}}} as never);
  ensureRate.mockReset().mockResolvedValue({data: {}} as never); consumeRate.mockReset().mockResolvedValue({data: {}} as never);
  membersQuery.mockReset(); inheritedQuery.mockReset(); setPopulation([person(0)]);
  getUsers.mockReset().mockImplementation(async (ids: Identifier[]) => reply(ids));
});
afterEach(() => {
  for (const spy of [forbiddenFetch, forbiddenHttp, forbiddenHttps, forbiddenHttpGet, forbiddenHttpsGet]) expect(spy).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled(); expect(logger.error).not.toHaveBeenCalled();
  expect(JSON.stringify(info.mock.calls)).not.toContain("example.invalid");
  expect(JSON.stringify(info.mock.calls)).not.toContain("invented-member-");
});
afterAll(() => {vi.unstubAllGlobals(); for (const spy of [forbiddenHttp, forbiddenHttps, forbiddenHttpGet, forbiddenHttpsGet]) spy.mockRestore();});

describe("directory Auth concurrency through the installed callable SDK", () => {
  it("retains real callable wrappers rather than replacing handlers or guards", () => {
    for (const fn of [getSectionForUser, getSectionMembersMerged]) {
      expect(fn.__endpoint.platform).toBe("gcfv2"); expect(fn.__endpoint.region).toEqual(["europe-west2"]);
      expect(fn.__endpoint.callableTrigger).toBeDefined(); expect(fn.run).toBeTypeOf("function");
    }
  });

  describe.each(paths)("%s", path => {
    it("caps nine batches at three and replenishes the first free slot without waiting for its older siblings", async () => {
      const rows = people(900), work = gated(rows); setPopulation(rows); getUsers.mockImplementation(work.implementation);
      const pending = observe(invoke(path));
      try {
        await work.started[0].promise; await flush();
        expect(work.inputs).toHaveLength(3); expect(work.active()).toBe(3); expect(work.maximum()).toBe(3);
        for (let index = 2; index < work.expected.length; index++) {
          expect(work.inputs).toHaveLength(Math.min(index + 1, work.expected.length));
          work.resolve(index); await flush();
          expect(work.inputs).toHaveLength(Math.min(index + 2, work.expected.length));
          expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled();
        }
        work.resolve(0); await flush();
        expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled();
        work.resolve(1); const result = await pending.done;
        expect(result.ok).toBe(true); if (!result.ok) throw result.error;
        expect(responseRows(result.value).map(row => row.id)).toEqual(rows.map(row => row.id));
        expect(work.inputs.map(ids => ids.length)).toEqual([100, 100, 100, 100, 100, 100, 100, 100, 100]);
        expect(work.inputs.flatMap(ids => ids.map(x => x.uid))).toEqual(rows.map(row => row.id));
        expect(work.maximum()).toBe(3); expect(info).toHaveBeenCalledTimes(1);
      } finally {work.drain(); await pending.done;}
    });

    it("deduplicates before checking every UID and preserves source order, filtering and contact privacy despite unordered replies", async () => {
      const rows = people(251); rows[3].shareContactInfo = false; rows[4].profileReviewedAt = "2000-01-01T00:00:00.000Z";
      setPopulation(rows.slice(0, 150), ["REGULAR"], rows, rows.slice(100, 200));
      const missing = new Set([rows[42].id]), unverified = rows[250].id;
      getUsers.mockImplementation(async (ids: Identifier[]) => {
        const result = reply(ids, missing); result.users = result.users.map(user => ({...user, emailVerified: user.uid !== unverified})); return result;
      });
      const result = responseRows(await invoke(path));
      expect(result.map(row => row.id)).toEqual(rows.filter(row => !missing.has(row.id) && row.id !== unverified).map(row => row.id));
      const checked = getUsers.mock.calls.flatMap(([ids]) => (ids as Identifier[]).map(({uid}) => uid));
      expect(checked).toEqual(rows.map(row => row.id)); expect(new Set(checked).size).toBe(251);
      expect(getUsers.mock.calls.map(([ids]) => (ids as Identifier[]).length)).toEqual([100, 100, 51]);
      for (const id of [rows[3].id, rows[4].id]) expect(result.find(row => row.id === id)).toMatchObject({sharesContactInfo: false, email: null, mobileNumber: null});
      expect(result[0]).toMatchObject({sharesContactInfo: true, email: rows[0].email});
      expect(inheritedQuery).toHaveBeenCalledTimes(1);
    });

    it.each([0, 1, 100, 101, 200, 201])("handles %i candidates without extra batches", async count => {
      const rows = people(count); setPopulation(rows);
      expect(responseRows(await invoke(path)).map(row => row.id)).toEqual(rows.map(row => row.id));
      expect(getUsers).toHaveBeenCalledTimes(Math.ceil(count / 100));
      expect(getUsers.mock.calls.map(([ids]) => ids)).toEqual(Array.from({length: Math.ceil(count / 100)}, (_, index) =>
        rows.slice(index * 100, index * 100 + 100).map(({id}) => ({uid: id}))));
    });

    it.each(["unverified", "missing"] as const)("retains neither positive nor %s verification results across requests", async negative => {
      const rows = people(2); setPopulation(rows);
      const response = (positive: number) => ({users: rows.flatMap((row, index) => index === positive
        ? [{uid: row.id, emailVerified: true}] : negative === "unverified" ? [{uid: row.id, emailVerified: false}] : []),
      notFound: negative === "missing" ? [{uid: rows[1 - positive].id}] : []});
      getUsers.mockResolvedValueOnce(response(0)).mockResolvedValueOnce(response(1));
      expect(responseRows(await invoke(path)).map(row => row.id)).toEqual([rows[0].id]);
      expect(responseRows(await invoke(path)).map(row => row.id)).toEqual([rows[1].id]);
      expect(getUsers).toHaveBeenCalledTimes(2); expect(authority).toHaveBeenCalledTimes(2);
      for (const [ids] of getUsers.mock.calls) expect(ids).toEqual(rows.map(({id}) => ({uid: id})));
    });

    it.each(["first", "later", "oldest-after-replenishment", "simultaneous", "third-first-observed", "synchronous", "undefined"] as const)("drains started work and returns no partial success after a %s failure", async mode => {
      // Seven batches leave queued work after two replenishments, so the
      // stop-admission assertions cannot pass merely by exhausting the queue.
      const rows = people(601), work = gated(rows); setPopulation(rows);
      const firstError = new HttpsError("unavailable", "invented private first failure");
      getUsers.mockImplementation((ids: Identifier[]) => {
        if (mode === "synchronous" && work.inputs.length === 0) {
          work.inputs.push(ids); work.started[0].resolve(); throw new Error("invented private failure");
        }
        return work.implementation(ids);
      });
      const pending = observe(invoke(path));
      try {
        await work.started[0].promise; await flush();
        if (mode === "synchronous") {
          // Both handlers use the async timing wrapper: a synchronous SDK throw
          // reaches the worker as a rejection after both siblings are admitted.
          expect(work.inputs).toHaveLength(3);
          expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(1); await flush();
          expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(2);
        } else {
          expect(work.inputs).toHaveLength(3);
          if (mode === "oldest-after-replenishment") {
            work.resolve(2); await flush(); expect(work.inputs).toHaveLength(4);
            work.resolve(3); await flush(); expect(work.inputs).toHaveLength(5);
            work.gates[0].reject(new Error("invented slow oldest failure")); await flush();
            expect(work.inputs).toHaveLength(5); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(1); await flush();
            expect(work.inputs).toHaveLength(5); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(4);
          } else if (mode === "later") {
            work.resolve(2); await flush(); expect(work.inputs).toHaveLength(4);
            work.gates[3].reject(new Error("invented private later failure")); await flush();
            expect(work.inputs).toHaveLength(4); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(0); await flush();
            expect(work.inputs).toHaveLength(4); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(1);
          } else if (mode === "simultaneous") {
            work.gates[1].reject(firstError); work.gates[0].reject(new HttpsError("resource-exhausted", "invented second failure"));
            await flush(); expect(work.inputs).toHaveLength(3); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(2);
          } else if (mode === "third-first-observed") {
            work.gates[2].reject(firstError); await flush();
            expect(work.inputs).toHaveLength(3); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled();
            work.gates[0].reject(new HttpsError("resource-exhausted", "invented later failure")); await flush();
            expect(work.inputs).toHaveLength(3); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(1);
          } else {
            work.gates[0].reject(mode === "undefined" ? undefined : new Error("invented private first failure")); await flush();
            expect(work.inputs).toHaveLength(3); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(1); await flush();
            expect(work.inputs).toHaveLength(3); expect(pending.settled()).toBe(false); expect(info).not.toHaveBeenCalled(); work.resolve(2);
          }
        }
        const hasOriginalError = mode === "simultaneous" || mode === "third-first-observed";
        await expectFailure(path, pending, hasOriginalError ? firstError : undefined);
        expect(work.inputs).toHaveLength(mode === "oldest-after-replenishment" ? 5 : mode === "later" ? 4 : 3);
        expect(work.active()).toBe(0);
        expect(info).toHaveBeenCalledTimes(1);
        const record = info.mock.calls[0][1] as {outcome: string; errorCode: string | null; returnedCount: number | null; authBatchAttempts: number; authBatchSuccesses: number};
        expect(record.outcome).toBe(path === "bundle" ? "content-error" : "error"); expect(record.returnedCount).toBeNull();
        if (hasOriginalError) expect(record.errorCode).toBe(firstError.code);
        expect(record.authBatchAttempts).toBe(mode === "oldest-after-replenishment" ? 5 : mode === "later" ? 4 : 3);
        expect(record.authBatchSuccesses).toBe(mode === "oldest-after-replenishment" ? 4 : mode === "later" ? 3 : hasOriginalError ? 1 : 2);
        const snapshot = JSON.stringify(info.mock.calls); await flush(); expect(JSON.stringify(info.mock.calls)).toBe(snapshot);
      } finally {work.drain(); await pending.done;}
    });

    it("keeps the three-worker cap and failures request-local while another request completes", async () => {
      const a = people(401, "request-a-"), b = people(401, "request-b-"), wa = gated(a), wb = gated(b);
      membersQuery.mockImplementation(async ({sectionId: id}) => roster(id === sectionId ? a : b, [], [], id) as never);
      getUsers.mockImplementation((ids: Identifier[]) => (ids[0].uid.startsWith("request-a-") ? wa : wb).implementation(ids));
      const pa = observe(invoke(path, {}, sectionId, "caller-a")), pb = observe(invoke(path, {}, secondSectionId, "caller-b"));
      try {
        await wa.started[0].promise; await flush(); expect(wa.inputs).toHaveLength(3); expect(wb.inputs).toHaveLength(3);
        expect(wa.active() + wb.active()).toBe(6);
        wa.gates[0].reject(new Error("invented request-local failure")); await flush();
        wb.resolve(2); await flush(); expect(wb.inputs).toHaveLength(4); expect(wa.inputs).toHaveLength(3);
        wb.resolve(3); await flush(); expect(wb.inputs).toHaveLength(5); expect(wa.inputs).toHaveLength(3);
        wb.resolve(4); wb.resolve(1); wb.resolve(0); const result = await pb.done;
        expect(result.ok).toBe(true); if (!result.ok) throw result.error;
        expect(responseRows(result.value).map(row => row.id)).toEqual(b.map(row => row.id));
        expect(pa.settled()).toBe(false); expect(info).toHaveBeenCalledTimes(1); const firstRecord = JSON.stringify(info.mock.calls[0]);
        wa.resolve(1); await flush(); expect(pa.settled()).toBe(false); expect(info).toHaveBeenCalledTimes(1);
        wa.resolve(2); await expectFailure(path, pa);
        expect(info).toHaveBeenCalledTimes(2); expect(JSON.stringify(info.mock.calls[0])).toBe(firstRecord);
        expect(wa.maximum()).toBe(3); expect(wb.maximum()).toBe(3); expect(authority).toHaveBeenCalledTimes(2);
      } finally {wa.drain(); wb.drain(); await Promise.all([pa.done, pb.done]);}
    });

    it.each(["enabled", "security-version", "access", "authority-unavailable"])("retains the real %s denial before any Auth verification", async boundary => {
      if (boundary === "access") groupQuery.mockResolvedValue({data: {user: {userGroups: []}}} as never);
      if (boundary === "authority-unavailable") authority.mockRejectedValue(new Error("invented authority outage"));
      if (boundary === "access" && path === "bundle") expect(await invoke(path)).toEqual({section: null, hasAccess: false, canModerate: false});
      else await expect(invoke(path, boundary === "enabled" ? {enabled: false} : boundary === "security-version" ? {securityVersion: 0} : {}))
        .rejects.toMatchObject({code: boundary === "security-version" ? "unauthenticated" : boundary === "authority-unavailable" ? "unavailable" : "permission-denied"});
      expect(getUsers).not.toHaveBeenCalled(); expect(inheritedQuery).not.toHaveBeenCalled();
    });
  });
});
