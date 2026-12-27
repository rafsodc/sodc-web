import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { getDataConnect, type DataConnect } from "firebase/data-connect";
import { MembershipStatus, SectionType, SectionUserGroupPurpose, type GetSectionsForUserData } from "@dataconnect/generated";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "../../../../test-utils";
import ManageSections from "../ManageSections";
import MemberWelcomePage from "../../../welcome/components/MemberWelcomePage";
import { SideNavContent } from "../../../../shared/components/AppSideNav";
import { buildNavigationLinks } from "../../../../shared/navigation/buildNavigationLinks";
import { memberEventPath, normalizedResourceId, sectionPath } from "../../../../shared/navigation/sectionRoutes";
import { useGetSectionsForUser } from "../../../../shared/query/authoritativeHooks";
import { invalidateSectionsForUser } from "../../../../shared/query/invalidation";
import { getFreshSectionEventSummaries, SECTION_EVENT_SUMMARIES_KEY } from "../../../../shared/query/sectionEventSummaryCache";
import { getSectionEventsForUser } from "../../../../shared/utils/firebaseFunctions";
import { captureSession, createSessionLifecycle, installSessionRuntime, isSessionCurrent, SessionChangedError } from "../../../../shared/appShell/sessionLifecycle";
import { useSessionMutation } from "../../../../shared/hooks/useSessionMutation";
import { useSessionDraft } from "../../../../shared/hooks/useSessionDraft";
import { beginAuthorizationUpdate, privateReadsBlocked, resumeAuthorizationReads } from "../../../../shared/auth/authorizationUpdate";
import * as dataConnectExecution from "../../../../shared/query/dataConnectExecution";
import * as sectionSaveRefresh from "../../../../shared/query/sectionSaveRefresh";

// Exercise the installed SDK cache, authoritative hooks and actual Home/navigation
// consumers. Only Data Connect's network transport and the event callable reply
// are replaced; the save, invalidation and session boundaries remain real.
vi.unmock("firebase/data-connect");
const context = vi.hoisted(() => ({ dc: undefined as unknown as DataConnect }));
vi.mock("../../../../config/firebase", () => ({
  get dataConnect() { return context.dc; },
  auth: { currentUser: { uid: "section-save-admin" } },
  functions: {},
}));
vi.mock("../../../users/hooks/useAdminClaim", () => ({ useAdminClaim: () => true }));
vi.mock("../../../../shared/utils/firebaseFunctions", () => ({ getSectionEventsForUser: vi.fn() }));

const SECTION_ID = "11111111-1111-4111-8111-111111111111";
const EVENT_ID = "22222222-2222-4222-8222-222222222222";
const BEFORE_NAME = "Original event section";
const SAVED_NAME = "Saved event section";
const EVENT_TITLE = "Synthetic upcoming event";
const LOCATION = "Synthetic hall";
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

let app: FirebaseApp;
let queryClient: QueryClient;
let owner: ReturnType<typeof createSessionLifecycle>;
let uninstallRuntime: () => void;
let navigateFrame: ReturnType<typeof useNavigate>;
let nextApp = 0;
let holdSave: boolean;
let failingRead: string | null;
let settleSave: (() => void) | undefined;
let pendingTransport: Promise<unknown> | undefined;
let section: { id: string; name: string; type: SectionType; description: string; createdAt: string; updatedAt: string };
const clients = new Set<QueryClient>();
const owners = new Set<ReturnType<typeof createSessionLifecycle>>();
const authorityUpdates: ReturnType<typeof beginAuthorizationUpdate>[] = [];
const read = vi.fn();
const write = vi.fn();
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhrSend = vi.fn(() => { throw new Error("unexpected-network"); });

function accessibleSections(): GetSectionsForUserData {
  return {
    user: {
      id: "section-save-admin",
      membershipStatus: MembershipStatus.REGULAR,
      userGroups: [{ userGroup: {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Synthetic access group",
        membershipStatuses: [],
        purposeLinks: [{ purposes: [SectionUserGroupPurpose.ACCESS], section: copy(section) }],
      } }],
    },
    allUserGroups: [],
  };
}

function SaveReceiptObserver() {
  const receipt = useSessionMutation(`section-config-write:${normalizedResourceId(SECTION_ID)}`);
  return <output aria-label="Section save receipt">{receipt.status}</output>;
}

function ReplacementDraftProbe() {
  const [draft, setDraft] = useSessionDraft("section-configuration:new", { name: "" });
  return <input aria-label="Replacement session draft" value={draft.name} onChange={event => setDraft({ name: event.target.value })} />;
}

