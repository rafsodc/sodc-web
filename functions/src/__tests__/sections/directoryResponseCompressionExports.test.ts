import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { getAuth } from "firebase-admin/auth";
import { getAppCheck } from "firebase-admin/app-check";
import * as data from "@dataconnect/admin-generated";
import { getUserSecurityState } from "../../securityRepository";

const { secretRead } = vi.hoisted(() => ({ secretRead: vi.fn(() => { throw new Error("Unexpected secret payload read"); }) }));
vi.unmock("firebase-admin");
vi.mock("firebase-functions/params", async (importOriginal) => {
  const actual = await importOriginal<typeof import("firebase-functions/params")>();
  return {
    ...actual,
    defineSecret: (name: string) => {
      const secret = actual.defineSecret(name);
      Object.defineProperty(secret, "value", { value: secretRead });
      return secret;
    },
  };
});

const failNetwork = vi.fn(() => { throw new Error("Unexpected network access"); });
const nativeRequest = http.request.bind(http);
const require = createRequire(import.meta.url);
const express = require("express") as typeof import("express");
let port = 0;
const requestPaths = new Set(["/getSectionForUser", "/getSectionMembersMerged"]);
const forbidden = [
  vi.spyOn(http, "request").mockImplementation(((options: http.RequestOptions, callback?: (response: http.IncomingMessage) => void) => {
    if (!port || options.hostname !== "127.0.0.1" || Number(options.port) !== port || options.method !== "POST" || !requestPaths.has(String(options.path))) return failNetwork();
    return nativeRequest(options, callback);
  }) as typeof http.request),
  vi.spyOn(https, "request").mockImplementation(failNetwork),
  vi.spyOn(http, "get").mockImplementation(failNetwork),
  vi.spyOn(https, "get").mockImplementation(failNetwork),
  vi.spyOn(net, "connect").mockImplementation(failNetwork),
  vi.spyOn(tls, "connect").mockImplementation(failNetwork),
];
let entry: typeof import("../../index");
let sections: typeof import("../../sections");
let admin: typeof import("firebase-admin");
let previousApps: Set<string>;
let server: http.Server;
let sdkAppCache: { setApp: (app: unknown) => void };
const restores: (() => void)[] = [];
const capturedSdkLogs = vi.fn();
const verifyIdToken = vi.fn(), verifyAppCheck = vi.fn(), getUsers = vi.fn();
const sectionId = "aaaaaaaa-1111-4111-8111-111111111111", accessGroupId = "bbbbbbbb-2222-4222-8222-222222222222";
const callerUid = "invented-export-compression-caller", origin = "https://export-test.example.invalid";
const section = { id: sectionId, name: "Invented exported directory", type: "MEMBERS", description: "Invented test section",
  isOpenForRegistration: false, allowedUserGroups: null,
  purposeLinks: [{ purposes: ["ACCESS"], userGroup: { id: accessGroupId, membershipStatuses: null, subscribable: false } }] };
const members = Array.from({ length: 101 }, (_, index) => ({ id: `invented-export-member-${index}`, firstName: "Synthetic", lastName: `Member ${index}`,
  membershipStatus: "REGULAR", rank: null, email: `invented-export-${index}@example.invalid`, mobileNumber: "+447700900650",
  shareContactInfo: index !== 0, profileReviewedAt: new Date().toISOString() }));
const sectionQuery = vi.spyOn(data, "serviceGetSectionById"), groupsQuery = vi.spyOn(data, "serviceGetUserAccessGroupsById");
const statusQuery = vi.spyOn(data, "getUserMembershipStatus"), membersQuery = vi.spyOn(data, "getSectionMembers");
const inheritedQuery = vi.spyOn(data, "serviceListUsers"), ensureRate = vi.spyOn(data, "ensureCallableRateLimitBucket"), consumeRate = vi.spyOn(data, "consumeCallableRateLimit");
const authority = vi.mocked(getUserSecurityState);

function post(name: "getSectionForUser" | "getSectionMembersMerged", encoding: "identity" | "gzip") {
  const body = Buffer.from(JSON.stringify({ data: { sectionId, ...(name === "getSectionForUser" ? { content: "SECTION" } : {}) } }));
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request({ hostname: "127.0.0.1", port, path: `/${name}`, method: "POST", agent: false,
      headers: { origin, "content-type": "application/json", "content-length": body.length, "accept-encoding": encoding,
        authorization: "Bearer invented-export-auth", "x-firebase-appcheck": "invented-export-app-check" } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk))); response.once("error", reject);
      response.once("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.once("error", reject); request.setTimeout(10000, () => request.destroy(new Error("Local exported SDK response did not complete")));
    request.end(body);
  });
}

