import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { executeQuery, getDataConnect, type DataConnect } from "firebase/data-connect";
import {
  connectorConfig, getSectionByIdRef, getSectionsForUserRef, MembershipStatus,
  SectionType, SectionUserGroupPurpose, TicketAudience,
} from "@dataconnect/generated";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "../../../../test-utils";
import ManageSections from "../ManageSections";
import MemberWelcomePage from "../../../welcome/components/MemberWelcomePage";
import SectionDetail from "../../../sections/components/SectionDetail";
import { SideNavContent } from "../../../../shared/components/AppSideNav";
import { buildNavigationLinks } from "../../../../shared/navigation/buildNavigationLinks";
import { memberEventPath, sectionPath } from "../../../../shared/navigation/sectionRoutes";
import { useGetSectionsForUser } from "../../../../shared/query/authoritativeHooks";
import {
  captureSectionEventSummaryRead, getFreshSectionEventSummaries,
  rememberSectionEventSummaries, SECTION_EVENT_SUMMARIES_KEY,
} from "../../../../shared/query/sectionEventSummaryCache";
import {
  captureSession, createSessionLifecycle, installSessionRuntime,
  isSessionCurrent, SessionChangedError,
} from "../../../../shared/appShell/sessionLifecycle";
import { useSessionDraft } from "../../../../shared/hooks/useSessionDraft";
import * as execution from "../../../../shared/query/dataConnectExecution";
import * as invalidation from "../../../../shared/query/invalidation";

// Real manager, Home/navigation/section/event consumers, SDK cache, callable
// session wrappers, invalidation and draft/session code. Only configuration,
// identity/admin claim and transport replies are synthetic. This is not a
// server-authorization test. All unmodelled operations and external I/O fail.
vi.unmock("firebase/data-connect");
const context = vi.hoisted(() => ({ dc: undefined as unknown as DataConnect, uid: "access-admin" as string | null }));
const callable = vi.hoisted(() => vi.fn());
vi.mock("../../../../config/firebase", () => ({
  get dataConnect() { return context.dc; },
  auth: { get currentUser() { return context.uid ? { uid: context.uid } : null; } }, functions: {},
}));
vi.mock("../../../users/hooks/useAdminClaim", () => ({ useAdminClaim: () => true }));
vi.mock("firebase/functions", () => ({
  httpsCallable: (_functions: unknown, name: string) => (args: unknown) => callable(name, args),
}));

const SECTION_ID = "11111111-1111-4111-8111-111111111111";
const EVENT_ID = "22222222-2222-4222-8222-222222222222";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const SECTION_NAME = "Synthetic access section";
const EVENT_TITLE = "Synthetic access event";
const GROUP_NAME = "Synthetic linked group";
const DRAFT_NAME = "Unrelated unsaved section";
const DRAFT_DESCRIPTION = "Keep this replacement editor description";
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const group = { id: GROUP_ID, name: GROUP_NAME, description: "Synthetic explicit membership", membershipStatuses: [] };
const section = {
  id: SECTION_ID, name: SECTION_NAME, type: SectionType.EVENTS,
  description: "Synthetic section description", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};
let app: FirebaseApp;
let queryClient: QueryClient;
let owner: ReturnType<typeof createSessionLifecycle>;
let uninstallRuntime: () => void;
let navigateFrame: ReturnType<typeof useNavigate>;
type RemovalKind = "preserve-booker" | "revoke-final-access";
const removalKinds: RemovalKind[] = ["preserve-booker", "revoke-final-access"];
let removalKind: RemovalKind;
let purposes: SectionUserGroupPurpose[];
let linkExists: boolean;
let serverAdminAccess: boolean;
let includeUnrelatedSection: boolean;
let event: {
  id: string; title: string; location: string; details: null; sponsors: null; guestOfHonour: null;
  startDateTime: string; endDateTime: string; bookingStartDateTime: string; bookingEndDateTime: string;
  maxGuestsWithoutModeratorApproval: number;
};
let releaseRemoval: (() => void) | undefined;
let pendingRemoval: Promise<unknown> | undefined;
const clients = new Set<QueryClient>();
const owners = new Set<ReturnType<typeof createSessionLifecycle>>();
const read = vi.fn();
const write = vi.fn();
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhr = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedOperation = vi.fn((kind: string, name: string) => { throw new Error(`Unmodelled ${kind}: ${name}`); });

