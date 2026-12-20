import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HOME_CARD_PROTOTYPE_KEY, loadSectionEventSummaries, type HomeCard } from "./prototype";
import {
  captureSectionEventSummaryRead, getFreshSectionEventSummaries,
  rememberSectionEventSummaries, removeSectionEventSummaries,
} from "../../../src/shared/query/sectionEventSummaryCache";
import {
  captureSession, createSessionLifecycle, installSessionRuntime,
  SessionChangedError, suspendPrivateSession,
} from "../../../src/shared/appShell/sessionLifecycle";
import { beginAuthorizationUpdate, resumeAuthorizationReads } from "../../../src/shared/auth/authorizationUpdate";

const transport = vi.hoisted(() => ({ create: vi.fn(), call: vi.fn() }));
vi.mock("../../../src/config/firebase", () => ({ functions: {} }));
vi.mock("../../../src/shared/utils/sessionCallable", () => ({ httpsCallable: transport.create }));

const A = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const canonicalA = A.toLowerCase();
const compactA = canonicalA.replaceAll("-", "");
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const card = (title: string): HomeCard => ({
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", title, location: "Synthetic venue", guestOfHonour: null,
  startDateTime: "2030-01-01T12:00:00Z", endDateTime: "2030-01-01T18:00:00Z",
});
const result = (title = "Current card") => ({ events: [card(title)] });
type Response = ReturnType<typeof result>;
function deferred() {
  let resolve!: (value: { data: Response }) => void;
  const promise = new Promise<{ data: Response }>(done => { resolve = done; });
  return { promise, resolve };
}

let client: QueryClient;
let lifecycle: ReturnType<typeof createSessionLifecycle>;
let uninstall: () => void;
function installIdentity(uid: string) {
  lifecycle = createSessionLifecycle();
  lifecycle.observe(uid);
  uninstall = installSessionRuntime({ lifecycle, queryClient: client, retire: () => lifecycle.retire(), signOut: async () => lifecycle.retire() });
}
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  installIdentity("home-member-a");
  transport.create.mockReset().mockReturnValue(transport.call);
  transport.call.mockReset().mockResolvedValue({ data: result() });
});
afterEach(() => {
  resumeAuthorizationReads(captureSession());
  client.clear();
  uninstall();
  vi.restoreAllMocks();
});

