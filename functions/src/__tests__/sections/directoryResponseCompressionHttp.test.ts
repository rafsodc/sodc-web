import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import http, {type IncomingHttpHeaders} from "node:http";
import https from "node:https";
import {createRequire} from "node:module";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {gunzipSync} from "node:zlib";
import {getApp, initializeApp, deleteApp, type App} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {getAppCheck} from "firebase-admin/app-check";
import * as data from "@dataconnect/admin-generated";
import * as logger from "firebase-functions/logger";
import {getUserSecurityState} from "../../securityRepository";
import {getSectionForUser, getSectionMembersMerged, type SectionMemberResponse} from "../../sections";
import {withDirectoryResponseCompression} from "../../directoryResponseCompression";

const {getUsers, verifyIdToken, verifyAppCheck} = vi.hoisted(() => ({getUsers: vi.fn(), verifyIdToken: vi.fn(), verifyAppCheck: vi.fn()}));
vi.mock("firebase-admin", () => ({auth: () => ({getUsers})}));

type Surface = "bundle" | "refresh";
type Identifier = {uid: string};
interface Person {
  id: string; firstName: string; lastName: string; membershipStatus: string; rank: null;
  email: string; mobileNumber: string; shareContactInfo: boolean; profileReviewedAt: string | null;
}
interface Reply {status: number; headers: IncomingHttpHeaders; body: Buffer; decoded: Buffer; json: any; sse: unknown[]}
interface CallOptions {acceptEncoding?: string; accept?: string; authorization?: string | null; appCheck?: string | null; method?: "POST" | "OPTIONS"; input?: unknown}
const paths: Surface[] = ["bundle", "refresh"];
const sectionId = "aaaaaaaa-1111-4111-8111-111111111111", eventId = "cccccccc-3333-4333-8333-333333333333";
const groupId = "bbbbbbbb-2222-4222-8222-222222222222", callerUid = "invented-compression-caller";
const origin = "https://directory-test.example.invalid";
const sectionQuery = vi.spyOn(data, "serviceGetSectionById"), groupsQuery = vi.spyOn(data, "serviceGetUserAccessGroupsById");
const statusQuery = vi.spyOn(data, "getUserMembershipStatus"), membersQuery = vi.spyOn(data, "getSectionMembers");
const inheritedQuery = vi.spyOn(data, "serviceListUsers"), eventsQuery = vi.spyOn(data, "serviceGetEventsForSection"), eventQuery = vi.spyOn(data, "serviceGetEventById");
const ensureRate = vi.spyOn(data, "ensureCallableRateLimitBucket"), consumeRate = vi.spyOn(data, "consumeCallableRateLimit");
const authority = vi.mocked(getUserSecurityState), info = vi.mocked(logger.info);
const require = createRequire(import.meta.url);
const express = require("express") as typeof import("express");
const sdkLogger = require("firebase-functions/logger") as typeof import("firebase-functions/logger");
const restores: (() => void)[] = [];
const sdkLogRecords: {method: string; values: unknown[]}[] = [];
const blockedNetwork = vi.fn(() => {throw new Error("External access is disabled in HTTP compression tests");});
const nativeRequest = http.request.bind(http);
let server: http.Server, port = 0, sdkApp: App, createdApp = false;
let sdkAppCache: {setApp: (app: App | undefined) => void};
let claims: Record<string, unknown>;

const person = (index: number): Person => ({id: `invented-compression-member-${index}`, firstName: "Synthetic", lastName: `Member ${index}`,
  membershipStatus: "REGULAR", rank: null, email: `invented-compression-${index}@example.invalid`, mobileNumber: "+447700900650",
  shareContactInfo: true, profileReviewedAt: new Date().toISOString()});