const hasAccess = () => linkExists && purposes.includes(SectionUserGroupPurpose.ACCESS);
const serverAllowsAccess = () => hasAccess() || serverAdminAccess;
const sectionWithPurposes = () => copy({ ...section, purposeLinks: linkExists ? [{ purposes, userGroup: group }] : [] });
function accessibleSections() {
  return copy({ user: {
    id: context.uid, membershipStatus: MembershipStatus.REGULAR,
    userGroups: [{ userGroup: { ...group, purposeLinks: [
      ...(linkExists ? [{ purposes, section }] : []),
      ...(includeUnrelatedSection ? [{ purposes: [SectionUserGroupPurpose.ACCESS], section: {
        ...section, id: "66666666-6666-4666-8666-666666666666", name: "Unrelated navigation section",
      } }] : []),
    ] } }],
  }, allUserGroups: [] });
}
function newClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  clients.add(client);
  return client;
}
function installOwner(uid: string | null) {
  context.uid = uid;
  const lifecycle = createSessionLifecycle();
  owner = lifecycle;
  owners.add(lifecycle);
  lifecycle.observe(uid);
  uninstallRuntime = installSessionRuntime({ lifecycle, queryClient, retire: () => lifecycle.retire(), signOut: async () => lifecycle.retire() });
}
function MemberSection() {
  const { sectionId, eventId } = useParams();
  return <main aria-label="Member section"><SectionDetail sectionId={sectionId!} eventId={eventId} onBack={() => navigateFrame("/")} /></main>;
}
function Journey() {
  const navigate = useNavigate();
  const location = useLocation();
  const { data } = useGetSectionsForUser(context.dc);
  const links = buildNavigationLinks({ isEnabled: true, isAdmin: true, sectionsData: data });
  useEffect(() => { navigateFrame = navigate; }, [navigate]);
  return <>
    <nav aria-label="Section navigation"><SideNavContent sections={links.sections} adminLinks={links.admin} pathname={location.pathname} /></nav>
    <output aria-label="Current route">{location.pathname + location.search}</output>
    <Routes>
      <Route path="/" element={<main aria-label="Member Home"><MemberWelcomePage userData={null} userEmail="synthetic@example.invalid" sectionsData={data} /></main>} />
      <Route path="/sections/:sectionId" element={<MemberSection />} />
      <Route path="/sections/:sectionId/events/:eventId" element={<MemberSection />} />
      <Route path="/admin/sections" element={<ManageSections onBack={() => navigate("/")} />} />
      <Route path="/elsewhere" element={<p>Outside administration</p>} />
    </Routes>
  </>;
}
function ReplacementDraft() {
  const [draft, setDraft] = useSessionDraft("section-configuration:new", { name: "" });
  return <input aria-label="Replacement session draft" value={draft.name} onChange={e => setDraft({ name: e.target.value })} />;
}
function view() {
  return <QueryClientProvider client={queryClient}><MemoryRouter><Journey /></MemoryRouter></QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(execution, "executeDataConnectMutation");
  vi.spyOn(invalidation, "invalidateSectionsForUser");
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  clients.clear(); owners.clear(); releaseRemoval = undefined; pendingRemoval = undefined;
  // Default #773 branch retains BOOKER. The final-ACCESS cases instead delete
  // the whole link, while preserving this user's explicit group membership.
  // Neither branch has an alternate ACCESS/MODERATOR/status grant.
  removalKind = "preserve-booker";
  purposes = [SectionUserGroupPurpose.ACCESS, SectionUserGroupPurpose.BOOKER];
  linkExists = true;
  serverAdminAccess = false;
  includeUnrelatedSection = false;
  const tomorrow = Date.now() + 86_400_000;
  event = {
    id: EVENT_ID, title: EVENT_TITLE, location: "Invented hall", details: null, sponsors: null, guestOfHonour: null,
    startDateTime: new Date(tomorrow).toISOString(), endDateTime: new Date(tomorrow + 3_600_000).toISOString(),
    bookingStartDateTime: new Date(tomorrow - 172_800_000).toISOString(),
    bookingEndDateTime: new Date(tomorrow - 3_600_000).toISOString(), maxGuestsWithoutModeratorApproval: 0,
  };
  queryClient = newClient(); installOwner("access-admin");
  // Generated preference refs use the default app; bind it to the same inert
  // transport rather than giving that unused ref an external configuration.
  app = initializeApp({ projectId: "offline-section-access", apiKey: "fake" });
  context.dc = getDataConnect(app, connectorConfig);
  read.mockImplementation(async (name: string, variables: Record<string, unknown>) => {
    let data: unknown;
    switch (name) {
      case "GetSectionsForUser": data = accessibleSections(); break;
      case "ListSections": data = { sections: [section] }; break;
      case "ListUserGroups": data = { userGroups: [group] }; break;
      case "GetSectionById": expect(variables).toEqual({ id: SECTION_ID }); data = { section: sectionWithPurposes() }; break;
      case "GetUserAccessGroups": data = { user: { id: context.uid, userGroups: [{ userGroup: group }] } }; break;
      case "GetCurrentUser": data = { user: { id: context.uid, firstName: "Synthetic", lastName: "Member", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR } }; break;
      case "GetMyBookingsForEvent": expect(variables).toEqual({ eventId: EVENT_ID }); data = { user: { id: context.uid, bookings: [], bookingTicketOrders: [] } }; break;
      case "GetSectionAnnouncementOptOut": expect(variables).toEqual({ sectionId: SECTION_ID }); data = { sectionAnnouncementOptOut: null }; break;
      default: return unexpectedOperation("access-removal read", name);
    }
    return { data: copy(data), extensions: {} };
  });
  write.mockImplementation((name: string, variables: { sectionId: string; userGroupId: string; purposes?: SectionUserGroupPurpose[] }) => {
    const revoking = removalKind === "revoke-final-access";
    const expectedOperation = revoking ? "RevokeUserGroupFromSectionForPurpose" : "GrantUserGroupToSectionForPurpose";
    if (name !== expectedOperation) return unexpectedOperation("access-removal mutation", name);
    expect(variables).toEqual({ sectionId: SECTION_ID, userGroupId: GROUP_ID,
      ...(revoking ? {} : { purposes: [SectionUserGroupPurpose.BOOKER] }),
    });
    pendingRemoval = new Promise(resolve => {
      releaseRemoval = () => {
        releaseRemoval = undefined;
        linkExists = !revoking;
        purposes = revoking ? [] : [...variables.purposes!];
        resolve({ data: { [revoking ? "sectionUserGroupPurposeLink_delete" : "sectionUserGroupPurposeLink_upsert"]: {
          sectionId: SECTION_ID, userGroupId: GROUP_ID,
        } }, extensions: {} });
      };
    });
    return pendingRemoval;
  });
  (context.dc as DataConnect & { _transportClass: unknown })._transportClass = class {
    invokeQuery = read; invokeMutation = write; _setCallerSdkType() { /* SDK-local metadata only. */ }
  };
  callable.mockImplementation(async (name: string, args: { sectionId?: string; eventId?: string }) => {
    switch (name) {
      case "getSectionForUser":
        expect(args.sectionId).toBe(SECTION_ID);
        return { data: { section: serverAllowsAccess() ? sectionWithPurposes() : null, hasAccess: serverAllowsAccess(), canModerate: serverAdminAccess } };
      case "getSectionEventsForUser":
        expect(args.sectionId).toBe(SECTION_ID);
        return { data: copy({ events: serverAllowsAccess() ? [event] : [] }) };
      case "getEventForUser":
        expect(args.eventId).toBe(EVENT_ID);
        return { data: copy({ event: serverAllowsAccess() ? { ...event, section: { id: SECTION_ID }, ticketTypes: [{
          id: "44444444-4444-4444-8444-444444444444", title: "Synthetic member ticket", description: "Synthetic free ticket",
          price: 0, sortOrder: 0, audience: TicketAudience.MEMBER, includesDinner: false, includesSymposium: true, userGroup: group,
        }] } : null }) };
      default: return unexpectedOperation("access-removal callable", name);
    }
  });
});

