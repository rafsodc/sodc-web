import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { getDataConnect, type DataConnect } from "firebase/data-connect";
import {
  connectorConfig, getSectionsForUserRef, MembershipStatus, SectionType, SectionUserGroupPurpose,
} from "@dataconnect/generated";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { act, cleanup, render, screen, waitFor } from "../../../../test-utils";
import SectionDetail from "../SectionDetail";
import { useGetSectionsForUser } from "../../../../shared/query/authoritativeHooks";
import {
  captureSession, createSessionLifecycle, installSessionRuntime, suspendPrivateSession,
} from "../../../../shared/appShell/sessionLifecycle";
import { beginAuthorizationUpdate } from "../../../../shared/auth/authorizationUpdate";
import { refreshDataConnectQuery } from "../../../../shared/query/authoritativeDataConnect";
import type { SectionForUserResponse } from "../../../../shared/utils/firebaseFunctions/sectionAccess";

// Keep the installed SDK, generated unsubscribe mutation, authoritative hooks,
// invalidation, SectionDetail and its actual subscription/directory UI. Only
// identity/configuration and the final SDK/callable transports are synthetic.
// Expected synthetic error logging is muted; raw MUI presentation diagnostics
// remain visible. Unexpected transport operations are asserted absent separately.
vi.unmock("firebase/data-connect");
const context = vi.hoisted(() => ({ dc: undefined as unknown as DataConnect, uid: "subscription-admin" }));
const callable = vi.hoisted(() => vi.fn());
vi.mock("../../../../config/firebase", () => ({
  get dataConnect() { return context.dc; },
  auth: { get currentUser() { return { uid: context.uid }; } }, functions: {},
}));
vi.mock("firebase/functions", () => ({
  httpsCallable: (_functions: unknown, name: string) => (args: unknown) => callable(name, args),
}));

const SECTION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SECTION_ID = "22222222-2222-4222-8222-222222222222";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const SUCCESS = "Successfully unsubscribed from this section.";
const WARNING = /Your subscription change was saved, but the latest section data could not be loaded/;
const group = {
  id: GROUP_ID, name: "Subscribable access and member group", subscribable: true,
  membershipStatuses: [],
};
const purposes = [SectionUserGroupPurpose.MEMBER, SectionUserGroupPurpose.ACCESS];
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const sdk = <T,>(data: T) => ({ data, extensions: {} });

function allowedMetadata(sectionId = SECTION_ID): SectionForUserResponse {
  return {
    section: {
      id: sectionId, name: sectionId === SECTION_ID ? "Subscription directory" : "Other directory",
      description: "Synthetic administrator-visible directory", type: SectionType.MEMBERS,
      purposeLinks: [{ purposes, userGroup: group }],
    },
    hasAccess: true, canModerate: true,
  };
}
function deniedMetadata(): SectionForUserResponse {
  return { section: null, hasAccess: false, canModerate: false };
}
function directory(name: string) {
  return { members: [{
    id: name, firstName: name, lastName: "Member", email: null, mobileNumber: null,
    rank: null, membershipStatus: MembershipStatus.REGULAR, sharesContactInfo: false,
  }] };
}
function deferred<T>() {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason: unknown) => void;
  let settled = false;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve; rejectPromise = reject;
  });
  return {
    promise,
    resolve(value: T) { if (!settled) { settled = true; resolvePromise(value); } },
    reject(reason: unknown) { if (!settled) { settled = true; rejectPromise(reason); } },
  };
}

let app: FirebaseApp;
let queryClient: QueryClient;
let owner: ReturnType<typeof createSessionLifecycle>;
let uninstallRuntime: () => void;
let isMember: boolean;
let navigationGate: ReturnType<typeof deferred<void>> | undefined;
let metadataReply: (request: number, sectionId: string) => Promise<SectionForUserResponse>;
let membersReply: (sectionId: string) => Promise<ReturnType<typeof directory>>;
const metadataRequests: string[] = [];
const drains: (() => void)[] = [];
const read = vi.fn();
const write = vi.fn();
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhr = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedOperation = vi.fn((kind: string, name: string) => { throw new Error(`Unmodelled ${kind}: ${name}`); });