const people = (count: number) => Array.from({length: count}, (_, index) => person(index));
const section = (type = "MEMBERS", description = "Invented description") => ({id: sectionId, name: "Invented HTTP directory", type, description,
  isOpenForRegistration: false, allowedUserGroups: null,
  purposeLinks: [{purposes: ["ACCESS"], userGroup: {id: groupId, membershipStatuses: null, subscribable: false}}]});
function setPopulation(rows: Person[], statuses: string[] = [], inherited: Person[] = []) {
  membersQuery.mockResolvedValue({data: {section: {...section(), purposeLinks: [{purposes: ["MEMBER"], userGroup: {
    id: "invented-members", membershipStatuses: statuses, users: rows.map(user => ({user})),
  }}, {purposes: ["MEMBER"], userGroup: {id: "invented-overlap", membershipStatuses: [], users: rows.slice(10, 20).map(user => ({user}))}}]}}} as never);
  inheritedQuery.mockResolvedValue({data: {users: inherited}} as never);
}
const authReply = (ids: Identifier[]) => ({users: [...ids].reverse().map(({uid}) => ({uid, emailVerified: true})), notFound: []});
function responseMembers(reply: Reply): SectionMemberResponse[] {
  const rows = reply.json?.result?.members ?? reply.json?.result?.content?.members;
  expect(rows).toBeInstanceOf(Array);
  return rows as SectionMemberResponse[];
}
function projected(row: Person): SectionMemberResponse {
  const shared = row.shareContactInfo && row.profileReviewedAt !== null;
  return {id: row.id, firstName: row.firstName, lastName: row.lastName, membershipStatus: row.membershipStatus as SectionMemberResponse["membershipStatus"],
    rank: row.rank, sharesContactInfo: shared, email: shared ? row.email : null, mobileNumber: shared ? row.mobileNumber : null};
}
function parseSse(bytes: Buffer): unknown[] {
  return bytes.toString("utf8").split(/\r?\n\r?\n/).flatMap(frame => {
    const lines = frame.split(/\r?\n/).filter(line => line.startsWith("data:"));
    return lines.length ? [JSON.parse(lines.map(line => line.slice(5).trimStart()).join("\n"))] : [];
  });
}
function call(surface: Surface, compressed: boolean, options: CallOptions = {}): Promise<Reply> {
  const method = options.method ?? "POST", args = {sectionId, ...(surface === "bundle" ? {content: "SECTION"} : {})};
  const body = method === "POST" ? Buffer.from(JSON.stringify(options.input ?? {data: args})) : undefined;
  return new Promise((resolve, reject) => {
    const request = http.request({hostname: "127.0.0.1", port, path: `/${surface}/${compressed ? "compressed" : "plain"}`, method,
      headers: {origin, "accept-encoding": options.acceptEncoding ?? "gzip", ...(body ? {"content-type": "application/json", "content-length": body.length} : {}),
        ...(options.accept ? {accept: options.accept} : {}),
        ...(options.authorization === null ? {} : {authorization: options.authorization ?? "Bearer invented-valid-token"}),
        ...(options.appCheck === null ? {} : {"x-firebase-appcheck": options.appCheck ?? "invented-app-check"}),
        ...(method === "OPTIONS" ? {"access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,x-firebase-appcheck"} : {})}}, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.once("error", reject);
      response.once("end", () => {
        try {
          const body = Buffer.concat(chunks), decoded = response.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;
          // SDK 7.2.5 frames SSE when requested but does not set Content-Type.
          const streaming = options.accept === "text/event-stream" || /^text\/event-stream(?:;|$)/.test(response.headers["content-type"] ?? "");
          const sse = streaming ? parseSse(decoded) : [];
          resolve({status: response.statusCode!, headers: response.headers, body, decoded, sse,
            json: streaming ? sse.at(-1) ?? null : decoded.length ? JSON.parse(decoded.toString("utf8")) : null});
        } catch (error) {reject(error);}
      });
    });
    request.once("error", reject); request.setTimeout(10000, () => request.destroy(new Error("Local SDK response did not complete")));
    request.end(body);
  });
}
function sameResponse(plain: Reply, compressed: Reply) {
  expect(compressed.status).toBe(plain.status); expect(compressed.decoded).toEqual(plain.decoded);
  for (const header of ["content-type", "access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers"]) expect(compressed.headers[header]).toEqual(plain.headers[header]);
  expect(compressed.headers["access-control-allow-origin"]).toBe(origin);
}
function expectGzip(reply: Reply) {
  expect(reply.headers["content-encoding"]).toBe("gzip"); expect(Number(reply.headers["content-length"])).toBe(reply.body.length);
  expect(String(reply.headers.vary).split(/,\s*/)).toContain("Accept-Encoding");
  expect(reply.body.length).toBeLessThan(reply.decoded.length);
}
const flush = async () => {for (let index = 0; index < 30; index++) await Promise.resolve();};
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {resolve = done; reject = fail;});
  return {promise, resolve, reject};
}
function heldBatches(rows: Person[]) {
  const expected = Array.from({length: Math.ceil(rows.length / 100)}, (_, index) => rows.slice(index * 100, index * 100 + 100).map(({id}) => ({uid: id})));
  const gates = expected.map(() => deferred<ReturnType<typeof authReply>>());
  let active = 0, peak = 0;
  getUsers.mockImplementation(async (ids: Identifier[]) => {
    const index = getUsers.mock.calls.length - 1;
    if (!gates[index]) throw new Error("Unexpected Auth batch");
    expect(ids).toEqual(expected[index]);
    active++; peak = Math.max(peak, active);
    try {return await gates[index].promise;} finally {active--;}
  });
  return {gates, expected, active: () => active, peak: () => peak,
    release: (index: number) => gates[index].resolve(authReply(expected[index])),
    drain: () => gates.forEach((gate, index) => gate.resolve(authReply(expected[index])))};
}