beforeAll(async () => {
  vi.stubGlobal("fetch", failNetwork);
  vi.stubEnv("GCLOUD_PROJECT", "demo-directory-compression");
  vi.stubEnv("FIREBASE_CONFIG", JSON.stringify({ projectId: "demo-directory-compression" }));
  admin = await import("firebase-admin");
  previousApps = new Set(admin.apps.filter(app => app !== null).map(app => app.name));
  entry = await import("../../index");
  sections = await import("../../sections");
  const sdkApp = admin.app(), sdkAuth = getAuth(sdkApp);
  expect(admin.auth()).toBe(sdkAuth);
  const tokenSpy = vi.spyOn(sdkAuth, "verifyIdToken").mockImplementation(verifyIdToken);
  const usersSpy = vi.spyOn(sdkAuth, "getUsers").mockImplementation(getUsers);
  const appCheckSpy = vi.spyOn(getAppCheck(sdkApp), "verifyToken").mockImplementation(verifyAppCheck);
  restores.push(() => tokenSpy.mockRestore(), () => usersSpy.mockRestore(), () => appCheckSpy.mockRestore());
  // Capture the exact SDK's logging transports, never the global console.
  const sdkLib = path.resolve(path.dirname(require.resolve("firebase-functions")), "..");
  sdkAppCache = await import(pathToFileURL(path.join(sdkLib, "esm/common/app.mjs")).href) as typeof sdkAppCache;
  sdkAppCache.setApp(sdkApp);
  const sdkConsole = (await import(pathToFileURL(path.join(sdkLib, "esm/logger/common.mjs")).href)).UNPATCHED_CONSOLE as Pick<Console, "debug" | "info" | "log" | "warn" | "error">;
  for (const key of ["debug", "info", "log", "warn", "error"] as const) {
    const spy = vi.spyOn(sdkConsole, key).mockImplementation(capturedSdkLogs); restores.push(() => spy.mockRestore());
  }
  const sdkCjsLogger = require("firebase-functions/logger") as typeof import("firebase-functions/logger");
  for (const key of ["debug", "info", "log", "warn", "error", "write"] as const) {
    const spy = vi.spyOn(sdkCjsLogger, key).mockImplementation(capturedSdkLogs); restores.push(() => spy.mockRestore());
  }
  const app = express(); app.use(express.json());
  // Mount the public entry-point exports themselves. Reapplying the helper here
  // would conceal a forwarding-only export with copied SDK metadata.
  app.post("/getSectionForUser", entry.getSectionForUser as never);
  app.post("/getSectionMembersMerged", entry.getSectionMembersMerged as never);
  server = http.createServer(app);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  port = (server.address() as { port: number }).port;
});

beforeEach(() => {
  verifyIdToken.mockReset().mockImplementation(async (token: string) => {
    expect(token).toBe("invented-export-auth");
    return { uid: callerUid, sub: callerUid, enabled: true, securityVersion: 1, admin: false };
  });
  verifyAppCheck.mockReset().mockImplementation(async (token: string) => {
    expect(token).toBe("invented-export-app-check"); return { appId: "invented-export-app", token: { app_id: "invented-export-app" } };
  });
  getUsers.mockReset().mockImplementation(async (ids: { uid: string }[]) => ({ users: [...ids].reverse().map(({ uid }) => ({ uid, emailVerified: true })), notFound: [] }));
  authority.mockReset().mockImplementation(async ({ userId }) => ({ data: { userSecurityState: { userId, securityVersion: 1,
    membershipStatus: "REGULAR", desiredEnabled: true, desiredAdmin: false, accessReady: true, adminReady: true,
    syncStatus: "READY", operationId: "invented-export-operation", user: { membershipStatus: "REGULAR" } } } } as never));
  sectionQuery.mockReset().mockResolvedValue({ data: { section } } as never);
  groupsQuery.mockReset().mockResolvedValue({ data: { user: { userGroups: [{ userGroup: { id: accessGroupId } }] } } } as never);
  statusQuery.mockReset().mockResolvedValue({ data: { user: { membershipStatus: "REGULAR" } } } as never);
  membersQuery.mockReset().mockResolvedValue({ data: { section: { ...section, purposeLinks: [{ purposes: ["MEMBER"], userGroup: {
    id: "invented-export-members", membershipStatuses: [], users: members.map(user => ({ user })),
  } }] } } } as never);
  inheritedQuery.mockReset().mockResolvedValue({ data: { users: [] } } as never);
  ensureRate.mockReset().mockResolvedValue({ data: {} } as never); consumeRate.mockReset().mockResolvedValue({ data: {} } as never);
});