function hold<T>(fallback: T) {
  const pending = deferred<T>();
  drains.push(() => pending.resolve(fallback));
  return pending;
}
function navigationSnapshot() {
  return {
    user: {
      id: context.uid, membershipStatus: MembershipStatus.REGULAR,
      userGroups: isMember ? [{ userGroup: {
        ...group, purposeLinks: [{ purposes, section: {
          id: SECTION_ID, name: "Subscription directory", type: SectionType.MEMBERS,
        } }],
      } }] : [],
    }, allUserGroups: [],
  };
}
function NavigationBarrier() {
  const { data } = useGetSectionsForUser(context.dc);
  const hasGroup = data?.user?.userGroups.some(row => row.userGroup.id === GROUP_ID);
  return <output aria-label="Navigation membership">{data === undefined ? "pending" : hasGroup ? "present" : "removed"}</output>;
}
function mount() {
  let sectionId = SECTION_ID;
  let eventId: string | undefined;
  const component = () => <QueryClientProvider client={queryClient}><MemoryRouter>
    <NavigationBarrier />
    <SectionDetail sectionId={sectionId} eventId={eventId} onBack={() => {}} />
  </MemoryRouter></QueryClientProvider>;
  const view = render(component());
  return {
    changeSection(nextSectionId: string) { sectionId = nextSectionId; view.rerender(component()); },
    changeEvent(nextEventId?: string) { eventId = nextEventId; view.rerender(component()); },
  };
}
const memberReads = () => callable.mock.calls.filter(([name]) => name === "getSectionMembersMerged");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
  vi.spyOn(console, "error").mockImplementation(() => {});
  context.uid = "subscription-admin";
  isMember = true;
  navigationGate = undefined;
  metadataRequests.length = 0;
  drains.length = 0;
  metadataReply = async (_request, sectionId) => allowedMetadata(sectionId);
  membersReply = async sectionId => directory(sectionId === OTHER_SECTION_ID ? "Other" : isMember ? "Old" : "Newest");
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } } });
  owner = createSessionLifecycle(); owner.observe(context.uid);
  uninstallRuntime = installSessionRuntime({ lifecycle: owner, queryClient, retire: () => owner.retire(), signOut: async () => owner.retire() });
  // Preference refs also use the default app; keep that app on this inert SDK transport.
  app = initializeApp({ projectId: "offline-subscription-overlap", apiKey: "fake" });
  context.dc = getDataConnect(app, connectorConfig);
  read.mockImplementation(async (name: string) => {
    switch (name) {
      case "GetSectionsForUser":
        if (!isMember && navigationGate) await navigationGate.promise;
        return sdk(copy(navigationSnapshot()));
      case "GetUserAccessGroups":
        return sdk({ user: { id: context.uid, userGroups: isMember ? [{ userGroup: group }] : [] } });
      case "GetSectionAnnouncementOptOut": return sdk({ sectionAnnouncementOptOut: null });
      default: return unexpectedOperation("subscription query", name);
    }
  });
  write.mockImplementation(async (name: string, variables: { userGroupId: string }) => {
    if (name !== "UnsubscribeFromUserGroup") return unexpectedOperation("subscription mutation", name);
    expect(variables).toEqual({ userGroupId: GROUP_ID });
    isMember = false;
    return sdk({});
  });
  (context.dc as DataConnect & { _transportClass: unknown })._transportClass = class {
    invokeQuery = read; invokeMutation = write; _setCallerSdkType() { /* SDK-local metadata only. */ }
  };
  callable.mockImplementation(async (name: string, args: { sectionId: string }) => {
    switch (name) {
      case "getSectionForUser": {
        const request = metadataRequests.push(args.sectionId);
        return sdk(await metadataReply(request, args.sectionId));
      }
      case "getSectionMembersMerged":
        return sdk(await membersReply(args.sectionId));
      default: return unexpectedOperation("subscription callable", name);
    }
  });
});
afterEach(async () => {
  try {
    cleanup();
    owner.retire();
    await act(async () => { drains.splice(0).forEach(drain => drain()); });
    queryClient.clear();
    uninstallRuntime();
    await deleteApp(app);
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(unexpectedXhr).not.toHaveBeenCalled();
    expect(unexpectedOperation).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

async function startUnsubscribe() {
  const view = mount();
  await screen.findByRole("heading", { name: "Old Member" });
  expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("present");
  await userEvent.setup().click(screen.getByRole("button", { name: "Unsubscribe" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  await waitFor(() => expect(metadataRequests.length).toBeGreaterThanOrEqual(2));
  return view;
}
async function expectRefreshed() {
  await screen.findByText(SUCCESS);
  await screen.findByRole("heading", { name: "Newest Member" });
  expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Old Member" })).not.toBeInTheDocument();
  expect(screen.queryByRole("progressbar", { name: "Loading members" })).not.toBeInTheDocument();
  expect(screen.queryByRole("progressbar", { name: "Loading section details" })).not.toBeInTheDocument();
  expect(write).toHaveBeenCalledExactlyOnceWith("UnsubscribeFromUserGroup", { userGroupId: GROUP_ID });
}

describe("SectionDetail subscription/access recheck overlap with the installed SDK", () => {
  it("finishes the subscription refresh when navigation commits before held metadata", async () => {
    const metadata = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : metadata.promise;
    await startUnsubscribe();
    await waitFor(() => expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("removed"));
    expect(screen.getByRole("progressbar", { name: "Loading section details" })).toBeInTheDocument();
    await act(async () => metadata.resolve(allowedMetadata()));
    await expectRefreshed();
  });

  it("finishes the subscription refresh when metadata settles before held navigation", async () => {
    navigationGate = hold(undefined);
    const first = hold(allowedMetadata());
    metadataReply = async request => request === 2 ? first.promise : allowedMetadata();
    await startUnsubscribe();
    await act(async () => first.resolve(allowedMetadata()));
    await screen.findByRole("heading", { name: "Subscription directory" });
    expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("present");
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    await act(async () => navigationGate!.resolve());
    await waitFor(() => expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("removed"));
    await expectRefreshed();
  });

  it("offers a read-only Retry when an authority update is pending as the unsubscribe settles", async () => {
    const mutation = hold(undefined);
    const applyWrite = write.getMockImplementation()!;
    write.mockImplementationOnce(async (name: string, variables: { userGroupId: string }) => {
      await mutation.promise;
      return applyWrite(name, variables);
    });
    mount();
    await screen.findByRole("heading", { name: "Old Member" });
    await userEvent.setup().click(screen.getByRole("button", { name: "Unsubscribe" }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());

    let update!: ReturnType<typeof beginAuthorizationUpdate>;
    act(() => { update = beginAuthorizationUpdate(captureSession()); });
    try {
    await act(async () => mutation.resolve(undefined));
      // The acknowledged write reaches recovery while private reads are blocked.
      expect(metadataRequests).toHaveLength(1);
      expect(memberReads()).toHaveLength(1);
    } finally {
      act(() => update.finish(true));
    }

    await screen.findByText(WARNING);
    expect(screen.getByRole("button", { name: "Retry refresh" })).toBeEnabled();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Newest Member" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await expectRefreshed();
    expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("removed");
    expect(memberReads()).toHaveLength(2);
  });

  it("offers a read-only Retry when authority changes after metadata settles during held navigation", async () => {
    navigationGate = hold(undefined);
    await startUnsubscribe();
    await screen.findByRole("heading", { name: "Subscription directory" });
    expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("present");
    expect(screen.getByRole("progressbar", { name: "Loading members" })).toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();

    act(() => beginAuthorizationUpdate(captureSession()).finish(true));
    await act(async () => navigationGate!.resolve());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await screen.findByText(WARNING);
    expect(screen.getByRole("button", { name: "Retry refresh" })).toBeEnabled();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Newest Member" })).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(1);

    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await expectRefreshed();
    expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("removed");
    expect(memberReads()).toHaveLength(2);
  });

  it("follows the newest metadata without waiting for a superseded transport reply", async () => {
    const obsolete = hold(allowedMetadata());
    const newest = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : request === 2 ? obsolete.promise : newest.promise;
    await startUnsubscribe();
    await waitFor(() => expect(metadataRequests).toHaveLength(3));
    await act(async () => newest.resolve(allowedMetadata()));
    // The first post-write transport remains unresolved throughout these assertions.
    await expectRefreshed();
    await act(async () => obsolete.resolve({ ...allowedMetadata(), content: { kind: "MEMBERS", status: "ready", ...directory("Obsolete") } }));
    expect(screen.getByRole("heading", { name: "Newest Member" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Obsolete Member" })).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(2);
  });

  it.each(["failure", "denial"] as const)("reports newest metadata %s and recovers with reads only", async outcome => {
    const obsolete = hold(allowedMetadata());
    const newest = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : request === 2 ? obsolete.promise : newest.promise;
    await startUnsubscribe();
    await waitFor(() => expect(metadataRequests).toHaveLength(3));
    await act(async () => {
      if (outcome === "failure") newest.reject(new Error("Newest metadata unavailable"));
      else newest.resolve(deniedMetadata());
    });
    await screen.findByText(WARNING);
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(1);
    expect(write).toHaveBeenCalledOnce();
    // A late allowed answer cannot turn the latest failure into success.
    await act(async () => obsolete.resolve(allowedMetadata()));
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    metadataReply = async (_request, sectionId) => allowedMetadata(sectionId);
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await expectRefreshed();
    expect(memberReads()).toHaveLength(2);
  });

  it("reports a newer metadata denial before an obsolete post-write roster settles", async () => {
    const obsoleteRoster = hold(directory("Obsolete"));
    membersReply = async () => isMember ? directory("Old") : obsoleteRoster.promise;
    await startUnsubscribe();
    await waitFor(() => expect(memberReads()).toHaveLength(2));
    await screen.findByRole("progressbar", { name: "Loading members" });
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();

    // Model an independent grant followed by loss through authoritative reads.
    // This adds no application mutation and keeps the original roster held.
    await act(async () => {
      isMember = true;
      await refreshDataConnectQuery(queryClient, getSectionsForUserRef(context.dc));
    });
    await waitFor(() => expect(screen.getByLabelText("Navigation membership")).toHaveTextContent("present"));
    metadataReply = async () => deniedMetadata();
    await act(async () => {
      isMember = false;
      await refreshDataConnectQuery(queryClient, getSectionsForUserRef(context.dc));
    });
    await screen.findByText(WARNING);
    expect(screen.getByRole("heading", { name: "Section unavailable" })).toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(2);

    await act(async () => obsoleteRoster.resolve(directory("Obsolete")));
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Section unavailable" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Obsolete Member" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Newest Member" })).not.toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(write).toHaveBeenCalledExactlyOnceWith("UnsubscribeFromUserGroup", { userGroupId: GROUP_ID });
  });

  it("releases an interrupted Retry refresh so a fresh authority owner can recover without another mutation", async () => {
    const obsolete = hold(allowedMetadata());
    const failed = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : request === 2 ? obsolete.promise : failed.promise;
    await startUnsubscribe();
    await waitFor(() => expect(metadataRequests).toHaveLength(3));
    await act(async () => failed.reject(new Error("Newest metadata unavailable")));
    await screen.findByText(WARNING);
    await act(async () => obsolete.resolve(allowedMetadata()));

    const interruptedRetry = hold(allowedMetadata());
    metadataReply = async () => interruptedRetry.promise;
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await waitFor(() => expect(metadataRequests).toHaveLength(4));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    act(() => beginAuthorizationUpdate(captureSession()).finish(true));
    await act(async () => interruptedRetry.resolve(allowedMetadata()));

    await waitFor(() => expect(screen.getByRole("button", { name: "Retry refresh" })).toBeEnabled());
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(1);
    metadataReply = async (_request, sectionId) => allowedMetadata(sectionId);
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await expectRefreshed();
    expect(memberReads()).toHaveLength(2);
  });

  it("cannot use replacement-section metadata to finish the departed subscription refresh", async () => {
    navigationGate = hold(undefined);
    const obsolete = hold(allowedMetadata());
    metadataReply = async (request, sectionId) => sectionId === OTHER_SECTION_ID ? allowedMetadata(sectionId) : request === 1 ? allowedMetadata() : obsolete.promise;
    const view = await startUnsubscribe();
    view.changeSection(OTHER_SECTION_ID);
    await screen.findByRole("heading", { name: "Other Member" });
    await act(async () => { obsolete.resolve(allowedMetadata()); navigationGate!.resolve(); });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByRole("heading", { name: "Other Member" })).toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(memberReads().filter(([, args]) => args.sectionId === SECTION_ID)).toHaveLength(1);
    expect(write).toHaveBeenCalledOnce();
  });

  it.each(["retired", "suspended"] as const)("cannot report success, show a saved-change notice or refresh the roster after the session is %s", async sessionState => {
    navigationGate = hold(undefined);
    const obsolete = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : obsolete.promise;
    await startUnsubscribe();
    act(() => {
      if (sessionState === "retired") owner.retire();
      else suspendPrivateSession(captureSession());
    });
    await act(async () => { obsolete.resolve(allowedMetadata()); navigationGate!.resolve(); });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Newest Member" })).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(1);
    expect(write).toHaveBeenCalledOnce();
  });

  it("warns without adopting a retired authority owner's late metadata and recovers with reads only", async () => {
    navigationGate = hold(undefined);
    const obsolete = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : obsolete.promise;
    await startUnsubscribe();
    act(() => beginAuthorizationUpdate(captureSession()).finish(true));
    await act(async () => { obsolete.resolve(allowedMetadata()); navigationGate!.resolve(); });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await screen.findByText(WARNING);
    expect(screen.getByRole("button", { name: "Retry refresh" })).toBeEnabled();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Newest Member" })).not.toBeInTheDocument();
    expect(memberReads()).toHaveLength(1);

    metadataReply = async (_request, sectionId) => allowedMetadata(sectionId);
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await expectRefreshed();
    expect(memberReads()).toHaveLength(2);
  });

  it("retires a held Retry when the same section's selected-event route changes and returns", async () => {
    const obsolete = hold(allowedMetadata());
    const failed = hold(allowedMetadata());
    metadataReply = async request => request === 1 ? allowedMetadata() : request === 2 ? obsolete.promise : failed.promise;
    const view = await startUnsubscribe();
    await waitFor(() => expect(metadataRequests).toHaveLength(3));
    await act(async () => failed.reject(new Error("Newest metadata unavailable")));
    await screen.findByText(WARNING);
    await act(async () => obsolete.resolve(allowedMetadata()));

    const departedRetry = hold(allowedMetadata());
    metadataReply = async () => departedRetry.promise;
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry refresh" }));
    await waitFor(() => expect(metadataRequests).toHaveLength(4));
    // This synthetic MEMBERS route exercises selected-event ownership; it does
    // not model subscribing through the events UI.
    view.changeEvent(OTHER_SECTION_ID);
    await act(async () => departedRetry.resolve(allowedMetadata()));
    await screen.findByText("Event unavailable in this section.");
    view.changeEvent();
    await screen.findByRole("heading", { name: "Newest Member" });

    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry refresh" })).not.toBeInTheDocument();
    expect(screen.queryByText(SUCCESS)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "Loading members" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
    expect(write).toHaveBeenCalledExactlyOnceWith("UnsubscribeFromUserGroup", { userGroupId: GROUP_ID });
  });
});