function MemberFrame() {
  const navigate = useNavigate();
  const location = useLocation();
  const { data } = useGetSectionsForUser(context.dc);
  const links = buildNavigationLinks({ isEnabled: true, isAdmin: true, sectionsData: data });
  useEffect(() => { navigateFrame = navigate; }, [navigate]);
  return <>
    <nav aria-label="Section navigation">
      <SideNavContent sections={links.sections} adminLinks={links.admin} pathname={location.pathname} />
    </nav>
    <SaveReceiptObserver />
    <Routes>
      <Route path="/" element={<main aria-label="Member Home">
        <MemberWelcomePage userData={null} userEmail="synthetic@example.invalid" sectionsData={data} />
      </main>} />
      <Route path="/admin/sections" element={<ManageSections onBack={() => navigate("/")} />} />
      <Route path="/elsewhere" element={<p>Elsewhere</p>} />
    </Routes>
  </>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhrSend);
  holdSave = false;
  failingRead = null;
  clients.clear();
  owners.clear();
  authorityUpdates.length = 0;
  settleSave = undefined;
  pendingTransport = undefined;
  section = {
    id: SECTION_ID, name: BEFORE_NAME, type: SectionType.EVENTS,
    description: "Synthetic section description", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  };
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  clients.add(queryClient);
  owner = createSessionLifecycle();
  owners.add(owner);
  owner.observe("section-save-admin");
  uninstallRuntime = installSessionRuntime({ lifecycle: owner, queryClient, retire: () => owner.retire(), signOut: async () => owner.retire() });
  app = initializeApp({ projectId: "offline-section-freshness", apiKey: "fake" }, `departed-section-save-${nextApp++}`);
  context.dc = getDataConnect(app, { service: "offline", connector: "offline", location: "europe-west2" });
  read.mockImplementation(async (name: string) => {
    if (name === failingRead) throw new Error("Synthetic section read unavailable");
    let data: unknown;
    switch (name) {
      case "GetSectionsForUser": data = accessibleSections(); break;
      case "ListSections": data = { sections: [section] }; break;
      case "ListUserGroups": data = { userGroups: [] }; break;
      case "GetSectionById": data = { section: { ...section, purposeLinks: [] } }; break;
      default: throw new Error(`Unmodelled section freshness read: ${name}`);
    }
    return { data: copy(data), extensions: {} };
  });
  write.mockImplementation((name: string, variables: { id: string; name: string; description: string | null }) => {
    if (name !== "UpdateSection" || variables.id !== SECTION_ID) throw new Error("Only the existing section rename is modelled");
    const commit = () => {
      section = { ...section, name: variables.name, description: variables.description ?? "", updatedAt: "2026-01-01T00:01:00Z" };
      return { data: { section_update: { id: SECTION_ID } }, extensions: {} };
    };
    if (!holdSave) return Promise.resolve(commit());
    pendingTransport = new Promise(resolve => {
      settleSave = () => { settleSave = undefined; resolve(commit()); };
    });
    return pendingTransport;
  });
  (context.dc as DataConnect & { _transportClass: unknown })._transportClass = class {
    invokeQuery = read;
    invokeMutation = write;
    _setCallerSdkType() { /* SDK-local metadata, no network. */ }
  };
  const start = Date.now() + 86_400_000;
  vi.mocked(getSectionEventsForUser).mockResolvedValue({ events: [{
    id: EVENT_ID, title: EVENT_TITLE, location: LOCATION, details: null, sponsors: null, guestOfHonour: null,
    startDateTime: new Date(start).toISOString(), endDateTime: new Date(start + 3_600_000).toISOString(),
    bookingStartDateTime: new Date(start - 86_400_000).toISOString(),
    bookingEndDateTime: new Date(start - 3_600_000).toISOString(), maxGuestsWithoutModeratorApproval: 0,
  }] });
});