afterAll(async () => {
  try {
    expect(failNetwork).not.toHaveBeenCalled();
    expect(secretRead).not.toHaveBeenCalled();
  } finally {
    try {
      if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
      // The SDK inspects the cached app's name, so release it before deletion.
      sdkAppCache?.setApp(undefined);
      if (admin) await Promise.all(admin.apps.filter(app => app !== null && !previousApps.has(app.name)).map(app => app!.delete()));
    } finally {
      for (const restore of restores.reverse()) restore();
      forbidden.forEach(spy => spy.mockRestore());
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  }
});

describe("actual Functions compression exports", () => {
  it("wraps exactly the two public directory callables, leaving every other section export alone", () => {
    const compressed = new Set(["getSectionForUser", "getSectionMembersMerged"]);
    for (const [name, original] of Object.entries(sections)) {
      const exported = entry[name as keyof typeof entry];
      if (compressed.has(name)) expect(exported, name).not.toBe(original);
      else expect(exported, name).toBe(original);
    }
    expect(typeof entry.getSectionForUser).toBe("function");
    expect(typeof entry.getSectionMembersMerged).toBe("function");
  });

  it.each(["getSectionForUser", "getSectionMembersMerged"] as const)("preserves every %s SDK descriptor, run and stream reference", name => {
    const original = sections[name], exported = entry[name];
    expect(Object.getOwnPropertyDescriptors(exported)).toEqual(Object.getOwnPropertyDescriptors(original));
    expect(exported.__endpoint).toBe(original.__endpoint);
    expect(exported.run).toBe(original.run);
    expect(exported.stream).toBe(original.stream);
  });

  it("keeps the full 85-endpoint inventory and target configuration", () => {
    const endpointRows = Object.entries(entry).filter(([, value]) => typeof value === "function" && "__endpoint" in value);
    expect(endpointRows).toHaveLength(85);
    for (const name of ["getSectionForUser", "getSectionMembersMerged"] as const) {
      expect(entry[name].__endpoint).toEqual(sections[name].__endpoint);
      expect(entry[name].__endpoint).toMatchObject({ platform: "gcfv2", region: ["europe-west2"], callableTrigger: {} });
    }
  });

  it.each(["getSectionForUser", "getSectionMembersMerged"] as const)("really compresses native HTTP responses from the public %s export", async name => {
    const identity = await post(name, "identity"), gzip = await post(name, "gzip");
    expect(identity.status).toBe(200); expect(gzip.status).toBe(200);
    expect(identity.headers["content-encoding"]).toBeUndefined(); expect(identity.body.length).toBeGreaterThan(1024);
    expect(gzip.headers["content-encoding"]).toBe("gzip"); expect(gzip.body.length).toBeLessThan(identity.body.length);
    expect(Number(gzip.headers["content-length"])).toBe(gzip.body.length);
    expect(String(gzip.headers.vary).split(/,\s*/)).toContain("Accept-Encoding");
    expect(gzip.headers["content-type"]).toBe(identity.headers["content-type"]); expect(gzip.headers["access-control-allow-origin"]).toBe(origin);
    const decoded = gunzipSync(gzip.body); expect(decoded).toEqual(identity.body);
    const response = JSON.parse(decoded.toString("utf8"));
    const expected = members.map(row => ({ id: row.id, firstName: row.firstName, lastName: row.lastName, membershipStatus: row.membershipStatus,
      rank: null, sharesContactInfo: row.shareContactInfo, email: row.shareContactInfo ? row.email : null, mobileNumber: row.shareContactInfo ? row.mobileNumber : null }));
    expect(name === "getSectionForUser" ? response.result.content.members : response.result.members).toEqual(expected);
    expect(getUsers.mock.calls.map(([ids]) => ids.length)).toEqual([100, 1, 100, 1]);
    expect(getUsers.mock.calls.flatMap(([ids]) => ids.map(({ uid }: { uid: string }) => uid))).toEqual([...members, ...members].map(row => row.id));
    expect(authority).toHaveBeenCalledTimes(2); expect(verifyIdToken).toHaveBeenCalledTimes(2); expect(verifyAppCheck).toHaveBeenCalledTimes(2);
    expect(consumeRate).toHaveBeenCalledTimes(2);
  });
});