describe("measurement-only distinct Home card cache", () => {
  it("uses a distinct prefix and cannot seed or replace a complete section list", async () => {
    const scope = captureSectionEventSummaryRead(client, A);
    const complete = { events: [{ ...card("Complete list card"), details: "Full historical description", sponsors: null,
      bookingStartDateTime: "2029-01-01T00:00:00Z", bookingEndDateTime: "2029-12-01T00:00:00Z", maxGuestsWithoutModeratorApproval: 0 }] };
    rememberSectionEventSummaries(client, complete, scope);

    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.create).toHaveBeenCalledExactlyOnceWith({}, "getHomeEventCardsForUser");
    expect(transport.call).toHaveBeenCalledExactlyOnceWith({ sectionId: canonicalA });
    expect(getFreshSectionEventSummaries(client, A)).toEqual(complete);
    const keys = client.getQueryCache().getAll().map(query => query.queryKey);
    expect(keys.filter(key => key[0] === HOME_CARD_PROTOTYPE_KEY[0])).toHaveLength(1);
    expect(keys.filter(key => key[0] === "sectionEventSummaries")).toHaveLength(1);
  });

  it("shares canonical concurrent and warm reads without making a complete-list cache entry", async () => {
    const pending = deferred();
    transport.call.mockReturnValueOnce(pending.promise);
    const first = loadSectionEventSummaries(client, A);
    const second = loadSectionEventSummaries(client, compactA);
    await vi.waitFor(() => expect(transport.call).toHaveBeenCalledOnce());
    pending.resolve({ data: result() });
    await expect(Promise.all([first, second])).resolves.toEqual([result(), result()]);
    await expect(loadSectionEventSummaries(client, canonicalA)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledExactlyOnceWith({ sectionId: canonicalA });
    expect(getFreshSectionEventSummaries(client, A)).toBeUndefined();
    expect(client.getQueryCache().getAll().every(query => query.queryKey[0] === HOME_CARD_PROTOTYPE_KEY[0])).toBe(true);
  });

  it("expires after thirty seconds and keeps different sections separate", async () => {
    let now = 100_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await loadSectionEventSummaries(client, A);
    now += 29_999;
    await loadSectionEventSummaries(client, A);
    expect(transport.call).toHaveBeenCalledOnce();
    now += 1;
    await loadSectionEventSummaries(client, A);
    await loadSectionEventSummaries(client, B);
    expect(transport.call).toHaveBeenCalledTimes(3);
    expect(transport.call).toHaveBeenLastCalledWith({ sectionId: B });
  });

  it("rejects a retired cached owner and reads current cards despite an otherwise fresh key", async () => {
    transport.call.mockResolvedValueOnce({ data: result("Old card") });
    await loadSectionEventSummaries(client, A);
    removeSectionEventSummaries(client);
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
    await expect(loadSectionEventSummaries(client, compactA)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
  });

  it("discards a response completing after its borrowed revision is retired", async () => {
    const old = deferred();
    transport.call.mockReturnValueOnce(old.promise);
    const pending = loadSectionEventSummaries(client, A).catch(error => error);
    await vi.waitFor(() => expect(transport.call).toHaveBeenCalledOnce());
    removeSectionEventSummaries(client);
    old.resolve({ data: result("Obsolete card") });
    expect(await pending).toBeInstanceOf(SessionChangedError);
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
  });

  it("detaches a cold pending owner on revision retirement before a newer read can coalesce onto it", async () => {
    const old = deferred();
    transport.call.mockReturnValueOnce(old.promise);
    const first = loadSectionEventSummaries(client, A).catch(error => error);
    await vi.waitFor(() => expect(transport.call).toHaveBeenCalledOnce());
    removeSectionEventSummaries(client);
    const second = loadSectionEventSummaries(client, compactA);
    await vi.waitFor(() => expect(transport.call).toHaveBeenCalledTimes(2));
    await expect(second).resolves.toEqual(result());
    old.resolve({ data: result("Superseded card") });
    expect(await first).toBeInstanceOf(Error);
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
  });

  it.each(["retired", "suspended"] as const)("refuses even a warm hit when the session is %s", async mode => {
    await loadSectionEventSummaries(client, A);
    if (mode === "retired") lifecycle.retire();
    else suspendPrivateSession(captureSession());
    await expect(loadSectionEventSummaries(client, A)).rejects.toBeInstanceOf(SessionChangedError);
    expect(transport.call).toHaveBeenCalledOnce();
  });

  it("does not reuse a previous identity's cards even in the same test QueryClient", async () => {
    transport.call.mockResolvedValueOnce({ data: result("First identity card") });
    await loadSectionEventSummaries(client, A);
    uninstall();
    installIdentity("home-member-b");
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
    expect(client.getQueryCache().getAll().filter(query => query.queryKey[0] === HOME_CARD_PROTOTYPE_KEY[0])).toHaveLength(2);
  });

  it("rejects an old session's pending response after the document is retired", async () => {
    const old = deferred();
    transport.call.mockReturnValueOnce(old.promise);
    const pending = loadSectionEventSummaries(client, A).catch(error => error);
    await vi.waitFor(() => expect(transport.call).toHaveBeenCalledOnce());
    lifecycle.retire();
    old.resolve({ data: result("Retired account card") });
    expect(await pending).toBeInstanceOf(SessionChangedError);
  });

  it("waits for an own-authority update and bypasses its old epoch's warm cards", async () => {
    await loadSectionEventSummaries(client, A);
    const update = beginAuthorizationUpdate(captureSession());
    const pending = loadSectionEventSummaries(client, A);
    await Promise.resolve();
    expect(transport.call).toHaveBeenCalledOnce();
    update.finish(true);
    await expect(pending).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
  });

  it("rejects a response crossing an authorization epoch even when the same UID remains", async () => {
    const old = deferred();
    transport.call.mockReturnValueOnce(old.promise);
    const pending = loadSectionEventSummaries(client, A).catch(error => error);
    await vi.waitFor(() => expect(transport.call).toHaveBeenCalledOnce());
    const update = beginAuthorizationUpdate(captureSession());
    update.finish(true);
    old.resolve({ data: result("Old authority card") });
    expect(await pending).toBeInstanceOf(SessionChangedError);
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
  });

  it("keeps warm cards blocked after failed token recovery until explicit authorization recovery", async () => {
    await loadSectionEventSummaries(client, A);
    const session = captureSession();
    beginAuthorizationUpdate(session).finish(false, true);
    await expect(loadSectionEventSummaries(client, A)).rejects.toBeInstanceOf(SessionChangedError);
    expect(transport.call).toHaveBeenCalledOnce();
    resumeAuthorizationReads(session);
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed forced refresh truthful and allows a new explicit read without stale fallback", async () => {
    transport.call.mockResolvedValueOnce({ data: result("Previously cached card") });
    await loadSectionEventSummaries(client, A);
    transport.call.mockRejectedValueOnce(new Error("offline"));
    await expect(loadSectionEventSummaries(client, A, { force: true })).rejects.toThrow("offline");
    await expect(loadSectionEventSummaries(client, A)).resolves.toEqual(result());
    expect(transport.call).toHaveBeenCalledTimes(3);
    expect(getFreshSectionEventSummaries(client, A)).toBeUndefined();
  });
});
