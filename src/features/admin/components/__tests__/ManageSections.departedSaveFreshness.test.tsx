import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { useGetSectionsForUser, useListSections } from "../../../../shared/query/authoritativeHooks";
import { invalidateSectionsForUser } from "../../../../shared/query/invalidation";
import { getFreshSectionEventSummaries, SECTION_EVENT_SUMMARIES_KEY } from "../../../../shared/query/sectionEventSummaryCache";
import { getSectionEventsForUser } from "../../../../shared/utils/firebaseFunctions";
import { captureSession, createSessionLifecycle, installSessionRuntime, isSessionCurrent, SessionChangedError } from "../../../../shared/appShell/sessionLifecycle";
import { useSessionMutation } from "../../../../shared/hooks/useSessionMutation";
import { useSessionDraft } from "../../../../shared/hooks/useSessionDraft";
import { beginAuthorizationUpdate, privateReadsBlocked, resumeAuthorizationReads } from "../../../../shared/auth/authorizationUpdate";
import * as dataConnectExecution from "../../../../shared/query/dataConnectExecution";
import * as sectionSaveRefresh from "../../../../shared/query/sectionSaveRefresh";
import * as adminErrors from "../../../../shared/errors";
import { OperationTimeoutError } from "../../../../shared/utils/withTimeout";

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
const CREATED_SECTION_ID = "44444444-4444-4444-8444-444444444444";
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
let readFailure: Error | undefined;
let heldRead: string | null;
let observeAdministrativeList: boolean;
let settleSave: (() => void) | undefined;
let rejectSave: ((error: Error) => void) | undefined;
let pendingTransport: Promise<unknown> | undefined;
let writeEntered: Promise<void>;
let markWriteEntered: () => void;
let section: { id: string; name: string; type: SectionType; description: string; createdAt: string; updatedAt: string };
let createdSection: typeof section | undefined;
const pendingReads: { name: string; promise: Promise<void>; release: () => void }[] = [];
const pauseSubscriptions = new Set<() => void>();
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