beforeAll(async () => {
  // Real SDK token-dispatch branches remain in use; only token authority replies
  // are synthetic. No emulator/debug flag skips token verification.
  try {sdkApp = getApp();} catch {
    sdkApp = initializeApp({projectId: "demo-directory-response-compression", credential: {getAccessToken: blockedNetwork}}); createdApp = true;
  }
  const authSpy = vi.spyOn(getAuth(sdkApp), "verifyIdToken").mockImplementation(verifyIdToken);
  const appSpy = vi.spyOn(getAppCheck(sdkApp), "verifyToken").mockImplementation(verifyAppCheck);
  restores.push(() => authSpy.mockRestore(), () => appSpy.mockRestore());
  // Resolve the exact installed SDK's native ESM transports. This selects the
  // test app and captures SDK logs; it never patches global console or bypasses
  // any token-verification branch.
  const sdkLib = path.resolve(path.dirname(require.resolve("firebase-functions")), "..");
  sdkAppCache = await import(pathToFileURL(path.join(sdkLib, "esm/common/app.mjs")).href) as typeof sdkAppCache;
  sdkAppCache.setApp(sdkApp);
  const sdkEsmConsole = (await import(pathToFileURL(path.join(sdkLib, "esm/logger/common.mjs")).href)).UNPATCHED_CONSOLE as Pick<Console, "debug" | "info" | "log" | "warn" | "error">;
  for (const key of ["debug", "info", "log", "warn", "error"] as const) {
    const spy = vi.spyOn(sdkEsmConsole, key).mockImplementation((...values: unknown[]) => {sdkLogRecords.push({method: key, values});});
    restores.push(() => spy.mockRestore());
  }
  // Also retain coverage if the installed SDK resolves its CommonJS entry.
  for (const key of ["debug", "info", "log", "warn", "error", "write"] as const) {
    const spy = vi.spyOn(sdkLogger, key).mockImplementation((...values: unknown[]) => {sdkLogRecords.push({method: key, values});}); restores.push(() => spy.mockRestore());
  }
  const requestSpy = vi.spyOn(http, "request").mockImplementation(((options: http.RequestOptions, callback?: (response: http.IncomingMessage) => void) => {
    if (options.hostname !== "127.0.0.1" || Number(options.port) !== port || port === 0) return blockedNetwork();
    return nativeRequest(options, callback);
  }) as typeof http.request);
  restores.push(() => requestSpy.mockRestore());
  for (const [module, key] of [[http, "get"], [https, "request"], [https, "get"]] as const) {
    const spy = vi.spyOn(module, key).mockImplementation(blockedNetwork); restores.push(() => spy.mockRestore());
  }
  vi.stubGlobal("fetch", blockedNetwork);
  const app = express(); app.use(express.json());
  for (const [surface, callable] of [["bundle", getSectionForUser], ["refresh", getSectionMembersMerged]] as const) {
    app.all(`/${surface}/plain`, callable as never); app.all(`/${surface}/compressed`, withDirectoryResponseCompression(callable) as never);
  }
  server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {server.once("error", reject); server.listen(0, "127.0.0.1", resolve);});
  port = (server.address() as {port: number}).port;
});
beforeEach(() => {
  vi.clearAllMocks(); sdkLogRecords.length = 0; claims = {enabled: true, securityVersion: 1, admin: false};
  verifyIdToken.mockReset().mockImplementation(async (token: string) => {
    if (token !== "invented-valid-token") throw new Error("Invented invalid token");
    return {uid: callerUid, sub: callerUid, email_verified: true, ...claims};
  });
  verifyAppCheck.mockReset().mockImplementation(async (token: string) => {
    if (token !== "invented-app-check") throw new Error("Invented invalid App Check");
    return {appId: "invented-app", token: {app_id: "invented-app"}};
  });
  authority.mockReset().mockImplementation(async ({userId}) => ({data: {userSecurityState: {userId, securityVersion: 1,
    membershipStatus: "REGULAR", desiredEnabled: true, desiredAdmin: false, accessReady: true, adminReady: true,
    syncStatus: "READY", operationId: "invented-operation", user: {membershipStatus: "REGULAR"}}}} as never));
  sectionQuery.mockReset().mockResolvedValue({data: {section: section()}} as never);
  groupsQuery.mockReset().mockResolvedValue({data: {user: {userGroups: [{userGroup: {id: groupId}}]}}} as never);
  statusQuery.mockReset().mockResolvedValue({data: {user: {membershipStatus: "REGULAR"}}} as never);
  ensureRate.mockReset().mockResolvedValue({data: {}} as never); consumeRate.mockReset().mockResolvedValue({data: {}} as never);
  membersQuery.mockReset(); inheritedQuery.mockReset(); setPopulation(people(3));
  eventsQuery.mockReset().mockResolvedValue({data: {section: {events: []}}} as never);
  eventQuery.mockReset().mockResolvedValue({data: {event: null}} as never);
  getUsers.mockReset().mockImplementation(async (ids: Identifier[]) => authReply(ids));
});
afterEach(() => {expect(blockedNetwork).not.toHaveBeenCalled();});
afterAll(async () => {
  if (server) {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));}
  vi.unstubAllGlobals(); for (const restore of restores.reverse()) restore();
  // setApp inspects the current app name, so release its reference while the
  // owned app is still live, then dispose it. Later suites discover normally.
  sdkAppCache?.setApp(undefined);
  if (createdApp) await deleteApp(sdkApp);
});

