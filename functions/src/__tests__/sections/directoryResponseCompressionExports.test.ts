import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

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
const forbidden = [
  vi.spyOn(http, "request").mockImplementation(failNetwork),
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

beforeAll(async () => {
  vi.stubGlobal("fetch", failNetwork);
  vi.stubEnv("GCLOUD_PROJECT", "demo-directory-compression");
  vi.stubEnv("FIREBASE_CONFIG", JSON.stringify({ projectId: "demo-directory-compression" }));
  admin = await import("firebase-admin");
  previousApps = new Set(admin.apps.filter(app => app !== null).map(app => app.name));
  entry = await import("../../index");
  sections = await import("../../sections");
});

afterAll(async () => {
  try {
    expect(failNetwork).not.toHaveBeenCalled();
    expect(secretRead).not.toHaveBeenCalled();
  } finally {
    if (admin) await Promise.all(admin.apps.filter(app => app !== null && !previousApps.has(app.name)).map(app => app!.delete()));
    forbidden.forEach(spy => spy.mockRestore());
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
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
});
