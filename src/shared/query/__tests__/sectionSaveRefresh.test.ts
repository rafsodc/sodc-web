import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver, hashKey } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { executeQuery, getDataConnect, queryRef, type DataConnect } from "firebase/data-connect";
import {
  captureSession, createSessionLifecycle, installSessionRuntime,
  SessionChangedError, suspendPrivateSession,
} from "../../appShell/sessionLifecycle";
import { beginAuthorizationUpdate, resumeAuthorizationReads } from "../../auth/authorizationUpdate";
import { dataConnectQueryKey, dataConnectQueryOptions, DataConnectReadSupersededError, refreshDataConnectQuery } from "../authoritativeDataConnect";
import { captureSectionSaveRefresh, refreshSavedSection } from "../sectionSaveRefresh";
import {
  captureSectionEventSummaryRead, rememberSectionEventSummaries, SECTION_EVENT_SUMMARIES_KEY,
} from "../sectionEventSummaryCache";

// Keep the installed SDK's own cache and real TanStack scheduling. Only its
// transport is replaced; no refresh helper or generated query is mocked.
vi.unmock("firebase/data-connect");
type Value = { value: string };
type TransportResult = { data: Value; extensions: object };
type TestDataConnect = DataConnect & {
  _transportClass: new () => {
    invokeQuery: (name: string, variables: unknown) => Promise<TransportResult>;
    _setCallerSdkType: () => void;
  };
};
type Boundary = "retire" | "replace" | "suspend" | "epoch" | "blocked";
const SECTION = "a1111111-1111-4111-8111-111111111111";
const SECOND_SECTION = "b2222222-2222-4222-8222-222222222222";
const apps: FirebaseApp[] = [];
const clients: QueryClient[] = [];
const lifecycles: ReturnType<typeof createSessionLifecycle>[] = [];
const releases: Array<() => void> = [];
const drains: Array<() => void> = [];
const pendingOutcomes: Array<Promise<unknown>> = [];
const observerReleases: Array<() => void> = [];
let nextApp = 0;
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhr = vi.fn(() => { throw new Error("unexpected-network"); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const response = (value: string): TransportResult => ({ data: { value }, extensions: {} });
function context(read: (name: string, variables: unknown) => Promise<TransportResult>) {
  const app = initializeApp({ projectId: "offline-section-refresh", apiKey: "fake" }, `section-refresh-${nextApp++}`);
  apps.push(app);
  const dc = getDataConnect(app, { connector: "offline", service: "offline", location: "europe-west2" }) as TestDataConnect;
  dc._transportClass = class { invokeQuery = read; _setCallerSdkType() { /* SDK metadata only. */ } };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  clients.push(client);
  return { dc, client };
}
function session(client: QueryClient, uid = "member-a") {
  const owner = createSessionLifecycle(); owner.observe(uid); lifecycles.push(owner);
  releases.push(installSessionRuntime({ lifecycle: owner, queryClient: client,
    retire: () => owner.retire(), signOut: async () => owner.retire() }));
  return owner;
}
function changeOwner(boundary: Boundary, owner: ReturnType<typeof createSessionLifecycle>, client: QueryClient) {
  if (boundary === "retire") owner.retire();
  else if (boundary === "replace") { owner.retire(); session(client, "member-b"); }
  else if (boundary === "suspend") suspendPrivateSession(captureSession());
  else beginAuthorizationUpdate(captureSession()).finish(true, boundary === "blocked");
}
function seedSummary(client: QueryClient) {
  const summary = captureSectionEventSummaryRead(client, SECTION);
  rememberSectionEventSummaries(client, { events: [] }, summary);
  return summary;
}
function outcome(promise: Promise<unknown>) {
  const settled = promise.catch(error => error); pendingOutcomes.push(settled); return settled;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
});
afterEach(async () => {
  try {
    drains.splice(0).forEach(release => release());
    await Promise.all(pendingOutcomes.splice(0));
    observerReleases.splice(0).forEach(release => release());
    resumeAuthorizationReads(captureSession());
    lifecycles.splice(0).forEach(owner => owner.retire());
    releases.splice(0).reverse().forEach(release => release());
    clients.splice(0).forEach(client => client.clear());
    await Promise.all(apps.splice(0).map(deleteApp));
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(unexpectedXhr).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

describe("saved section refresh ownership and cached projection scope", () => {
  it("refreshes every cached projection and exact section-ID alias, including inactive SDK caches", async () => {
    let version = "before";
    const transport = vi.fn(async (name: string, variables: unknown) => response(`${version}:${name}:${JSON.stringify(variables ?? null)}`));
    const { dc, client } = context(transport); session(client);
    const refs = [
      ...["GetSectionsForUser", "ListSections", "GetMyAnnouncementPreferences", "GetUserAccessGroups"].map(name => queryRef<Value>(dc, name)),
      ...[SECTION, SECTION.toUpperCase(), SECOND_SECTION].map(id => queryRef<Value, { id: string }>(dc, "GetSectionById", { id })),
    ];
    for (const ref of refs) await client.fetchQuery(dataConnectQueryOptions(ref));
    const unrelated = queryRef<Value>(dc, "GetUnrelatedValue");
    client.setQueryData(dataConnectQueryKey(unrelated), { value: "unrelated" });
    expect(client.getQueryCache().getAll().every(query => query.getObserversCount() === 0)).toBe(true);
    expect(transport).toHaveBeenCalledTimes(refs.length);
    const saved = captureSectionSaveRefresh(client, dc);
    version = "after";
    expect((await executeQuery(refs[0])).data.value).toMatch(/^before:/);
    expect(transport).toHaveBeenCalledTimes(refs.length);

    await refreshSavedSection(saved);

    expect(transport).toHaveBeenCalledTimes(refs.length * 2);
    const refreshed = transport.mock.calls.slice(refs.length).map(([name, variables]) => hashKey([name, variables ?? null])).sort();
    expect(refreshed).toEqual(refs.map(ref => hashKey(dataConnectQueryKey(ref))).sort());
    for (const ref of refs) {
      const expected = { value: `after:${ref.name}:${JSON.stringify(ref.variables ?? null)}` };
      expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual(expected);
      expect((await executeQuery(ref)).data).toEqual(expected);
    }
    expect(transport).toHaveBeenCalledTimes(refs.length * 2);
    expect(client.getQueryData(dataConnectQueryKey(unrelated))).toEqual({ value: "unrelated" });
  });

  it("retires summaries without inventing cold queries or reading unrelated cached resources", async () => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport); session(client);
    const summary = seedSummary(client);
    client.setQueryData(["GetEventById", { id: SECTION }], { value: "event preserved" });
    client.setQueryData(["unrelated"], "preserved");
    await refreshSavedSection(captureSectionSaveRefresh(client, dc));
    expect(transport).not.toHaveBeenCalled();
    expect(client.getQueryData(summary.queryKey)).toBeUndefined();
    expect(client.getQueryData(["GetEventById", { id: SECTION }])).toEqual({ value: "event preserved" });
    expect(client.getQueryData(["unrelated"])).toBe("preserved");
    expect(client.getQueryCache().getAll()).toHaveLength(2);
  });

  it("does not reinterpret malformed known-name query keys as supported generated readers", async () => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport); session(client);
    const keys = [["GetSectionsForUser"], ["GetSectionsForUser", { id: SECTION }],
      ["ListSections", null, "extra"], ["GetSectionById", null], ["GetSectionById", { id: SECTION, extra: true }]];
    keys.forEach(key => client.setQueryData(key, "preserved"));
    await refreshSavedSection(captureSectionSaveRefresh(client, dc));
    expect(transport).not.toHaveBeenCalled();
    keys.forEach(key => expect(client.getQueryData(key)).toBe("preserved"));
  });

  it("does not recreate a supported cached query removed while its cancellation is awaited", async () => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport); session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser"), key = dataConnectQueryKey(ref);
    client.setQueryData(key, { value: "before" });
    const saved = captureSectionSaveRefresh(client, dc), cancel = client.cancelQueries.bind(client);
    const spy = vi.spyOn(client, "cancelQueries").mockImplementationOnce(async filters => {
      await cancel(filters);
      client.removeQueries({ queryKey: key, exact: true });
    });
    try {
      await refreshSavedSection(saved);
      expect(spy).toHaveBeenCalledOnce();
      expect(transport).not.toHaveBeenCalled();
      expect(client.getQueryState(key)).toBeUndefined();
      expect(client.getQueryCache().find({ queryKey: key, exact: true })).toBeUndefined();
    } finally { spy.mockRestore(); }
  });

  it("marks a disabled cached ListSections observer stale without dispatch and refreshes when it is enabled", async () => {
    const gate = deferred<TransportResult>(), entered = deferred<void>();
    drains.push(() => gate.resolve(response("after")));
    let holdRead = false;
    const transport = vi.fn(() => {
      if (!holdRead) return Promise.resolve(response("unexpected disabled dispatch"));
      entered.resolve(); return gate.promise;
    });
    const { dc, client } = context(transport); session(client);
    const ref = queryRef<Value>(dc, "ListSections"), options = dataConnectQueryOptions(ref);
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const observer = new QueryObserver(client, { ...options, enabled: false });
    const unsubscribe = observer.subscribe(() => {});
    observerReleases.push(() => { unsubscribe(); observer.destroy(); });
    const summary = seedSummary(client);

    await refreshSavedSection(captureSectionSaveRefresh(client, dc));

    expect(transport).not.toHaveBeenCalled();
    expect(client.getQueryData(summary.queryKey)).toBeUndefined();
    expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "before" });
    expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(true);
    holdRead = true;
    observer.setOptions({ ...options, enabled: true });
    await entered.promise;
    expect(transport).toHaveBeenCalledOnce();
    gate.resolve(response("after"));
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual({ value: "after" }));
    expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(false);
  });

  it("marks a cached static observer stale without dispatch and permits a later explicit server read", async () => {
    const gate = deferred<TransportResult>(), entered = deferred<void>();
    drains.push(() => gate.resolve(response("after")));
    let holdRead = false;
    const transport = vi.fn(() => {
      if (!holdRead) return Promise.resolve(response("unexpected static dispatch"));
      entered.resolve(); return gate.promise;
    });
    const { dc, client } = context(transport); session(client);
    const ref = queryRef<Value>(dc, "ListSections");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const observer = new QueryObserver(client, { ...dataConnectQueryOptions(ref), staleTime: "static" });
    const unsubscribe = observer.subscribe(() => {});
    observerReleases.push(() => { unsubscribe(); observer.destroy(); });
    const summary = seedSummary(client);

    await refreshSavedSection(captureSectionSaveRefresh(client, dc));

    expect(transport).not.toHaveBeenCalled();
    expect(client.getQueryData(summary.queryKey)).toBeUndefined();
    expect(observer.getCurrentResult().data).toEqual({ value: "before" });
    expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(true);
    holdRead = true;
    const pending = refreshDataConnectQuery(client, ref);
    pendingOutcomes.push(pending.catch(error => error));
    await entered.promise;
    expect(transport).toHaveBeenCalledOnce();
    gate.resolve(response("after"));
    await expect(pending).resolves.toEqual({ value: "after" });
    expect(observer.getCurrentResult().data).toEqual({ value: "after" });
    expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(false);
  });

  it("does not dispatch when invalidation notification disables a previously enabled observer", async () => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport); session(client);
    const ref = queryRef<Value>(dc, "ListSections"), options = dataConnectQueryOptions(ref);
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const observer = new QueryObserver(client, { ...options, enabled: true });
    const unsubscribeObserver = observer.subscribe(() => {});
    observerReleases.push(() => { unsubscribeObserver(); observer.destroy(); });
    let disabled = false;
    const unsubscribeCache = client.getQueryCache().subscribe(event => {
      if (event.type !== "updated" || event.query.queryKey[0] !== ref.name || event.action.type !== "invalidate") return;
      unsubscribeCache(); disabled = true;
      observer.setOptions({ ...options, enabled: false });
    });
    try {
      await refreshSavedSection(captureSectionSaveRefresh(client, dc));
      expect(disabled).toBe(true);
      expect(transport).not.toHaveBeenCalled();
      expect(observer.getCurrentResult().data).toEqual({ value: "before" });
      expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(true);
    } finally { unsubscribeCache(); }
  });

  it("rechecks observer eligibility at SDK dispatch after a fetch notification disables it", async () => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport); session(client);
    const ref = queryRef<Value>(dc, "ListSections"), options = dataConnectQueryOptions(ref);
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const observer = new QueryObserver(client, { ...options, enabled: true });
    const unsubscribeObserver = observer.subscribe(() => {});
    observerReleases.push(() => { unsubscribeObserver(); observer.destroy(); });
    const summary = seedSummary(client);
    let disabledAtFetch = false;
    const unsubscribeCache = client.getQueryCache().subscribe(event => {
      if (event.type !== "updated" || event.query.queryKey[0] !== ref.name || event.action.type !== "fetch") return;
      unsubscribeCache(); disabledAtFetch = true;
      observer.setOptions({ ...options, enabled: false });
    });
    try {
      await expect(refreshSavedSection(captureSectionSaveRefresh(client, dc))).rejects.toBeInstanceOf(DataConnectReadSupersededError);
      expect(disabledAtFetch).toBe(true);
      expect(transport).not.toHaveBeenCalled();
      expect(client.getQueryData(summary.queryKey)).toBeUndefined();
      expect(observer.getCurrentResult().data).toEqual({ value: "before" });
      const state = client.getQueryState(dataConnectQueryKey(ref));
      expect(state?.isInvalidated).toBe(true);
      expect(state?.error).toBeInstanceOf(DataConnectReadSupersededError);
      expect(state?.fetchStatus).toBe("idle");
    } finally { unsubscribeCache(); }
  });

  it("retires summaries before a failed server refresh and never lets an old bundle reseed them", async () => {
    const failure = new Error("saved change read unavailable");
    const transport = vi.fn().mockRejectedValue(failure);
    const { dc, client } = context(transport); session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const summary = seedSummary(client), saved = captureSectionSaveRefresh(client, dc);
    const pending = refreshSavedSection(saved);
    expect(client.getQueryData(summary.queryKey)).toBeUndefined();
    await expect(pending).rejects.toBe(failure);
    rememberSectionEventSummaries(client, { events: [] }, summary);
    expect(client.getQueryCache().findAll({ queryKey: SECTION_EVENT_SUMMARIES_KEY })).toHaveLength(0);
    expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "before" });
    expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(true);
    expect(transport).toHaveBeenCalledOnce();
  });

  it.each(["retire", "replace", "suspend", "epoch", "blocked"] as const)("rejects a captured owner after %s before removing any current summary", async boundary => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport), owner = session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const saved = captureSectionSaveRefresh(client, dc);
    changeOwner(boundary, owner, client);
    const summaryKey = [...SECTION_EVENT_SUMMARIES_KEY, "preserved-owner"];
    client.setQueryData(summaryKey, { events: [] });
    await expect(refreshSavedSection(saved)).rejects.toBeInstanceOf(SessionChangedError);
    expect(transport).not.toHaveBeenCalled();
    expect(client.getQueryData(summaryKey)).toEqual({ events: [] });
    expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "before" });
    expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(false);
  });

  it.each(["replace", "epoch", "blocked"] as const)("cannot remove replacement summaries when summary-removal notification changes the %s owner", async boundary => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport), owner = session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    seedSummary(client);
    const saved = captureSectionSaveRefresh(client, dc);
    const replacementKey = [...SECTION_EVENT_SUMMARIES_KEY, "replacement-owner"];
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type !== "removed" || event.query.queryKey[0] !== SECTION_EVENT_SUMMARIES_KEY[0]) return;
      unsubscribe(); changeOwner(boundary, owner, client);
      client.setQueryData(dataConnectQueryKey(ref), { value: "replacement" });
      client.setQueryData(replacementKey, { events: [] });
    });
    try {
      await expect(refreshSavedSection(saved)).rejects.toBeInstanceOf(SessionChangedError);
      expect(transport).not.toHaveBeenCalled();
      expect(client.getQueryData(replacementKey)).toEqual({ events: [] });
      expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "replacement" });
      expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(false);
    } finally { unsubscribe(); }
  });

  it.each(["replace", "epoch", "blocked"] as const)("keeps the captured owner when %s occurs during held cancellation", async boundary => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport), owner = session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const saved = captureSectionSaveRefresh(client, dc), entered = deferred<void>(), gate = deferred<void>();
    drains.push(() => gate.resolve());
    const cancel = client.cancelQueries.bind(client);
    const spy = vi.spyOn(client, "cancelQueries").mockImplementationOnce(async filters => {
      await cancel(filters); entered.resolve(); await gate.promise;
    });
    const pending = outcome(refreshSavedSection(saved));
    await entered.promise;
    changeOwner(boundary, owner, client);
    client.setQueryData(dataConnectQueryKey(ref), { value: "replacement" });
    gate.resolve();
    try {
      await expect(pending).resolves.toBeInstanceOf(SessionChangedError);
      expect(transport).not.toHaveBeenCalled();
      expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "replacement" });
      expect(client.getQueryState(dataConnectQueryKey(ref))?.isInvalidated).toBe(false);
    } finally { gate.resolve(); spy.mockRestore(); }
  });

  it.each([
    ["invalidation", "replace"], ["invalidation", "epoch"], ["invalidation", "blocked"],
    ["fetch", "replace"], ["fetch", "epoch"], ["fetch", "blocked"],
  ] as const)("does not dispatch after a synchronous %s notification changes the %s owner", async (notification, boundary) => {
    const transport = vi.fn(async () => response("must not read"));
    const { dc, client } = context(transport), owner = session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const saved = captureSectionSaveRefresh(client, dc);
    let observed = false;
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type !== "updated" || event.query.queryKey[0] !== ref.name ||
        event.action.type !== (notification === "invalidation" ? "invalidate" : "fetch")) return;
      unsubscribe(); observed = true; changeOwner(boundary, owner, client);
      client.setQueryData(dataConnectQueryKey(ref), { value: "replacement" });
    });
    try {
      await expect(refreshSavedSection(saved)).rejects.toBeInstanceOf(SessionChangedError);
      expect(observed).toBe(true);
      expect(transport).not.toHaveBeenCalled();
      expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "replacement" });
      const state = client.getQueryState(dataConnectQueryKey(ref));
      if (notification === "fetch") {
        // This synthetic replacement reuses the same QueryClient. TanStack
        // marks existing data stale when the guarded queryFn rejects; it must
        // not be forced fresh merely to preserve this fixture's replacement.
        expect(state?.isInvalidated).toBe(true);
        expect(state?.error).toBeInstanceOf(SessionChangedError);
        expect(state?.fetchStatus).toBe("idle");
      } else expect(state?.isInvalidated).toBe(false);
    } finally { unsubscribe(); }
  });

  it.each(["replace", "epoch", "blocked"] as const)("never publishes a held SDK response after the %s owner changes", async boundary => {
    const gate = deferred<TransportResult>(), entered = deferred<void>();
    drains.push(() => gate.resolve(response("late old owner")));
    const transport = vi.fn(() => { entered.resolve(); return gate.promise; });
    const { dc, client } = context(transport), owner = session(client);
    const ref = queryRef<Value>(dc, "GetSectionsForUser");
    client.setQueryData(dataConnectQueryKey(ref), { value: "before" });
    const pending = outcome(refreshSavedSection(captureSectionSaveRefresh(client, dc)));
    await entered.promise;
    changeOwner(boundary, owner, client);
    client.setQueryData(dataConnectQueryKey(ref), { value: "replacement" });
    gate.resolve(response("late old owner"));
    await expect(pending).resolves.toBeInstanceOf(SessionChangedError);
    expect(transport).toHaveBeenCalledOnce();
    expect(client.getQueryData(dataConnectQueryKey(ref))).toEqual({ value: "replacement" });
    // A rejected in-flight read leaves same-client replacement data untouched
    // but conservatively stale, as required by TanStack's error reducer.
    const state = client.getQueryState(dataConnectQueryKey(ref));
    expect(state?.isInvalidated).toBe(true);
    expect(state?.error).toBeInstanceOf(SessionChangedError);
    expect(state?.fetchStatus).toBe("idle");
  });
});