describe("directory compression around real SDK HTTP and section handlers", () => {
  describe.each(paths)("%s", surface => {
    it("preserves every verified DTO and private contact in source order, with fresh 100-ID batches on every HTTP request", async () => {
      const rows = people(900); rows[0].shareContactInfo = false; rows[6].profileReviewedAt = null;
      setPopulation(rows.slice(0, 600), ["REGULAR"], rows);
      getUsers.mockImplementation(async (ids: Identifier[]) => ({users: [...ids].reverse().filter(({uid}) => Number(uid.split("-").at(-1)) % 3 !== 1)
        .map(({uid}) => ({uid, emailVerified: Number(uid.split("-").at(-1)) % 3 === 0})), notFound: []}));
      const plain = await call(surface, false), compressed = await call(surface, true), identity = await call(surface, true, {acceptEncoding: "identity"});
      sameResponse(plain, compressed); sameResponse(plain, identity); expectGzip(compressed);
      expect(plain.headers["content-encoding"]).toBeUndefined(); expect(identity.headers["content-encoding"]).toBeUndefined();
      const expected = rows.filter((_, index) => index % 3 === 0).map(projected);
      expect(expected).toHaveLength(300);
      for (const result of [plain, compressed, identity]) expect(responseMembers(result)).toEqual(expected);
      expect(responseMembers(compressed)[0]).toMatchObject({sharesContactInfo: false, email: null, mobileNumber: null});
      expect(responseMembers(compressed).find(row => row.id === rows[6].id)).toMatchObject({sharesContactInfo: false, email: null, mobileNumber: null});
      expect(getUsers).toHaveBeenCalledTimes(27);
      for (let request = 0; request < 3; request++) {
        const batches = getUsers.mock.calls.slice(request * 9, (request + 1) * 9).map(([ids]) => ids as Identifier[]);
        expect(batches.map(ids => ids.length)).toEqual(Array(9).fill(100)); expect(batches.flatMap(ids => ids.map(({uid}) => uid))).toEqual(rows.map(row => row.id));
      }
      expect(authority).toHaveBeenCalledTimes(3); expect(verifyIdToken).toHaveBeenCalledTimes(3); expect(verifyAppCheck).toHaveBeenCalledTimes(3);
    });

    it("retains three live Auth slots and independently refills the first free slot before sending gzip", async () => {
      const rows = people(501); setPopulation(rows); const held = heldBatches(rows);
      let settled = false; const pending = call(surface, true).finally(() => {settled = true;});
      try {
        await vi.waitFor(() => expect(getUsers).toHaveBeenCalledTimes(3));
        expect(held.active()).toBe(3); expect(held.peak()).toBe(3);
        for (let index = 2; index < held.expected.length; index++) {
          held.release(index); await vi.waitFor(() => expect(getUsers).toHaveBeenCalledTimes(Math.min(index + 2, held.expected.length)));
          expect(settled).toBe(false);
        }
        held.release(0); await flush(); expect(settled).toBe(false); held.release(1);
        const reply = await pending; expectGzip(reply); expect(responseMembers(reply)).toEqual(rows.map(projected));
        expect(held.peak()).toBe(3); expect(held.active()).toBe(0);
      } finally {held.drain(); await pending;}
    });

    it("stops admission and drains admitted siblings before returning the unchanged failure contract", async () => {
      const rows = people(601); setPopulation(rows); const held = heldBatches(rows);
      let settled = false; const pending = call(surface, true).finally(() => {settled = true;});
      try {
        await vi.waitFor(() => expect(getUsers).toHaveBeenCalledTimes(3));
        held.gates[0].reject(new Error("invented private Auth failure")); await flush();
        expect(getUsers).toHaveBeenCalledTimes(3); expect(settled).toBe(false); expect(info).not.toHaveBeenCalled();
        held.release(1); await flush(); expect(settled).toBe(false); expect(info).not.toHaveBeenCalled();
        held.release(2); const reply = await pending;
        expect(getUsers).toHaveBeenCalledTimes(3); expect(held.active()).toBe(0); expect(reply.headers["content-encoding"]).toBeUndefined();
        if (surface === "bundle") {
          expect(reply.status).toBe(200); expect(reply.json.result.content).toEqual({kind: "MEMBERS", status: "error"});
        } else {expect(reply.status).toBe(500); expect(reply.json.error).toMatchObject({status: "INTERNAL", message: "Internal server error"});}
        expect(reply.decoded.toString("utf8")).not.toContain("invented private Auth failure");
        expect(reply.json).not.toHaveProperty("result.members"); expect(reply.json).not.toHaveProperty("result.content.members");
      } finally {held.drain(); await pending;}
    });

    it.each(["disabled", "stale-version", "revoked-authority", "authority-outage", "section-denied", "rate-limit"] as const)("preserves %s denial before roster Auth work", async reason => {
      if (reason === "disabled") claims.enabled = false;
      if (reason === "stale-version") claims.securityVersion = 0;
      if (reason === "revoked-authority") authority.mockResolvedValue({data: {userSecurityState: null}} as never);
      if (reason === "authority-outage") authority.mockRejectedValue(new Error("invented authority outage"));
      if (reason === "section-denied") groupsQuery.mockResolvedValue({data: {user: {userGroups: []}}} as never);
      if (reason === "rate-limit") consumeRate.mockRejectedValue(new Error("RATE_LIMIT_EXCEEDED"));
      const plain = await call(surface, false), compressed = await call(surface, true); sameResponse(plain, compressed);
      expect(getUsers).not.toHaveBeenCalled(); expect(inheritedQuery).not.toHaveBeenCalled();
      expect(compressed.headers["content-encoding"]).toBeUndefined();
      if (["disabled", "stale-version", "revoked-authority", "authority-outage"].includes(reason)) {expect(sectionQuery).not.toHaveBeenCalled(); expect(membersQuery).not.toHaveBeenCalled();}
      if (reason === "disabled") expect(compressed.json.error).toMatchObject({status: "PERMISSION_DENIED", details: {code: "ACCESS_REVOKED"}});
      if (reason === "stale-version") expect(compressed.json.error).toMatchObject({status: "UNAUTHENTICATED", details: {code: "SESSION_VERSION_STALE"}});
      if (reason === "authority-outage") expect(compressed.json.error.status).toBe("UNAVAILABLE");
    });

    it.each([null, "Bearer invented-invalid-token", "Basic invented-invalid-token"])("keeps missing/invalid SDK Auth rejected (%s)", async authorization => {
      const plain = await call(surface, false, {authorization}), compressed = await call(surface, true, {authorization}); sameResponse(plain, compressed);
      expect(compressed.status).toBe(401); expect(compressed.json.error.status).toBe("UNAUTHENTICATED");
      expect(authority).not.toHaveBeenCalled(); expect(getUsers).not.toHaveBeenCalled();
      expect(sectionQuery).not.toHaveBeenCalled(); expect(consumeRate).not.toHaveBeenCalled();
    });

    it.each([null, "invented-invalid-app-check"])("preserves the local non-enforcing App Check policy (%s)", async appCheck => {
      const plain = await call(surface, false, {appCheck}), compressed = await call(surface, true, {appCheck}); sameResponse(plain, compressed);
      expect(compressed.status).toBe(200); expect(responseMembers(compressed)).toHaveLength(3);
      expect(authority).toHaveBeenCalledTimes(2); expect(verifyIdToken).toHaveBeenCalledTimes(2);
      if (appCheck === null) expect(verifyAppCheck).not.toHaveBeenCalled();
      else {expect(verifyAppCheck).toHaveBeenCalledTimes(2); expect(sdkLogRecords.some(record => record.method === "warn")).toBe(true);}
    });

    it("preserves real SDK SSE framing and leaves streaming uncompressed despite gzip negotiation", async () => {
      const rows = people(201); setPopulation(rows);
      const plain = await call(surface, false, {accept: "text/event-stream"}), compressed = await call(surface, true, {accept: "text/event-stream"});
      sameResponse(plain, compressed); expect(compressed.status).toBe(200);
      // Preserve the installed SDK's absent Content-Type, rather than adding one.
      expect(plain.headers["content-type"]).toBeUndefined(); expect(compressed.headers["content-type"]).toBeUndefined();
      expect(compressed.headers["content-encoding"]).toBeUndefined(); expect(compressed.body).toEqual(plain.body);
      expect(compressed.decoded.length).toBeGreaterThan(1024); expect(compressed.sse).toHaveLength(1);
      expect(responseMembers(compressed)).toEqual(rows.map(projected));
      expect(getUsers).toHaveBeenCalledTimes(6); expect(authority).toHaveBeenCalledTimes(2); expect(verifyIdToken).toHaveBeenCalledTimes(2);
    });

    it("leaves actual SDK preflight empty and unchanged before any authentication or handler work", async () => {
      const plain = await call(surface, false, {method: "OPTIONS"}), compressed = await call(surface, true, {method: "OPTIONS"}); sameResponse(plain, compressed);
      expect(compressed.status).toBe(204); expect(compressed.body.length).toBe(0); expect(compressed.headers["content-encoding"]).toBeUndefined();
      expect(verifyIdToken).not.toHaveBeenCalled(); expect(verifyAppCheck).not.toHaveBeenCalled(); expect(authority).not.toHaveBeenCalled(); expect(getUsers).not.toHaveBeenCalled();
    });

    it("leaves malformed callable envelopes rejected by the real SDK before token/handler work", async () => {
      const plain = await call(surface, false, {input: {wrong: "invented"}}), compressed = await call(surface, true, {input: {wrong: "invented"}}); sameResponse(plain, compressed);
      expect(compressed.status).toBe(400); expect(compressed.json.error.status).toBe("INVALID_ARGUMENT");
      expect(verifyIdToken).not.toHaveBeenCalled(); expect(authority).not.toHaveBeenCalled(); expect(getUsers).not.toHaveBeenCalled();
    });
  });

  it.each(["metadata", "EVENTS", "EVENT"] as const)("preserves small and gzip-eligible %s responses of the same bundle endpoint", async kind => {
    for (const large of [false, true]) {
      const text = large ? "Invented event or section description. ".repeat(150) : "Short invented text";
      sectionQuery.mockResolvedValue({data: {section: section(kind === "metadata" ? "MEMBERS" : "EVENTS", kind === "metadata" ? text : "Short")}} as never);
      const event = {id: eventId, title: "Invented event", details: text, section: {id: sectionId}, ticketTypes: [
        {id: "invented-member-ticket", audience: "MEMBER"}, {id: "invented-organiser-ticket", audience: "ORGANISER_GUEST"},
      ]};
      eventsQuery.mockResolvedValue({data: {section: {events: [{id: eventId, title: text}]}}} as never);
      eventQuery.mockResolvedValue({data: {event}} as never);
      const args = {sectionId, ...(kind === "metadata" ? {} : kind === "EVENTS" ? {content: "SECTION"} : {content: "EVENT", eventId})};
      const plain = await call("bundle", false, {input: {data: args}}), compressed = await call("bundle", true, {input: {data: args}}); sameResponse(plain, compressed);
      expect(compressed.status).toBe(200);
      if (large) expectGzip(compressed); else expect(compressed.headers["content-encoding"]).toBeUndefined();
      if (kind === "metadata") expect(compressed.json.result).not.toHaveProperty("content");
      else expect(compressed.json.result.content).toMatchObject({kind, status: "ready"});
      if (kind === "EVENT") expect(compressed.json.result.content.event.ticketTypes).toEqual([{id: "invented-member-ticket", audience: "MEMBER"}]);
    }
    expect(getUsers).not.toHaveBeenCalled(); expect(membersQuery).not.toHaveBeenCalled(); expect(inheritedQuery).not.toHaveBeenCalled(); expect(consumeRate).not.toHaveBeenCalled();
  });
});