function CachedAdministrativeSections() {
  const { data } = useListSections(context.dc);
  const receipt = useSessionMutation("section-config-write:new");
  return <aside aria-label="Cached administration sections">
    <output aria-label="Create section save receipt">{receipt.status}</output>
    <ul>{data?.sections.map(row => <li key={row.id}>{row.name}</li>)}</ul>
  </aside>;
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
    <output aria-label="Current route">{location.pathname + location.search}</output>
    {observeAdministrativeList && <CachedAdministrativeSections />}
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
  onlineManager.setOnline(true);
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhrSend);
  holdSave = false;
  failingRead = null;
  readFailure = undefined;
  heldRead = null;
  observeAdministrativeList = false;
  createdSection = undefined;
  pendingReads.length = 0;
  clients.clear();
  owners.clear();
  authorityUpdates.length = 0;
  settleSave = undefined;
  rejectSave = undefined;
  pendingTransport = undefined;
  writeEntered = new Promise(resolve => { markWriteEntered = resolve; });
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
    if (name === heldRead) {
      let release!: () => void;
      const promise = new Promise<void>(resolve => { release = resolve; });
      pendingReads.push({ name, promise, release });
      await promise;
    }
    if (name === failingRead) throw readFailure ?? new Error("Synthetic section read unavailable");
    let data: unknown;
    switch (name) {
      case "GetSectionsForUser": data = accessibleSections(); break;
      case "ListSections": data = { sections: [section, ...(createdSection ? [createdSection] : [])] }; break;
      case "ListUserGroups": data = { userGroups: [] }; break;
      case "GetSectionById": data = { section: { ...section, purposeLinks: [] } }; break;
      default: throw new Error(`Unmodelled section freshness read: ${name}`);
    }
    return { data: copy(data), extensions: {} };
  });
  write.mockImplementation((name: string, variables: { id?: string; name: string; type?: SectionType; description: string | null }) => {
    markWriteEntered();
    if (name !== "CreateSection" && (name !== "UpdateSection" || variables.id !== SECTION_ID)) throw new Error("Only section Create/Update is modelled");
    const commit = () => {
      if (name === "CreateSection") {
        // A new section has no purpose links. Creation must not manufacture
        // member-facing ACCESS merely to make a Home/navigation assertion pass.
        createdSection = { ...section, id: CREATED_SECTION_ID, name: variables.name, type: variables.type!, description: variables.description ?? "" };
        return { data: { section_insert: { id: CREATED_SECTION_ID } }, extensions: {} };
      }
      section = { ...section, name: variables.name, description: variables.description ?? "", updatedAt: "2026-01-01T00:01:00Z" };
      return { data: { section_update: { id: SECTION_ID } }, extensions: {} };
    };
    if (!holdSave) return Promise.resolve(commit());
    pendingTransport = new Promise((resolve, reject) => {
      settleSave = () => { settleSave = undefined; rejectSave = undefined; resolve(commit()); };
      rejectSave = error => { settleSave = undefined; rejectSave = undefined; reject(error); };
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
    pauseSubscriptions.forEach(unsubscribe => unsubscribe());
    pauseSubscriptions.clear();
    authorityUpdates.forEach(update => update.finish(true));
    owners.forEach(lifecycle => lifecycle.retire());
    if (settleSave) settleSave();
    pendingReads.forEach(row => row.release());
    await pendingTransport?.catch(() => undefined);
    await Promise.all(pendingReads.map(row => row.promise));
    onlineManager.setOnline(true);
    clients.forEach(client => client.clear());
    uninstallRuntime();
    await deleteApp(app);
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(unexpectedXhrSend).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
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

function whenSectionReadPauses() {
  const client = queryClient;
  return new Promise<void>(resolve => {
    const inspect = () => {
      if (client.getQueryState(["GetSectionsForUser", null])?.fetchStatus !== "paused") return;
      unsubscribe();
      pauseSubscriptions.delete(unsubscribe);
      resolve();
    };
    const unsubscribe = client.getQueryCache().subscribe(inspect);
    pauseSubscriptions.add(unsubscribe);
    inspect();
  });
}

async function openWarmHomeEditor() {
  render(<QueryClientProvider client={queryClient}><MemoryRouter><MemberFrame /></MemoryRouter></QueryClientProvider>);
  await expectHomeLabels(BEFORE_NAME);
  expect(sectionReadCount()).toBe(1);
  expect(getSectionEventsForUser).toHaveBeenCalledOnce();
  expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)?.events[0]?.id).toBe(EVENT_ID);
  await act(async () => navigateFrame(`/admin/sections?section=${SECTION_ID}`));
  const name = await screen.findByLabelText("Section Name");
  await waitFor(() => expect(name).toHaveValue(BEFORE_NAME));
  fireEvent.change(name, { target: { value: SAVED_NAME } });
  return screen.getByRole("dialog", { name: "Edit Section" });
}

async function openWarmHomeAndSave() {
  const editor = await openWarmHomeEditor();
  await userEvent.setup().click(within(editor).getByRole("button", { name: "Update" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0][0]).toBe("UpdateSection");
  expect(write.mock.calls[0][1]).toMatchObject({ id: SECTION_ID, name: SAVED_NAME });
}

async function confirmedSaveAwaitingRecovery() {
  const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
  holdSave = true;
  await openWarmHomeAndSave();
  const editor = screen.getByRole("dialog", { name: "Edit Section" });
  failingRead = "GetSectionsForUser";
  await act(async () => { settleSave!(); await pendingTransport; });
  await waitFor(() => expect(observedRefresh).toHaveBeenCalledOnce());
  await act(async () => { await expect(observedRefresh.mock.results[0].value).rejects.toThrow("Synthetic section read unavailable"); });
  expect(await within(editor).findByRole("button", { name: "Load saved change" })).toBeEnabled();
  expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
  failingRead = null;
  return { editor, observedRefresh };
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

  it("retains the original editor's confirmed receipt and draft when its shared refresh fails", async () => {
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
    holdSave = true;
    await openWarmHomeAndSave();
    const editor = screen.getByRole("dialog", { name: "Edit Section" });
    failingRead = "GetSectionsForUser";
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(observedRefresh).toHaveBeenCalledOnce());
    await act(async () => { await expect(observedRefresh.mock.results[0].value).rejects.toThrow("Synthetic section read unavailable"); });
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(screen.getByRole("dialog", { name: "Edit Section" })).toBeInTheDocument();
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(await within(editor).findByRole("button", { name: "Update" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
    expect(write).toHaveBeenCalledOnce();
    failingRead = null;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(SAVED_NAME);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("does not close or acknowledge a replacement editor after its predecessor's local list read completes", async () => {
    const observedQuery = vi.spyOn(dataConnectExecution, "executeDataConnectQuery");
    holdSave = true;
    await openWarmHomeAndSave();
    const firstLocalQuery = observedQuery.mock.calls.length;
    heldRead = "ListSections";
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(pendingReads).toHaveLength(1));
    expect(pendingReads[0].name).toBe("ListSections");
    const localIndex = observedQuery.mock.calls.findIndex(([ref], index) => index >= firstLocalQuery && ref.name === "ListSections");
    expect(localIndex).toBeGreaterThanOrEqual(firstLocalQuery);
    const localRead = observedQuery.mock.results[localIndex].value;
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    fireEvent.change(within(replacement).getByLabelText("Section Name"), { target: { value: "New owner while list pending" } });
    heldRead = null;
    await act(async () => { pendingReads[0].release(); await localRead; });
    // The route is an immediate ownership signal, unlike an exiting modal whose
    // DOM can remain mounted briefly after a stale continuation closes it.
    expect(screen.getByLabelText("Current route").textContent).toBe("/admin/sections?create=section");
    expect(screen.getByRole("dialog", { name: "Create Section" })).toBeInTheDocument();
    expect(within(replacement).getByLabelText("Section Name")).toHaveValue("New owner while list pending");
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(within(replacement).getByRole("button", { name: "Create" })).toBeEnabled();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("does not show a predecessor's rejected save in its replacement editor", async () => {
    const observedMutation = vi.spyOn(dataConnectExecution, "executeDataConnectMutation");
    const reported = vi.spyOn(adminErrors, "reportError");
    holdSave = true;
    await openWarmHomeAndSave();
    const sdkMutation = observedMutation.mock.results[0].value;
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    fireEvent.change(within(replacement).getByLabelText("Section Name"), { target: { value: "Unrelated replacement draft" } });
    await act(async () => {
      rejectSave!(new Error("Synthetic rejected prior save"));
      await expect(pendingTransport).rejects.toThrow("Synthetic rejected prior save");
      await expect(sdkMutation).rejects.toThrow("Synthetic rejected prior save");
    });
    await waitFor(() => expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("error"));
    expect(reported.mock.calls.filter(([context]) => context === "admin.sections.save")).toHaveLength(0);
    expect(within(replacement).queryAllByRole("alert")).toHaveLength(0);
    expect(within(replacement).getByLabelText("Section Name")).toHaveValue("Unrelated replacement draft");
    expect(screen.getByLabelText("Current route").textContent).toBe("/admin/sections?create=section");
    expect(section.name).toBe(BEFORE_NAME);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("refreshes a cached administrative list after a departed Create without inventing member access", async () => {
    observeAdministrativeList = true;
    holdSave = true;
    render(<QueryClientProvider client={queryClient}><MemoryRouter><MemberFrame /></MemoryRouter></QueryClientProvider>);
    await expectHomeLabels(BEFORE_NAME);
    const administration = screen.getByRole("complementary", { name: "Cached administration sections" });
    await within(administration).findByText(BEFORE_NAME);
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const create = await screen.findByRole("dialog", { name: "Create Section" });
    fireEvent.change(within(create).getByLabelText("Section Name"), { target: { value: "Created synthetic section" } });
    await userEvent.setup().click(within(create).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write.mock.calls[0][0]).toBe("CreateSection");
    expect(write.mock.calls[0][1]).toMatchObject({ name: "Created synthetic section", type: SectionType.MEMBERS });
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(BEFORE_NAME);
    const sectionsBeforeCommit = sectionReadCount();
    const listsBeforeCommit = read.mock.calls.filter(([name]) => name === "ListSections").length;
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(screen.getByLabelText("Create section save receipt")).toHaveTextContent("success"));
    await within(administration).findByText("Created synthetic section");
    expect(sectionReadCount()).toBeGreaterThan(sectionsBeforeCommit);
    expect(read.mock.calls.filter(([name]) => name === "ListSections").length).toBeGreaterThan(listsBeforeCommit);
    expect(createdSection?.id).toBe(CREATED_SECTION_ID);
    await expectHomeLabels(BEFORE_NAME);
    expect(within(screen.getByRole("main", { name: "Member Home" })).getAllByRole("link")
      .some(link => link.getAttribute("href") === `/sections/${CREATED_SECTION_ID}`)).toBe(false);
    expect(within(screen.getByRole("navigation", { name: "Section navigation" }))
      .queryByRole("link", { name: "Created synthetic section" })).not.toBeInTheDocument();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("rejects a save blocked before admission as an ordinary error without a write receipt", async () => {
    const editor = await openWarmHomeEditor();
    const session = captureSession();
    await act(async () => {
      const update = beginAuthorizationUpdate(session);
      authorityUpdates.push(update);
      update.finish(false, true);
    });
    expect(privateReadsBlocked(session)).toBe(true);
    const readsBeforeClick = read.mock.calls.length;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Update" }));
    await within(editor).findByText("Section not saved. Reload the page to check your account access before trying again.");
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    expect(within(editor).queryByText(/previous save|may already exist/)).not.toBeInTheDocument();
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(within(editor).getByRole("button", { name: "Update" })).toBeEnabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(write).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(readsBeforeClick);
  }, 20_000);

  it("times out an offline post-save wait without unlocking a second recovery until its own wait finishes", async () => {
    const actualRefresh = sectionSaveRefresh.refreshSavedSection;
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection").mockImplementationOnce(scope => {
      // This boundary runs only after the real SDK acknowledged the write. Its
      // timer is therefore controlled without leaving a real pending save timer.
      onlineManager.setOnline(false);
      vi.useFakeTimers({ shouldClearNativeTimers: true });
      return actualRefresh(scope);
    });
    holdSave = true;
    await openWarmHomeAndSave();
    const editor = screen.getByRole("dialog", { name: "Edit Section" });
    const paused = whenSectionReadPauses();
    await act(async () => { settleSave!(); await pendingTransport; await paused; });
    expect(observedRefresh).toHaveBeenCalledOnce();
    expect(queryClient.getQueryState(["GetSectionsForUser", null])?.fetchStatus).toBe("paused");
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Load saved change" })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    // Synchronous assertions after advancing the contractual deadline ensure a
    // missing timeout fails here, rather than consuming the test's own deadline.
    expect(within(editor).getByText("Section saved. Loading the saved change timed out. Reconnect and use Load saved change.")).toBeInTheDocument();
    expect(within(editor).getByRole("button", { name: "Update" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(within(editor).getByRole("button", { name: "Load saved change" })).toBeEnabled();
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(write).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await act(async () => { onlineManager.setOnline(true); await observedRefresh.mock.results[0].value; });
    expect(screen.getByLabelText("Current route").textContent).toBe(`/admin/sections?section=${SECTION_ID}`);
    expect(screen.getByRole("dialog", { name: "Edit Section" })).toBeInTheDocument();
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    const recoveryIndex = observedRefresh.mock.calls.length;
    const user = userEvent.setup();
    await user.click(within(editor).getByRole("button", { name: "Load saved change" }));
    expect(observedRefresh).toHaveBeenCalledTimes(recoveryIndex + 1);
    await act(async () => { await observedRefresh.mock.results[recoveryIndex].value; });
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    expect(screen.getByLabelText("Current route").textContent).toBe("/admin/sections");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("times out Load saved change queued offline and requires a fresh read-only recovery after reconnection", async () => {
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
    holdSave = true;
    await openWarmHomeAndSave();
    const editor = screen.getByRole("dialog", { name: "Edit Section" });
    failingRead = "GetSectionsForUser";
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(observedRefresh).toHaveBeenCalledOnce());
    await act(async () => { await expect(observedRefresh.mock.results[0].value).rejects.toThrow("Synthetic section read unavailable"); });
    expect(await within(editor).findByRole("button", { name: "Load saved change" })).toBeEnabled();
    failingRead = null;
    onlineManager.setOnline(false);
    vi.useFakeTimers({ shouldClearNativeTimers: true });
    const queuedRecoveryIndex = observedRefresh.mock.calls.length;
    const paused = whenSectionReadPauses();
    await act(async () => { fireEvent.click(within(editor).getByRole("button", { name: "Load saved change" })); await paused; });
    expect(observedRefresh).toHaveBeenCalledTimes(queuedRecoveryIndex + 1);
    expect(within(editor).getByRole("button", { name: "Load saved change" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    expect(within(editor).getByText("Loading the latest sections timed out. Reconnect and try again.")).toBeInTheDocument();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(within(editor).getByRole("button", { name: "Load saved change" })).toBeEnabled();
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(write).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await act(async () => { onlineManager.setOnline(true); await observedRefresh.mock.results[queuedRecoveryIndex].value; });
    expect(screen.getByLabelText("Current route").textContent).toBe(`/admin/sections?section=${SECTION_ID}`);
    expect(screen.getByRole("dialog", { name: "Edit Section" })).toBeInTheDocument();
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    const freshRecoveryIndex = observedRefresh.mock.calls.length;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    expect(observedRefresh).toHaveBeenCalledTimes(freshRecoveryIndex + 1);
    await act(async () => { await observedRefresh.mock.results[freshRecoveryIndex].value; });
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    expect(screen.getByLabelText("Current route").textContent).toBe("/admin/sections");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("shows a blocked recovery as an ordinary visible error without discarding the confirmed receipt", async () => {
    const { editor, observedRefresh } = await confirmedSaveAwaitingRecovery();
    const session = captureSession();
    await act(async () => {
      const update = beginAuthorizationUpdate(session);
      authorityUpdates.push(update);
      update.finish(false, true);
    });
    const readsBeforeRecovery = read.mock.calls.length;
    const refreshesBeforeRecovery = observedRefresh.mock.calls.length;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    await within(editor).findByText("Reload the page to check your account access before loading the latest sections.");
    expect(privateReadsBlocked(session)).toBe(true);
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(within(editor).getByRole("button", { name: "Load saved change" })).toBeEnabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(observedRefresh).toHaveBeenCalledTimes(refreshesBeforeRecovery);
    expect(read).toHaveBeenCalledTimes(readsBeforeRecovery);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("clears a saved-refresh timeout message when a different editor takes ownership without discarding either draft", async () => {
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
    holdSave = true;
    await openWarmHomeAndSave();
    const original = screen.getByRole("dialog", { name: "Edit Section" });
    // This case isolates message ownership. The separate offline cases exercise
    // the actual deadline; here the real SDK transport supplies its typed error.
    failingRead = "GetSectionsForUser";
    readFailure = new OperationTimeoutError("Synthetic confirmed refresh timeout", 30_000);
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(observedRefresh).toHaveBeenCalledOnce());
    await act(async () => { await expect(observedRefresh.mock.results[0].value).rejects.toBeInstanceOf(OperationTimeoutError); });
    expect(await within(original).findByText("Section saved. Loading the saved change timed out. Reconnect and use Load saved change.")).toBeInTheDocument();
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    fireEvent.change(within(replacement).getByLabelText("Section Name"), { target: { value: "Draft for a different section" } });
    expect(within(replacement).queryByText(/Section saved\./)).not.toBeInTheDocument();
    expect(within(replacement).queryAllByRole("alert")).toHaveLength(0);
    expect(within(replacement).getByLabelText("Section Name")).toHaveValue("Draft for a different section");
    expect(within(replacement).getByRole("button", { name: "Create" })).toBeEnabled();
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    failingRead = null;
    readFailure = undefined;
    await act(async () => navigateFrame(`/admin/sections?section=${SECTION_ID}`));
    await waitFor(() => expect(screen.getByLabelText("Section Name")).toHaveValue(SAVED_NAME));
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    await act(async () => navigateFrame("/admin/sections?create=section"));
    await waitFor(() => expect(screen.getByLabelText("Section Name")).toHaveValue("Draft for a different section"));
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("does not acknowledge recovery when the shared projection succeeds but its local list read fails", async () => {
    const { editor, observedRefresh } = await confirmedSaveAwaitingRecovery();
    const observedQuery = vi.spyOn(dataConnectExecution, "executeDataConnectQuery");
    failingRead = "ListSections";
    const recoveryIndex = observedRefresh.mock.calls.length;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    expect(observedRefresh).toHaveBeenCalledTimes(recoveryIndex + 1);
    const localIndex = observedQuery.mock.calls.findIndex(([ref]) => ref.name === "ListSections");
    expect(localIndex).toBeGreaterThanOrEqual(0);
    await act(async () => {
      await expect(observedQuery.mock.results[localIndex].value).rejects.toThrow("Synthetic section read unavailable");
      await observedRefresh.mock.results[recoveryIndex].value;
    });
    expect(screen.getByRole("dialog", { name: "Edit Section" })).toBeInTheDocument();
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(await within(editor).findByRole("button", { name: "Update" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Load saved change" })).toBeEnabled();
    expect(write).toHaveBeenCalledOnce();
    failingRead = null;
    const freshRecoveryIndex = observedRefresh.mock.calls.length;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    await act(async () => { await observedRefresh.mock.results[freshRecoveryIndex].value; });
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("idle");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("keeps an SDK write timeout uncertain even when its held response can later commit", async () => {
    const observedMutation = vi.spyOn(dataConnectExecution, "executeDataConnectMutation");
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
    holdSave = true;
    const editor = await openWarmHomeEditor();
    vi.useFakeTimers({ shouldClearNativeTimers: true });
    await act(async () => { fireEvent.click(within(editor).getByRole("button", { name: "Update" })); await writeEntered; });
    expect(write).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("pending");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    await act(async () => { await expect(observedMutation.mock.results[0].value).rejects.toBeInstanceOf(OperationTimeoutError); });
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("error");
    expect(within(editor).getByText(/The previous save could not be confirmed and may already exist/)).toBeInTheDocument();
    expect(within(editor).queryByText(/Section saved\./)).not.toBeInTheDocument();
    expect(within(editor).getByLabelText("Section Name")).toHaveValue(SAVED_NAME);
    expect(within(editor).getByRole("button", { name: "Update" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(observedRefresh).not.toHaveBeenCalled();
    expect(section.name).toBe(BEFORE_NAME);
    vi.useRealTimers();
    await act(async () => { settleSave!(); await pendingTransport; });
    expect(section.name).toBe(SAVED_NAME);
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("error");
    expect(within(editor).queryByText(/Section saved\./)).not.toBeInTheDocument();
    expect(observedRefresh).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(["ListSections", "GetSectionsForUser"] as const)("does not leak a failed %s recovery into a replacement editor", async target => {
    const { editor, observedRefresh } = await confirmedSaveAwaitingRecovery();
    const observedQuery = vi.spyOn(dataConnectExecution, "executeDataConnectQuery");
    const reported = vi.spyOn(adminErrors, "reportError");
    heldRead = target;
    const recoveryIndex = observedRefresh.mock.calls.length;
    await userEvent.setup().click(within(editor).getByRole("button", { name: "Load saved change" }));
    await waitFor(() => expect(pendingReads).toHaveLength(1));
    expect(pendingReads[0].name).toBe(target);
    expect(observedRefresh).toHaveBeenCalledTimes(recoveryIndex + 1);
    let completion: Promise<unknown>;
    if (target === "ListSections") {
      // Wait for the successful shared side independently of its held local read.
      await act(async () => { await observedRefresh.mock.results[recoveryIndex].value; });
      const localIndex = observedQuery.mock.calls.findIndex(([ref]) => ref.name === "ListSections");
      expect(localIndex).toBeGreaterThanOrEqual(0);
      completion = observedQuery.mock.results[localIndex].value;
    } else completion = observedRefresh.mock.results[recoveryIndex].value;
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    fireEvent.change(within(replacement).getByLabelText("Section Name"), { target: { value: "Replacement draft during recovery" } });
    failingRead = target;
    readFailure = new Error("Synthetic late recovery read rejected");
    heldRead = null;
    await act(async () => { pendingReads[0].release(); await expect(completion).rejects.toThrow("Synthetic late recovery read rejected"); });
    expect(reported.mock.calls.filter(([context]) => context === "admin.sections.load")).toHaveLength(0);
    expect(within(replacement).queryAllByRole("alert")).toHaveLength(0);
    expect(within(replacement).getByLabelText("Section Name")).toHaveValue("Replacement draft during recovery");
    expect(within(replacement).getByRole("button", { name: "Create" })).toBeEnabled();
    expect(screen.getByLabelText("Current route").textContent).toBe("/admin/sections?create=section");
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("keeps an unverified initial list failure visible across Create and Cancel until a successful list load", async () => {
    const listMessage = "We could not complete the section operation. Please refresh and try again.";
    failingRead = "ListSections";
    render(<QueryClientProvider client={queryClient}><MemoryRouter><MemberFrame /></MemoryRouter></QueryClientProvider>);
    await expectHomeLabels(BEFORE_NAME);
    await act(async () => navigateFrame("/admin/sections"));
    const listError = await screen.findByText(listMessage);
    expect(listError).toBeVisible();
    const listReads = () => read.mock.calls.filter(([name]) => name === "ListSections").length;
    expect(listReads()).toBe(1);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Create Section" }));
    const create = await screen.findByRole("dialog", { name: "Create Section" });
    // The modal aria-hides the background list. Its retained error must not be
    // cleared as an editor message, or the existing empty-row placeholder would
    // become an unqualified claim that the failed query found no sections.
    expect(listError).toBeInTheDocument();
    expect(within(create).queryByText(listMessage)).not.toBeInTheDocument();
    await user.click(within(create).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(screen.getByText(listMessage)).toBeVisible();
    expect(listReads()).toBe(1);
    expect(write).not.toHaveBeenCalled();
    // Re-entering the page performs a genuine new default load. Only its
    // verified rows, rather than a route change alone, end this failed state.
    failingRead = null;
    await act(async () => navigateFrame("/"));
    await expectHomeLabels(BEFORE_NAME);
    await act(async () => navigateFrame("/admin/sections"));
    const table = await screen.findByRole("table");
    expect(await within(table).findByText(BEFORE_NAME)).toBeVisible();
    expect(screen.queryByText(listMessage)).not.toBeInTheDocument();
    expect(listReads()).toBe(2);
    expect(write).not.toHaveBeenCalled();
  }, 20_000);

  it("does not publish a departed save's failed final list read into the replacement editor", async () => {
    const observedQuery = vi.spyOn(dataConnectExecution, "executeDataConnectQuery");
    const observedRefresh = vi.spyOn(sectionSaveRefresh, "refreshSavedSection");
    holdSave = true;
    await openWarmHomeAndSave();
    const firstLocalQuery = observedQuery.mock.calls.length;
    heldRead = "ListSections";
    await act(async () => { settleSave!(); await pendingTransport; });
    await waitFor(() => expect(pendingReads).toHaveLength(1));
    expect(pendingReads[0].name).toBe("ListSections");
    expect(observedRefresh).toHaveBeenCalledOnce();
    await act(async () => { await observedRefresh.mock.results[0].value; });
    const localIndex = observedQuery.mock.calls.findIndex(([ref], index) => index >= firstLocalQuery && ref.name === "ListSections");
    expect(localIndex).toBeGreaterThanOrEqual(firstLocalQuery);
    const finalListRead = observedQuery.mock.results[localIndex].value;
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    fireEvent.change(within(replacement).getByLabelText("Section Name"), { target: { value: "Replacement draft during save list" } });
    const reported = vi.spyOn(adminErrors, "reportError");
    failingRead = "ListSections";
    readFailure = new Error("Synthetic final save list read rejected");
    heldRead = null;
    await act(async () => {
      pendingReads[0].release();
      await expect(finalListRead).rejects.toThrow("Synthetic final save list read rejected");
    });
    expect(reported.mock.calls.filter(([context]) => context === "admin.sections.load")).toHaveLength(0);
    expect(within(replacement).queryAllByRole("alert")).toHaveLength(0);
    expect(within(replacement).getByLabelText("Section Name")).toHaveValue("Replacement draft during save list");
    expect(within(replacement).getByRole("button", { name: "Create" })).toBeEnabled();
    expect(screen.getByLabelText("Current route").textContent).toBe("/admin/sections?create=section");
    expect(screen.getByLabelText("Section save receipt")).toHaveTextContent("success");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);
});
