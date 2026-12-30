import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { executeQuery, getDataConnect, type DataConnect } from "firebase/data-connect";
import {
  connectorConfig, getUserGroupByIdRef, getSectionsForUserRef, getUserAccessGroupsRef, MembershipStatus,
  SectionType, SectionUserGroupPurpose, TicketAudience,
} from "@dataconnect/generated";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "../../../../test-utils";
import ManageSections from "../ManageSections";
import UserGroups from "../UserGroups";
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
import * as authoritative from "../../../../shared/query/authoritativeDataConnect";

// Real User Groups screen, Home/navigation/section/event consumers, installed
// SDK cache, callable/session wrappers, invalidation and draft/session code.
// Identity/admin claim, configuration and final transport replies are synthetic.
// The same-session operator remains an administrator: losing a group must cause
// a fresh authoritative event recheck, not manufacture loss of admin viewing.
// This is not server-authorization evidence. Unmodelled operations/I/O fail.
vi.unmock("firebase/data-connect");
const context = vi.hoisted(() => ({ dc: undefined as unknown as DataConnect, uid: "group-screen-admin" as string | null }));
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
const MEMBER_UID = "group-screen-admin";
const SECTION_NAME = "Synthetic group-screen section";
const EVENT_TITLE = "Synthetic group-screen event";
const GROUP_NAME = "Synthetic linked group";
const DRAFT_NAME = "Unrelated unsaved section";
const DRAFT_DESCRIPTION = "Keep this replacement editor description";
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const group = { id: GROUP_ID, name: GROUP_NAME, description: "Synthetic explicit membership", membershipStatuses: [],
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
const member = { id: MEMBER_UID, firstName: "Invented", lastName: "Operator", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR };
const groupDetailObservations: boolean[] = [];
const section = {
  id: SECTION_ID, name: SECTION_NAME, type: SectionType.EVENTS,
  description: "Synthetic section description", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};
let app: FirebaseApp;
let queryClient: QueryClient;
let owner: ReturnType<typeof createSessionLifecycle>;
let uninstallRuntime: () => void;
let navigateFrame: ReturnType<typeof useNavigate>;
let membershipExists: boolean;
const linkPurposes = [SectionUserGroupPurpose.ACCESS];
const metadataObservations: { membership: boolean; allowed: boolean; administrator: boolean }[] = [];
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

const serverAdminAccess = true;
const serverAllowsAccess = () => membershipExists || serverAdminAccess;
const sectionWithPurposes = () => copy({ ...section, purposeLinks: [{ purposes: linkPurposes, userGroup: group }] });
function accessibleSections() {
  return copy({ user: {
    id: context.uid, membershipStatus: MembershipStatus.REGULAR,
    userGroups: membershipExists ? [{ userGroup: { ...group, purposeLinks: [{ purposes: linkPurposes, section }] } }] : [],
  }, allUserGroups: [] });
}
function accessGroups() {
  return { user: { id: context.uid, userGroups: membershipExists ? [{ userGroup: group }] : [] } };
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
      <Route path="/admin/groups" element={<main aria-label="Group administration"><UserGroups onBack={() => navigate("/")} /></main>} />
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
  vi.spyOn(invalidation, "invalidateUserSectionAccess");
  vi.spyOn(authoritative, "refreshDataConnectQuery");
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  clients.clear(); owners.clear(); releaseRemoval = undefined; pendingRemoval = undefined;
  // Remove one explicit user/group association only. The group and its section
  // ACCESS link survive, with no membership-status or alternate group inclusion.
  membershipExists = true;
  metadataObservations.length = 0;
  groupDetailObservations.length = 0;
  const tomorrow = Date.now() + 86_400_000;
  event = {
    id: EVENT_ID, title: EVENT_TITLE, location: "Invented hall", details: null, sponsors: null, guestOfHonour: null,
    startDateTime: new Date(tomorrow).toISOString(), endDateTime: new Date(tomorrow + 3_600_000).toISOString(),
    bookingStartDateTime: new Date(tomorrow - 172_800_000).toISOString(),
    bookingEndDateTime: new Date(tomorrow - 3_600_000).toISOString(), maxGuestsWithoutModeratorApproval: 0,
  };
  queryClient = newClient(); installOwner(MEMBER_UID);
  // Generated preference refs use the default app; bind it to the same inert
  // transport rather than giving that unused ref an external configuration.
  app = initializeApp({ projectId: "offline-group-screen-removal", apiKey: "fake" });
  context.dc = getDataConnect(app, connectorConfig);
  read.mockImplementation(async (name: string, variables: Record<string, unknown>) => {
    let data: unknown;
    switch (name) {
      case "GetSectionsForUser": data = accessibleSections(); break;
      case "ListSections": data = { sections: [section] }; break;
      case "ListUserGroups": data = { userGroups: [group] }; break;
      case "GetSectionById": expect(variables).toEqual({ id: SECTION_ID }); data = { section: sectionWithPurposes() }; break;
      case "GetUserAccessGroups": data = accessGroups(); break;
      case "ListUsers": data = { users: [member] }; break;
      case "GetUserGroupById":
        expect(variables).toEqual({ id: GROUP_ID });
        groupDetailObservations.push(membershipExists);
        data = { userGroup: { ...group, users: membershipExists ? [{ user: member }] : [],
          purposeLinks: [{ purposes: linkPurposes, section }] } }; break;
      case "GetCurrentUser": data = { user: { id: context.uid, firstName: "Synthetic", lastName: "Member", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR } }; break;
      case "GetMyBookingsForEvent": expect(variables).toEqual({ eventId: EVENT_ID }); data = { user: { id: context.uid, bookings: [], bookingTicketOrders: [] } }; break;
      case "GetSectionAnnouncementOptOut": expect(variables).toEqual({ sectionId: SECTION_ID }); data = { sectionAnnouncementOptOut: null }; break;
      default: return unexpectedOperation("group-screen-removal read", name);
    }
    return { data: copy(data), extensions: {} };
  });
  write.mockImplementation((name: string, variables: { userId: string; userGroupId: string }) => {
    if (name !== "RemoveUserFromUserGroup") return unexpectedOperation("group-screen-removal mutation", name);
    expect(variables).toEqual({ userId: MEMBER_UID, userGroupId: GROUP_ID });
    pendingRemoval = new Promise(resolve => {
      releaseRemoval = () => {
        releaseRemoval = undefined;
        membershipExists = false;
        resolve({ data: { userUserGroup_delete: { userId: MEMBER_UID, userGroupId: GROUP_ID } }, extensions: {} });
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
        metadataObservations.push({ membership: membershipExists, allowed: serverAllowsAccess(), administrator: serverAdminAccess });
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
      default: return unexpectedOperation("group-screen-removal callable", name);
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
async function startRemoval() {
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
  await act(async () => navigateFrame("/admin/groups"));
  const editor = await screen.findByRole("main", { name: "Group administration" });
  const user = userEvent.setup();
  await user.click(await within(editor).findByRole("button", { name: `Expand ${GROUP_NAME}` }));
  const memberCell = await within(editor).findByRole("cell", { name: "Invented Operator" });
  const row = memberCell.closest("tr");
  expect(row).not.toBeNull();
  // The explicit-user row has one removal icon, distinct from the group-level
  // Edit/Delete controls. Use the real row button, not a substitute handler.
  await user.click(within(row!).getByRole("button"));
  expect(window.confirm).toHaveBeenCalledWith("Are you sure you want to remove this user from the user group?");
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0]).toEqual(["RemoveUserFromUserGroup", { userId: MEMBER_UID, userGroupId: GROUP_ID }]);
  expect(membershipExists).toBe(true);
  expect(invalidation.invalidateUserSectionAccess).not.toHaveBeenCalled();
  expect(groupDetailObservations).toEqual([true]);
}
async function completeRemoval() {
  await act(async () => { releaseRemoval!(); await pendingRemoval; });
  await waitFor(() => expect(invalidation.invalidateUserSectionAccess).toHaveBeenCalledOnce());
  // The group screen intentionally refreshes its group projection after
  // departure, in parallel with shared access. Await both real refresh paths.
  await act(async () => {
    await vi.mocked(invalidation.invalidateUserSectionAccess).mock.results[0].value;
    await Promise.all(vi.mocked(authoritative.refreshDataConnectQuery).mock.results.map(result => result.value));
  });
  expect(membershipExists).toBe(false);
  expect(groupDetailObservations).toEqual([true, false]);
  await waitFor(() => expect(navigationHasSection()).toBe(false));
  expect(screen.queryByText(/User removed from group|The latest group data could not be loaded/)).not.toBeInTheDocument();
  expect(write).toHaveBeenCalledOnce();
}
async function expectSdkMembershipCurrent() {
  const readsBefore = read.mock.calls.length;
  const navigation = await executeQuery(getSectionsForUserRef(context.dc));
  const membership = await executeQuery(getUserAccessGroupsRef(context.dc));
  const detail = await executeQuery(getUserGroupByIdRef(context.dc, { id: GROUP_ID }));
  expect(navigation.data.user?.userGroups).toEqual([]);
  expect(membership.data.user?.userGroups).toEqual([]);
  expect(detail.data.userGroup?.id).toBe(GROUP_ID);
  expect(detail.data.userGroup?.users).toEqual([]);
  expect(detail.data.userGroup?.purposeLinks).toHaveLength(1);
  expect(detail.data.userGroup?.purposeLinks[0].section.id).toBe(SECTION_ID);
  expect(detail.data.userGroup?.purposeLinks[0].purposes).toEqual([SectionUserGroupPurpose.ACCESS]);
  const appGroups = queryClient.getQueriesData({ queryKey: ["GetUserGroupById"] });
  expect(appGroups).toHaveLength(1);
  expect(appGroups[0][1]).toEqual(detail.data);
  expect(read).toHaveBeenCalledTimes(readsBefore);
}

describe("departed User Groups membership removal", () => {
  it("refreshes warm Home/navigation and the group projection without deleting the section link", async () => {
    await startRemoval();
    const summary = getFreshSectionEventSummaries(queryClient, SECTION_ID)!;
    const lateSummary = captureSectionEventSummaryRead(queryClient, SECTION_ID);
    const session = captureSession();
    const before = { reads: sectionReads(), summaries: summaryCalls() };
    await act(async () => navigateFrame("/"));
    await expectWarmHome();
    expect(sectionReads()).toBe(before.reads);
    expect(summaryCalls()).toBe(before.summaries);
    await completeRemoval();
    const home = screen.getByRole("main", { name: "Member Home" });
    expect(within(home).queryByText(SECTION_NAME, { exact: true })).not.toBeInTheDocument();
    expect(within(home).queryByText(EVENT_TITLE)).not.toBeInTheDocument();
    expect(sectionReads()).toBeGreaterThan(before.reads);
    expect(isSessionCurrent(session)).toBe(true);
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
    rememberSectionEventSummaries(queryClient, summary, lateSummary);
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
    await expectSdkMembershipCurrent();
    // Administrator viewing is still server-authorized on a direct revisit.
    const metadataBefore = metadataObservations.length;
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID)));
    await screen.findByRole("heading", { name: EVENT_TITLE, level: 2 });
    expect(metadataObservations).toHaveLength(metadataBefore + 1);
    expect(metadataObservations.at(-1)).toEqual({ membership: false, allowed: true, administrator: true });
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("rechecks the already-open event and preserves authoritative administrator viewing", async () => {
    await startRemoval();
    await act(async () => navigateFrame(memberEventPath(SECTION_ID, EVENT_ID)));
    await screen.findByRole("heading", { name: EVENT_TITLE, level: 2 });
    const metadataBefore = metadataObservations.length;
    await completeRemoval();
    // Stay on the same event: a navigation/remount could hide a missed recheck.
    await waitFor(() => expect(metadataObservations).toHaveLength(metadataBefore + 1));
    expect(metadataObservations.at(-1)).toEqual({ membership: false, allowed: true, administrator: true });
    await screen.findByRole("heading", { name: EVENT_TITLE, level: 2 });
    // An allowed recheck must not be followed by a delayed local denial. Flush
    // React between steps instead of batching the whole observation in one act.
    // This bounded window does not guarantee arbitrary future callbacks.
    for (let tick = 0; tick < 12; tick += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    }
    expect(screen.getByRole("heading", { name: EVENT_TITLE, level: 2 })).toBeInTheDocument();
    expect(metadataObservations).toHaveLength(metadataBefore + 1);
    expect(screen.getByLabelText("Current route")).toHaveTextContent(memberEventPath(SECTION_ID, EVENT_ID));
    expect(screen.queryByRole("heading", { name: "Section unavailable" })).not.toBeInTheDocument();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("preserves the replacement Create editor and its unsaved draft", async () => {
    await startRemoval();
    await act(async () => navigateFrame("/admin/sections?create=section"));
    const replacement = await screen.findByRole("dialog", { name: "Create Section" });
    const name = within(replacement).getByLabelText("Section Name");
    const description = within(replacement).getByLabelText("Description");
    fireEvent.change(name, { target: { value: DRAFT_NAME } });
    fireEvent.change(description, { target: { value: DRAFT_DESCRIPTION } });
    await completeRemoval();
    // Flush React during the bounded MUI exit window; a single long act could
    // batch an incorrect delayed close until after the observation.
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

  it.each([null, "replacement-admin"])("cannot affect replacement caches/drafts after session retirement to %s", async uid => {
    await startRemoval();
    const mutation = vi.mocked(execution.executeDataConnectMutation).mock.results[0].value;
    const sdkNavigationBeforeRetirement = copy((await executeQuery(getSectionsForUserRef(context.dc))).data);
    const sdkMembershipBeforeRetirement = copy((await executeQuery(getUserAccessGroupsRef(context.dc))).data);
    const sdkGroupBeforeRetirement = copy((await executeQuery(getUserGroupByIdRef(context.dc, { id: GROUP_ID }))).data);
    const session = captureSession();
    const oldClient = queryClient;
    const appGroupBeforeRetirement = copy(oldClient.getQueryData(["GetUserGroupById", { id: GROUP_ID }]));
    cleanup();
    owner.observe(uid);
    expect(isSessionCurrent(session)).toBe(false);
    uninstallRuntime();
    queryClient = newClient(); installOwner(uid);
    const replacementNavigation = { owner: uid, marker: "Replacement navigation" };
    const replacementSummary = { marker: "Replacement event summary" };
    const replacementGroup = { owner: uid, marker: "Replacement group projection" };
    queryClient.setQueryData(["GetSectionsForUser", null], replacementNavigation);
    queryClient.setQueryData([...SECTION_EVENT_SUMMARIES_KEY, "replacement"], replacementSummary);
    queryClient.setQueryData(["GetUserGroupById", { id: GROUP_ID }], replacementGroup);
    render(<QueryClientProvider client={queryClient}><ReplacementDraft /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Replacement session draft"), { target: { value: DRAFT_NAME } });
    const fences = [oldClient, queryClient].flatMap(client => [
      vi.spyOn(client, "invalidateQueries"), vi.spyOn(client, "removeQueries"), vi.spyOn(client, "cancelQueries"),
    ]);
    const readsBefore = read.mock.calls.length;
    const callsBefore = callable.mock.calls.length;
    await act(async () => {
      releaseRemoval!(); await pendingRemoval;
      await expect(mutation).rejects.toBeInstanceOf(SessionChangedError);
    });
    // Keep the replacement session installed while delayed old callbacks could
    // run. Flush React between steps and inspect all effects after the window.
    // This bounded observation does not guarantee arbitrary future callbacks.
    for (let tick = 0; tick < 12; tick += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    }
    expect(membershipExists).toBe(false);
    expect(invalidation.invalidateUserSectionAccess).not.toHaveBeenCalled();
    fences.forEach(spy => expect(spy).not.toHaveBeenCalled());
    expect(read).toHaveBeenCalledTimes(readsBefore);
    expect(callable).toHaveBeenCalledTimes(callsBefore);
    expect((await executeQuery(getSectionsForUserRef(context.dc))).data).toEqual(sdkNavigationBeforeRetirement);
    expect((await executeQuery(getUserAccessGroupsRef(context.dc))).data).toEqual(sdkMembershipBeforeRetirement);
    expect((await executeQuery(getUserGroupByIdRef(context.dc, { id: GROUP_ID }))).data).toEqual(sdkGroupBeforeRetirement);
    expect(read).toHaveBeenCalledTimes(readsBefore);
    expect(oldClient.getQueryData(["GetUserGroupById", { id: GROUP_ID }])).toEqual(appGroupBeforeRetirement);
    expect(queryClient.getQueryData(["GetSectionsForUser", null])).toEqual(replacementNavigation);
    expect(queryClient.getQueryData([...SECTION_EVENT_SUMMARIES_KEY, "replacement"])).toEqual(replacementSummary);
    expect(queryClient.getQueryData(["GetUserGroupById", { id: GROUP_ID }])).toEqual(replacementGroup);
    expect(screen.getByLabelText("Replacement session draft")).toHaveValue(DRAFT_NAME);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);
});