afterEach(async () => {
  try {
    cleanup();
    owners.forEach(lifecycle => lifecycle.retire());
    releaseRemoval?.();
    await pendingRemoval?.catch(() => undefined);
    clients.forEach(client => client.clear());
    uninstallRuntime();
    await deleteApp(app);
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(unexpectedXhr).not.toHaveBeenCalled();
    expect(unexpectedOperation).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

function linkTo(container: HTMLElement, href: string) {
  const link = within(container).getAllByRole("link").find(row => row.getAttribute("href") === href);
  if (!link) throw new Error(`Missing real application link: ${href}`);
  return link;
}
const sectionReads = () => read.mock.calls.filter(([name]) => name === "GetSectionsForUser").length;
const summaryCalls = () => callable.mock.calls.filter(([name]) => name === "getSectionEventsForUser").length;
const navigationHasSection = () => within(screen.getByLabelText("Section navigation")).queryByText(SECTION_NAME, { exact: true }) !== null;

async function expectWarmHome() {
  const home = await screen.findByRole("main", { name: "Member Home" });
  await within(home).findByText(EVENT_TITLE);
  expect(linkTo(home, sectionPath(SECTION_ID))).toBeInTheDocument();
  expect(navigationHasSection()).toBe(true);
}
async function startRemoval(kind: RemovalKind = "preserve-booker") {
  removalKind = kind;
  purposes = kind === "revoke-final-access" ? [SectionUserGroupPurpose.ACCESS]
    : [SectionUserGroupPurpose.ACCESS, SectionUserGroupPurpose.BOOKER];
  render(view());
  await expectWarmHome();
  expect(sectionReads()).toBe(1);
  expect(summaryCalls()).toBe(1);
  await userEvent.setup().click(linkTo(screen.getByRole("main", { name: "Member Home" }), sectionPath(SECTION_ID)));
  const sectionView = await screen.findByRole("main", { name: "Member section" });
  await within(sectionView).findByText(EVENT_TITLE);
  await userEvent.setup().click(linkTo(sectionView, memberEventPath(SECTION_ID, EVENT_ID)));
  await screen.findByRole("heading", { name: EVENT_TITLE, level: 2 });
  expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)?.events[0].id).toBe(EVENT_ID);
  await act(async () => navigateFrame(`/admin/sections?section=${SECTION_ID}`));
  const editor = await screen.findByRole("dialog", { name: "Edit Section" });
  const remove = await within(editor).findByRole("button", { name: `Remove ${GROUP_NAME} from the access purpose in ${SECTION_NAME}` });
  await userEvent.setup().click(remove);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0]).toEqual([kind === "revoke-final-access"
    ? "RevokeUserGroupFromSectionForPurpose" : "GrantUserGroupToSectionForPurpose", {
    sectionId: SECTION_ID, userGroupId: GROUP_ID,
    ...(kind === "revoke-final-access" ? {} : { purposes: [SectionUserGroupPurpose.BOOKER] }),
  }]);
  expect(linkExists).toBe(true);
  expect(purposes).toEqual(kind === "revoke-final-access" ? [SectionUserGroupPurpose.ACCESS]
    : [SectionUserGroupPurpose.ACCESS, SectionUserGroupPurpose.BOOKER]);
  expect(invalidation.invalidateSectionsForUser).not.toHaveBeenCalled();
}
async function completeRemoval() {
  await act(async () => { releaseRemoval!(); await pendingRemoval; });
  // Transport settlement is not the dependent-view barrier. Await the real
  // shared refresh, rather than a receipt from the unrelated section-save path.
  await waitFor(() => expect(invalidation.invalidateSectionsForUser).toHaveBeenCalledOnce());
  await act(async () => { await vi.mocked(invalidation.invalidateSectionsForUser).mock.results[0].value; });
  expect(linkExists).toBe(removalKind !== "revoke-final-access");
  expect(purposes).toEqual(removalKind === "revoke-final-access" ? [] : [SectionUserGroupPurpose.BOOKER]);
  await waitFor(() => expect(navigationHasSection()).toBe(false));
  expect(write).toHaveBeenCalledOnce();
}
async function expectSdkLinkCurrent() {
  const readsBefore = read.mock.calls.length;
  const navigation = await executeQuery(getSectionsForUserRef(context.dc));
  const detail = await executeQuery(getSectionByIdRef(context.dc, { id: SECTION_ID }));
  // Deleting the section link must not manufacture removal of group membership,
  // or leave an empty-purpose tombstone in either real SDK query cache.
  expect(navigation.data.user?.userGroups.map(row => row.userGroup.id)).toEqual([GROUP_ID]);
  const navigationLinks = navigation.data.user?.userGroups[0].userGroup.purposeLinks;
  const detailLinks = detail.data.section?.purposeLinks;
  if (removalKind === "revoke-final-access") {
    expect(navigationLinks).toEqual([]);
    expect(detailLinks).toEqual([]);
  } else {
    expect(navigationLinks).toHaveLength(1);
    expect(detailLinks).toHaveLength(1);
    expect(navigationLinks?.[0].purposes).toEqual([SectionUserGroupPurpose.BOOKER]);
    expect(detailLinks?.[0].purposes).toEqual([SectionUserGroupPurpose.BOOKER]);
  }
  expect(read).toHaveBeenCalledTimes(readsBefore);
}