afterEach(async () => {
  try {
    cleanup();
    authorityUpdates.forEach(update => update.finish(true));
    owners.forEach(lifecycle => lifecycle.retire());
    if (settleSave) settleSave();
    await pendingTransport;
    clients.forEach(client => client.clear());
    uninstallRuntime();
    await deleteApp(app);
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(unexpectedXhrSend).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

function linkTo(container: HTMLElement, href: string) {
  const link = within(container).getAllByRole("link").find(candidate => candidate.getAttribute("href") === href);
  if (!link) throw new Error(`Expected rendered application link: ${href}`);
  return link;
}

function labelsAreCurrent(name: string) {
  const home = screen.getByRole("main", { name: "Member Home" });
  const navigation = screen.getByRole("navigation", { name: "Section navigation" });
  return {
    homeSectionCard: within(linkTo(home, `/sections/${SECTION_ID}`)).queryByText(name, { exact: true }) !== null,
    upcomingEventSection: within(linkTo(home, memberEventPath(SECTION_ID, EVENT_ID))).queryByText(`${name} · ${LOCATION}`, { exact: true }) !== null,
    navigationLink: within(navigation).queryByRole("link", { name }) !== null,
  };
}

async function expectHomeLabels(name: string) {
  await screen.findByRole("main", { name: "Member Home" });
  await screen.findByText(EVENT_TITLE);
  await waitFor(() => expect(labelsAreCurrent(name)).toEqual({ homeSectionCard: true, upcomingEventSection: true, navigationLink: true }));
}

const sectionReadCount = () => read.mock.calls.filter(([name]) => name === "GetSectionsForUser").length;

async function openWarmHomeAndSave() {
  render(<QueryClientProvider client={queryClient}><MemoryRouter><MemberFrame /></MemoryRouter></QueryClientProvider>);
  await expectHomeLabels(BEFORE_NAME);
  expect(sectionReadCount()).toBe(1);
  expect(getSectionEventsForUser).toHaveBeenCalledOnce();
  expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)?.events[0]?.id).toBe(EVENT_ID);
  await act(async () => navigateFrame(`/admin/sections?section=${SECTION_ID}`));
  const name = await screen.findByLabelText("Section Name");
  await waitFor(() => expect(name).toHaveValue(BEFORE_NAME));
  fireEvent.change(name, { target: { value: SAVED_NAME } });
  const editor = screen.getByRole("dialog", { name: "Edit Section" });
  await userEvent.setup().click(within(editor).getByRole("button", { name: "Update" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0][0]).toBe("UpdateSection");
  expect(write.mock.calls[0][1]).toMatchObject({ id: SECTION_ID, name: SAVED_NAME });
}

describe("section saves refresh already-warm Home and navigation", () => {
  it("refreshes both actual consumers after an ordinary acknowledged save", async () => {
    await openWarmHomeAndSave();
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(within(screen.getByRole("navigation", { name: "Section navigation" })).getByRole("link", { name: SAVED_NAME })).toHaveAttribute("href", sectionPath(SECTION_ID));
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(SAVED_NAME);
    expect(sectionReadCount()).toBeGreaterThan(1);
    expect(getSectionEventsForUser).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("refreshes warm Home and navigation when the same-session save settles after leaving its editor", async () => {
    holdSave = true;
    await openWarmHomeAndSave();
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("pending");
    const session = captureSession();
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(BEFORE_NAME);
    // Returning before the commit reuses both genuinely warm application caches.
    expect(sectionReadCount()).toBe(1);
    expect(getSectionEventsForUser).toHaveBeenCalledOnce();
    await act(async () => { settleSave!(); await pendingTransport; });
    // Observe the actual session journal, not just transport settlement, before
    // taking the automatic result. There is no editor revisit or manual reload.
    await waitFor(() => expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success"));
    expect(isSessionCurrent(session)).toBe(true);
    expect(section.name).toBe(SAVED_NAME);
    let automaticallyRefreshed = labelsAreCurrent(SAVED_NAME);
    let automaticCheckFailed = false;
    let automaticFailure: unknown;
    try {
      // Journal success precedes the editor's post-write work. Allow genuine
      // asynchronous invalidation/rendering to finish without assuming that
      // receipt publication is itself the dependent-view freshness barrier.
      await waitFor(() => {
        automaticallyRefreshed = labelsAreCurrent(SAVED_NAME);
        expect(automaticallyRefreshed, "A settled section save must refresh its warm dependent views without returning to the editor").toEqual({
          homeSectionCard: true, upcomingEventSection: true, navigationLink: true,
        });
      }, { timeout: 5_000, onTimeout: error => error });
    } catch (error) {
      automaticCheckFailed = true;
      automaticFailure = error;
    }
    const readsBeforeControl = sectionReadCount();
    const summariesBeforeControl = vi.mocked(getSectionEventsForUser).mock.calls.length;

    // A separate real-invalidation control proves that the synthetic server and
    // actual SDK/hooks/Home/navigation can display the committed values. Keep it
    // before the regression assertion so it still runs on a failing baseline.
    await act(async () => { await invalidateSectionsForUser(queryClient); });
    await expectHomeLabels(SAVED_NAME);
    expect(sectionReadCount()).toBeGreaterThan(readsBeforeControl);
    if (automaticCheckFailed) {
      expect(vi.mocked(getSectionEventsForUser).mock.calls.length).toBeGreaterThan(summariesBeforeControl);
    }
    expect(write).toHaveBeenCalledOnce();
    if (automaticCheckFailed) throw automaticFailure;
  }, 20_000);

  it("refreshes shared navigation without consuming a replacement editor's unsaved draft", async () => {
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
    holdSave = true;
    await openWarmHomeAndSave();
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    const replacementDraft = within(replacement).getByLabelText("Section Name");
    fireEvent.change(replacementDraft, { target: { value: "Separate unsaved section" } });
    const editorListReadsBeforeCompletion = read.mock.calls.filter(([name]) => name === "ListSections").length;
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success"));
    await waitFor(() => expect(observedRefresh).toHaveBeenCalledOnce());
    await act(async () => { await observedRefresh.mock.results[0].value; });
    // ListSections is an imperative editor read here, not a cached shared
    // projection. The original editor must not admit it after the actual
    // shared-refresh promise completes, even while its replacement stays open.
    expect(read.mock.calls.filter(([name]) => name === "ListSections")).toHaveLength(editorListReadsBeforeCompletion);
    // The replacement modal intentionally hides the background navigation from
    // the accessibility tree; its existing rendered label must still refresh.
    await waitFor(() => expect(within(screen.getByLabelText("Section navigation"))
      .getByText(SAVED_NAME, { exact: true })).toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Create Section" })).toBeInTheDocument();
    expect(replacementDraft).toHaveValue("Separate unsaved section");
    expect(within(replacement).getByRole("button", { name: "Create" })).toBeEnabled();
    expect(write).toHaveBeenCalledOnce();
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(SAVED_NAME);
    await act(async () => navigateFrame("/admin/sections?create=section"));
    await waitFor(() => expect(screen.getByLabelText("Section Name")).toHaveValue("Separate unsaved section"));
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each([null, "replacement-admin"])("does not follow an old save into caches or drafts after identity replacement %s", async nextUid => {
    const observedMutation = vi.spyOn(dataConnectExecution, "executeDataConnectMutation");
    holdSave = true;
    await openWarmHomeAndSave();
    const oldClient = queryClient;
    const oldOwner = owner;
    const oldSession = captureSession();
    const sdkMutation = observedMutation.mock.results[0].value as Promise<unknown>;
    cleanup();
    oldOwner.observe(nextUid);
    expect(isSessionCurrent(oldSession)).toBe(false);
    uninstallRuntime();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    clients.add(queryClient);
    owner = createSessionLifecycle();
    owners.add(owner);
    owner.observe(nextUid);
    uninstallRuntime = installSessionRuntime({ lifecycle: owner, queryClient, retire: () => owner.retire(), signOut: async () => owner.retire() });
    const replacementSections = { owner: nextUid, marker: "Replacement navigation remains untouched" };
    const replacementSummary = { marker: "Replacement summary remains untouched" };
    queryClient.setQueryData(["GetSectionsForUser", null], replacementSections);
    queryClient.setQueryData([...SECTION_EVENT_SUMMARIES_KEY, "replacement-scope"], replacementSummary);
    render(<QueryClientProvider client={queryClient}><ReplacementDraftProbe /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Replacement session draft"), { target: { value: "Replacement session unsaved draft" } });
    const oldInvalidation = vi.spyOn(oldClient, "invalidateQueries");
    const oldRemoval = vi.spyOn(oldClient, "removeQueries");
    const oldCancellation = vi.spyOn(oldClient, "cancelQueries");
    const newInvalidation = vi.spyOn(queryClient, "invalidateQueries");
    const newRemoval = vi.spyOn(queryClient, "removeQueries");
    const newCancellation = vi.spyOn(queryClient, "cancelQueries");
    const readsBeforeCompletion = read.mock.calls.length;
    const summariesBeforeCompletion = vi.mocked(getSectionEventsForUser).mock.calls.length;
    await act(async () => {
      settleSave!();
      await pendingTransport;
      await expect(sdkMutation).rejects.toBeInstanceOf(SessionChangedError);
    });
    expect(section.name).toBe(SAVED_NAME);
    expect(oldInvalidation).not.toHaveBeenCalled();
    expect(oldRemoval).not.toHaveBeenCalled();
    expect(oldCancellation).not.toHaveBeenCalled();
    expect(newInvalidation).not.toHaveBeenCalled();
    expect(newRemoval).not.toHaveBeenCalled();
    expect(newCancellation).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(getSectionEventsForUser).toHaveBeenCalledTimes(summariesBeforeCompletion);
    expect(queryClient.getQueryData(["GetSectionsForUser", null])).toEqual(replacementSections);
    expect(queryClient.getQueryData([...SECTION_EVENT_SUMMARIES_KEY, "replacement-scope"])).toEqual(replacementSummary);
    expect(screen.getByLabelText("Replacement session draft")).toHaveValue("Replacement session unsaved draft");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(["verified epoch", "blocked reads"] as const)("does not start obsolete follow-up reads after a same-UID authority change: %s", async mode => {
    holdSave = true;
    await openWarmHomeAndSave();
    await act(async () => navigateFrame("/elsewhere"));
    const session = captureSession();
    let update!: ReturnType<typeof beginAuthorizationUpdate>;
    await act(async () => {
      update = beginAuthorizationUpdate(session);
      authorityUpdates.push(update);
      update.finish(mode === "verified epoch", mode === "blocked reads");
    });
    expect(isSessionCurrent(session)).toBe(true);
    expect(privateReadsBlocked(session)).toBe(mode === "blocked reads");
    const readsBeforeCompletion = read.mock.calls.length;
    const summariesBeforeCompletion = vi.mocked(getSectionEventsForUser).mock.calls.length;
    const invalidation = vi.spyOn(queryClient, "invalidateQueries");
    const removal = vi.spyOn(queryClient, "removeQueries");
    const cancellation = vi.spyOn(queryClient, "cancelQueries");
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success"));
    expect(section.name).toBe(SAVED_NAME);
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(getSectionEventsForUser).toHaveBeenCalledTimes(summariesBeforeCompletion);
    expect(invalidation).not.toHaveBeenCalled();
    expect(removal).not.toHaveBeenCalled();
    expect(cancellation).not.toHaveBeenCalled();
    // Clearing a later access block must not release a queued obsolete save
    // refresh under the new authority. Only a new user read may do that work.
    await act(async () => resumeAuthorizationReads(session));
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(getSectionEventsForUser).toHaveBeenCalledTimes(summariesBeforeCompletion);
    expect(invalidation).not.toHaveBeenCalled();
    expect(removal).not.toHaveBeenCalled();
    expect(cancellation).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("releases the same editor's busy state after an authority change while retaining its receipt for explicit read-only recovery", async () => {
    holdSave = true;
    await openWarmHomeAndSave();
    const editor = screen.getByRole("dialog", { name: "Edit Section" });
    const session = captureSession();
    await act(async () => {
      const update = beginAuthorizationUpdate(session);
      authorityUpdates.push(update);
      update.finish(true);
    });
    const readsBeforeCompletion = read.mock.calls.length;
    const summariesBeforeCompletion = vi.mocked(getSectionEventsForUser).mock.calls.length;
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success"));
    expect(isSessionCurrent(session)).toBe(true);
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    // Returning from the busy spinner to Update, and enabling Cancel, proves
    // the obsolete refresh did not leave this still-owned editor submitting.
    expect(await within(editor).findByRole("button", { name: "Update" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    const recover = within(editor).getByRole("button", { name: "Load saved change" });
    expect(recover).toBeEnabled();
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(getSectionEventsForUser).toHaveBeenCalledTimes(summariesBeforeCompletion);
    expect(write).toHaveBeenCalledOnce();
    await userEvent.setup().click(recover);
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    expect(read.mock.calls.length).toBeGreaterThan(readsBeforeCompletion);
    expect(write).toHaveBeenCalledOnce();
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(SAVED_NAME);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("keeps a departed successful save receipt after a failed follow-up and recovers through reads without replay", async () => {
    holdSave = true;
    await openWarmHomeAndSave();
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(BEFORE_NAME);
    failingRead = "GetSectionsForUser";
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success"));
    await waitFor(() => expect(queryClient.getQueryState(["GetSectionsForUser", null])?.status).toBe("error"));
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
    expect(write).toHaveBeenCalledOnce();
    await act(async () => navigateFrame(`/admin/sections?section=${SECTION_ID}`));
    await screen.findByText(/The previous save completed/);
    const editor = await screen.findByRole("dialog", { name: "Edit Section" });
    expect(within(editor).getByRole("button", { name: "Update" })).toBeDisabled();
    const readsBeforeFailedRecovery = sectionReadCount();
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    await waitFor(() => {
      expect(sectionReadCount()).toBeGreaterThan(readsBeforeFailedRecovery);
      expect(queryClient.getQueryState(["GetSectionsForUser", null])).toMatchObject({ status: "error", fetchStatus: "idle" });
    });
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(within(editor).getByRole("button", { name: "Update" })).toBeDisabled();
    expect(write).toHaveBeenCalledOnce();
    failingRead = null;
    const readsBeforeRecovery = sectionReadCount();
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    expect(sectionReadCount()).toBeGreaterThan(readsBeforeRecovery);
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(SAVED_NAME);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);
});