describe("departed section ACCESS-purpose removal", () => {
  it.each(removalKinds)("refreshes warm Home/navigation and retires events after %s", async kind => {
    await startRemoval(kind);
    const summary = getFreshSectionEventSummaries(queryClient, SECTION_ID)!;
    const lateSummary = captureSectionEventSummaryRead(queryClient, SECTION_ID);
    const currentSession = captureSession();
    const readsBeforeDeparture = sectionReads();
    const eventsBeforeDeparture = summaryCalls();
    await act(async () => navigateFrame("/"));
    await expectWarmHome();
    expect(sectionReads()).toBe(readsBeforeDeparture);
    expect(summaryCalls()).toBe(eventsBeforeDeparture);
    await completeRemoval();
    const home = screen.getByRole("main", { name: "Member Home" });
    expect(within(home).queryByText(SECTION_NAME, { exact: true })).not.toBeInTheDocument();
    expect(within(home).queryByText(EVENT_TITLE)).not.toBeInTheDocument();
    expect(isSessionCurrent(currentSession)).toBe(true);
    expect(sectionReads()).toBeGreaterThan(readsBeforeDeparture);
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
    rememberSectionEventSummaries(queryClient, summary, lateSummary);
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
    await expectSdkLinkCurrent();
    // A direct revisit must use the synthetic server's now-denied metadata,
    // without starting another event payload or repeating the mutation.
    const eventCalls = callable.mock.calls.filter(([name]) => name === "getEventForUser").length;
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID)));
    await screen.findByRole("heading", { name: "Section unavailable" });
    expect(screen.queryAllByRole("heading", { name: EVENT_TITLE })).toHaveLength(0);
    expect(callable.mock.calls.filter(([name]) => name === "getEventForUser")).toHaveLength(eventCalls);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(removalKinds)("retires an event already reopened while %s is held", async kind => {
    await startRemoval(kind);
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID)));
    await screen.findByRole("heading", { name: EVENT_TITLE, level: 2 });
    await completeRemoval();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(memberEventPath(SECTION_ID, EVENT_ID));
    // Do not remount or navigate after completion: that would hide an obsolete
    // mounted event behind a fresh, correctly denied callable on revisit.
    await waitFor(() => {
      expect(screen.queryAllByRole("heading", { name: EVENT_TITLE })).toHaveLength(0);
      expect(screen.getByRole("heading", { name: "Section unavailable" })).toBeInTheDocument();
    }, { timeout: 2_000, onTimeout: error => error });
  }, 20_000);

  it.each(removalKinds)("preserves the replacement Create editor and its draft after %s", async kind => {
    await startRemoval(kind);
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    const name = within(replacement).getByLabelText("Section Name");
    const description = within(replacement).getByLabelText("Description");
    fireEvent.change(name, { target: { value: DRAFT_NAME } });
    fireEvent.change(description, { target: { value: DRAFT_DESCRIPTION } });
    await completeRemoval();
    // An accidentally closed MUI dialog stays in the DOM during its exit.
    // Flush React between short real-timer steps, so a close during the wait
    // can render and finish its exit before we assert. One 600 ms act would
    // batch that close until the end and could inspect an exiting dialog.
    // This bounded observation is not an arbitrary-future guarantee.
    for (let tick = 0; tick < 12; tick += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    }
    expect(screen.getByLabelText("Current route")).toHaveTextContent("/admin/sections?create=section");
    expect(screen.getByRole("dialog", { name: "Create Section" })).toBe(replacement);
    expect(name).toHaveValue(DRAFT_NAME);
    expect(description).toHaveValue(DRAFT_DESCRIPTION);
    expect(within(replacement).getByRole("button", { name: "Create" })).toBeEnabled();
    await act(async () => navigateFrame("/"));
    await screen.findByRole("main", { name: "Member Home" });
    expect(screen.queryByText(EVENT_TITLE)).not.toBeInTheDocument();
    await act(async () => navigateFrame("/admin/sections?create=section"));
    await waitFor(() => expect(screen.getByLabelText("Section Name")).toHaveValue(DRAFT_NAME));
    expect(screen.getByLabelText("Description")).toHaveValue(DRAFT_DESCRIPTION);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("retains server-granted administrator viewing and the blocked booking draft for a later eligible revisit", async () => {
    serverAdminAccess = true;
    await startRemoval();
    const session = captureSession();
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID, "book")));
    const dietary = await screen.findByRole("textbox", { name: "Dietary requirements" }, { timeout: 5_000 });
    fireEvent.change(dietary, { target: { value: "Unsubmitted synthetic dietary draft" } });
    const metadataBefore = callable.mock.calls.filter(([name]) => name === "getSectionForUser").length;
    await completeRemoval();
    await waitFor(() => expect(callable.mock.calls.filter(([name]) => name === "getSectionForUser")).toHaveLength(metadataBefore + 1));
    // Administrator view access does not override the separate booking gate.
    // Its real ACCESS requirement stays intact; keep the draft for a later
    // eligible visit instead of manufacturing another grant in the reply.
    await screen.findByText("You do not have permission to access this section.");
    expect(screen.queryByRole("heading", { name: "Section unavailable" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(memberEventPath(SECTION_ID, EVENT_ID, "book"));
    expect(isSessionCurrent(session)).toBe(true);
    await act(async () => navigateFrame("/elsewhere"));
    purposes = [SectionUserGroupPurpose.ACCESS, SectionUserGroupPurpose.BOOKER];
    await act(async () => { await invalidation.invalidateSectionsForUser(queryClient); });
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID, "book")));
    expect(await screen.findByRole("textbox", { name: "Dietary requirements" })).toHaveValue("Unsubmitted synthetic dietary draft");
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("keeps a live booking input and draft mounted during an unrelated navigation refresh", async () => {
    await startRemoval();
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID, "book")));
    const dietary = await screen.findByRole("textbox", { name: "Dietary requirements" }, { timeout: 5_000 });
    fireEvent.change(dietary, { target: { value: "Keep this live input and unsaved note" } });
    const metadataBefore = callable.mock.calls.filter(([name]) => name === "getSectionForUser").length;
    includeUnrelatedSection = true;
    await act(async () => { await invalidation.invalidateSectionsForUser(queryClient); });
    await within(screen.getByLabelText("Section navigation")).findByText("Unrelated navigation section");
    expect(screen.getByRole("textbox", { name: "Dietary requirements" })).toBe(dietary);
    expect(dietary).toHaveValue("Keep this live input and unsaved note");
    expect(callable.mock.calls.filter(([name]) => name === "getSectionForUser")).toHaveLength(metadataBefore);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(removalKinds.flatMap(kind => [null, "replacement-admin"].map(uid => ({ kind, uid }))))(
    "cannot refresh replacement caches/drafts after $kind and session retirement to $uid", async ({ kind, uid }) => {
    await startRemoval(kind);
    const mutation = vi.mocked(execution.executeDataConnectMutation).mock.results[0].value;
    const sdkNavigationBeforeRetirement = copy((await executeQuery(getSectionsForUserRef(context.dc))).data);
    const oldSession = captureSession();
    const oldClient = queryClient;
    cleanup();
    owner.observe(uid);
    expect(isSessionCurrent(oldSession)).toBe(false);
    uninstallRuntime();
    queryClient = newClient(); installOwner(uid);
    const replacementNavigation = { owner: uid, marker: "Replacement navigation" };
    const replacementSummary = { marker: "Replacement event summary" };
    queryClient.setQueryData(["GetSectionsForUser", null], replacementNavigation);
    queryClient.setQueryData([...SECTION_EVENT_SUMMARIES_KEY, "replacement"], replacementSummary);
    render(<QueryClientProvider client={queryClient}><ReplacementDraft /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Replacement session draft"), { target: { value: DRAFT_NAME } });
    const fences = [oldClient, queryClient].flatMap(client => [
      vi.spyOn(client, "invalidateQueries"), vi.spyOn(client, "removeQueries"), vi.spyOn(client, "cancelQueries"),
    ]);
    const readsBeforeCompletion = read.mock.calls.length;
    const callsBeforeCompletion = callable.mock.calls.length;
    await act(async () => {
      releaseRemoval!(); await pendingRemoval;
      await expect(mutation).rejects.toBeInstanceOf(SessionChangedError);
    });
    expect(linkExists).toBe(kind !== "revoke-final-access");
    expect(purposes).toEqual(kind === "revoke-final-access" ? [] : [SectionUserGroupPurpose.BOOKER]);
    expect(invalidation.invalidateSectionsForUser).not.toHaveBeenCalled();
    fences.forEach(spy => expect(spy).not.toHaveBeenCalled());
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(callable).toHaveBeenCalledTimes(callsBeforeCompletion);
    expect((await executeQuery(getSectionsForUserRef(context.dc))).data).toEqual(sdkNavigationBeforeRetirement);
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(queryClient.getQueryData(["GetSectionsForUser", null])).toEqual(replacementNavigation);
    expect(queryClient.getQueryData([...SECTION_EVENT_SUMMARIES_KEY, "replacement"])).toEqual(replacementSummary);
    expect(screen.getByLabelText("Replacement session draft")).toHaveValue(DRAFT_NAME);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);
});
