import { useEffect } from "react";
import { setImmediate } from "node:timers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { executeQuery, getDataConnect, type DataConnect } from "firebase/data-connect";
import {
  connectorConfig, getEventByIdRef, getEventsForSectionRef, MembershipStatus, SectionType,
  SectionUserGroupPurpose, TicketAudience,
} from "@dataconnect/generated";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "../../../../test-utils";
import SectionEventsManager from "../SectionEventsManager";
import MemberWelcomePage from "../../../welcome/components/MemberWelcomePage";
import SectionDetail from "../../../sections/components/SectionDetail";
import { useGetSectionsForUser } from "../../../../shared/query/authoritativeHooks";
import { dataConnectQueryOptions } from "../../../../shared/query/authoritativeDataConnect";
import * as authoritativeDataConnect from "../../../../shared/query/authoritativeDataConnect";
import { getFreshSectionEventSummaries } from "../../../../shared/query/sectionEventSummaryCache";
import { eventEditorPath, eventManagementPath, memberEventPath, sectionManagementPath, sectionPath, ticketEditorPath } from "../../../../shared/navigation/sectionRoutes";
import { captureSession, createSessionLifecycle, installSessionRuntime, isSessionCurrent, SessionChangedError } from "../../../../shared/appShell/sessionLifecycle";
import * as execution from "../../../../shared/query/dataConnectExecution";

// Keep the installed SDK/cache, callable session wrapper, query policy, real
// administration/Home/section/lazy booking views and drafts. Network replies,
// Firebase configuration/identity and the admin-claim hook are synthetic.
// Unexpected I/O fails closed; this is not a server authorization test.
vi.unmock("firebase/data-connect");
const context = vi.hoisted(() => ({ dc: undefined as unknown as DataConnect, uid: "ticket-admin" }));
const callable = vi.hoisted(() => vi.fn());
vi.mock("../../../../config/firebase", () => ({
  get dataConnect() { return context.dc; },
  auth: { get currentUser() { return { uid: context.uid }; } }, functions: {},
}));
vi.mock("../../../users/hooks/useAdminClaim", () => ({ useAdminClaim: () => true }));
vi.mock("firebase/functions", () => ({
  httpsCallable: (_functions: unknown, name: string) => (args: unknown) => callable(name, args),
}));

const SECTION_ID = "11111111-1111-4111-8111-111111111111";
const EVENT_ID = "22222222-2222-4222-8222-222222222222";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const DELETED_ID = "44444444-4444-4444-8444-444444444444";
const RETAINED_ID = "55555555-5555-4555-8555-555555555555";
const DELETED_TITLE = "Unused ticket to delete";
const RETAINED_TITLE = "Retained member ticket";
const SECTION_NAME = "Synthetic event section";
const EVENT_TITLE = "Synthetic upcoming dinner";
const DIETARY_DRAFT = "Invented unsaved dietary note";
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const group = { id: GROUP_ID, name: "Synthetic members", membershipStatuses: [MembershipStatus.REGULAR] };
const section = {
  id: SECTION_ID, name: SECTION_NAME, type: SectionType.EVENTS, description: "Synthetic section",
  purposeLinks: [{ purposes: [SectionUserGroupPurpose.ACCESS, SectionUserGroupPurpose.BOOKER], userGroup: group }],
};
const ticket = (id: string, title: string, sortOrder: number) => ({
  id, title, description: "Synthetic unused category", price: 0, sortOrder,
  audience: TicketAudience.MEMBER, includesDinner: true, includesSymposium: false, userGroup: group,
});
let app: FirebaseApp;
let queryClient: QueryClient;
let owner: ReturnType<typeof createSessionLifecycle>;
let uninstallRuntime: () => void;
let navigateFrame: ReturnType<typeof useNavigate>;
let ticketTypes: ReturnType<typeof ticket>[];
let event: {
  id: string; title: string; location: string; details: null; sponsors: null; guestOfHonour: null;
  startDateTime: string; endDateTime: string; bookingStartDateTime: string; bookingEndDateTime: string;
  maxGuestsWithoutModeratorApproval: number;
};
let releaseDeletion: (() => void) | undefined;
let rejectDeletion: ((error: Error) => void) | undefined;
let pendingDeletion: Promise<unknown> | undefined;
let eventExists: boolean;
let failingRead: { name: string; error: Error } | undefined;
const clients = new Set<QueryClient>();
const owners = new Set<ReturnType<typeof createSessionLifecycle>>();
const read = vi.fn();
const write = vi.fn();
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhr = vi.fn(() => { throw new Error("unexpected-network"); });

function currentEvent() { return copy({ ...event, section: { id: SECTION_ID }, ticketTypes }); }
function accessibleSections() {
  return { user: { id: context.uid, membershipStatus: MembershipStatus.REGULAR, userGroups: [{ userGroup: {
    ...group, purposeLinks: [{ purposes: [SectionUserGroupPurpose.ACCESS], section }],
  } }] }, allUserGroups: [] };
}
function newClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  clients.add(client);
  return client;
}
function installOwner(uid: string) {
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
function AdminEvent() {
  const { eventId } = useParams();
  return <SectionEventsManager sectionId={SECTION_ID} sectionName={SECTION_NAME} initialEventId={eventId} routeControlled onBack={() => navigateFrame("/")} />;
}
function Journey() {
  const navigate = useNavigate();
  useEffect(() => { navigateFrame = navigate; }, [navigate]);
  const { data } = useGetSectionsForUser(context.dc);
  return <Routes>
    <Route path="/" element={<main aria-label="Member Home"><MemberWelcomePage userData={null} userEmail="synthetic@example.invalid" sectionsData={data} /></main>} />
    <Route path="/sections/:sectionId" element={<MemberSection />} />
    <Route path="/sections/:sectionId/events/:eventId" element={<MemberSection />} />
    <Route path="/sections/:sectionId/manage/events/:eventId" element={<AdminEvent />} />
    <Route path="/sections/:sectionId/manage/events" element={<AdminEvent />} />
    <Route path="/elsewhere" element={<p>Outside administration</p>} />
  </Routes>;
}
function view() {
  return <QueryClientProvider client={queryClient}><MemoryRouter><Journey /></MemoryRouter></QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(execution, "executeDataConnectMutation");
  vi.spyOn(authoritativeDataConnect, "refreshDataConnectQuery");
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
  clients.clear(); owners.clear(); releaseDeletion = undefined; rejectDeletion = undefined; pendingDeletion = undefined;
  eventExists = true; failingRead = undefined;
  ticketTypes = [ticket(DELETED_ID, DELETED_TITLE, 0), ticket(RETAINED_ID, RETAINED_TITLE, 1)];
  const tomorrow = Date.now() + 86_400_000;
  event = {
    id: EVENT_ID, title: EVENT_TITLE, location: "Invented hall", details: null, sponsors: null, guestOfHonour: null,
    startDateTime: new Date(tomorrow).toISOString(), endDateTime: new Date(tomorrow + 3_600_000).toISOString(),
    bookingStartDateTime: new Date(tomorrow - 172_800_000).toISOString(),
    bookingEndDateTime: new Date(tomorrow - 3_600_000).toISOString(), maxGuestsWithoutModeratorApproval: 0,
  };
  queryClient = newClient(); installOwner("ticket-admin");
  // Generated preference mutation hooks take their unused refs from the default
  // app. Bind that same SDK instance to the in-memory transport as app readers.
  app = initializeApp({ projectId: "offline-ticket-deletion", apiKey: "fake" });
  context.dc = getDataConnect(app, connectorConfig);
  read.mockImplementation(async (name: string, variables: Record<string, unknown>) => {
    if (name === failingRead?.name) throw failingRead.error;
    if (name === "GetEventById") expect(variables).toEqual({ id: EVENT_ID });
    if (name === "GetEventsForSection" || name === "GetSectionAnnouncementOptOut") expect(variables).toEqual({ sectionId: SECTION_ID });
    if (name === "GetMyBookingsForEvent") expect(variables).toEqual({ eventId: EVENT_ID });
    let data: unknown;
    switch (name) {
      case "GetSectionsForUser": data = accessibleSections(); break;
      case "GetUserAccessGroups": data = { user: { id: context.uid, userGroups: [{ userGroup: group }] } }; break;
      case "GetCurrentUser": data = { user: { id: context.uid, firstName: "Synthetic", lastName: "Member", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR } }; break;
      case "GetMyBookingsForEvent": data = { user: { id: context.uid, bookings: [], bookingTicketOrders: [] } }; break;
      case "GetSectionAnnouncementOptOut": data = { sectionAnnouncementOptOut: null }; break;
      case "GetEventsForSection": data = { section: { id: SECTION_ID, events: eventExists ? [event] : [] } }; break;
      case "GetEventById": data = { event: eventExists ? currentEvent() : null }; break;
      case "ListSectionTicketAccessGroups": data = { userGroups: [group] }; break;
      default: throw new Error(`Unmodelled ticket freshness read: ${name}`);
    }
    return { data: copy(data), extensions: {} };
  });
  write.mockImplementation((name: string, variables: { id: string }) => {
    if (!((name === "DeleteTicketType" && variables.id === DELETED_ID) || (name === "DeleteEvent" && variables.id === EVENT_ID))) throw new Error("Only the modelled unused ticket/event deletion is allowed");
    pendingDeletion = new Promise((resolve, reject) => {
      releaseDeletion = () => {
        releaseDeletion = undefined; rejectDeletion = undefined;
        if (name === "DeleteEvent") eventExists = false;
        else ticketTypes = ticketTypes.filter(row => row.id !== variables.id);
        resolve({ data: { [name === "DeleteEvent" ? "event_delete" : "ticketType_delete"]: { id: variables.id } }, extensions: {} });
      };
      rejectDeletion = error => { releaseDeletion = undefined; rejectDeletion = undefined; reject(error); };
    });
    return pendingDeletion;
  });
  (context.dc as DataConnect & { _transportClass: unknown })._transportClass = class {
    invokeQuery = read; invokeMutation = write; _setCallerSdkType() { /* SDK-local metadata only. */ }
  };
  callable.mockImplementation(async (name: string, args: { sectionId?: string; eventId?: string }) => {
    switch (name) {
      case "getSectionEventsForUser": expect(args.sectionId).toBe(SECTION_ID); return { data: copy({ events: eventExists ? [event] : [] }) };
      case "getSectionForUser": expect(args.sectionId).toBe(SECTION_ID); return { data: copy({ section, hasAccess: true, canModerate: true }) };
      case "getEventForUser": expect(args.eventId).toBe(EVENT_ID); return { data: { event: eventExists ? currentEvent() : null } };
      default: throw new Error(`Unmodelled ticket freshness callable: ${name}`);
    }
  });
});

afterEach(async () => {
  try {
    cleanup();
    owners.forEach(lifecycle => lifecycle.retire());
    releaseDeletion?.();
    await pendingDeletion?.catch(() => undefined);
    clients.forEach(client => client.clear());
    uninstallRuntime();
    await deleteApp(app);
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(unexpectedXhr).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

function linkTo(container: HTMLElement, path: string) {
  const link = within(container).getAllByRole("link").find(row => row.getAttribute("href") === path);
  if (!link) throw new Error(`Missing application link: ${path}`);
  return link;
}
async function homeToBooking() {
  const user = userEvent.setup();
  const home = await screen.findByRole("main", { name: "Member Home" });
  await within(home).findByText(EVENT_TITLE);
  await user.click(linkTo(home, sectionPath(SECTION_ID)));
  const sectionView = await screen.findByRole("main", { name: "Member section" });
  await within(sectionView).findByText(EVENT_TITLE);
  await user.click(linkTo(sectionView, memberEventPath(SECTION_ID, EVENT_ID)));
  await user.click(await screen.findByRole("link", { name: "Book this event" }));
  await screen.findByRole("radio", { name: new RegExp(RETAINED_TITLE) }, { timeout: 5_000 });
}
async function warmJourney() {
  const mounted = render(view());
  await homeToBooking();
  await userEvent.setup().click(screen.getByRole("radio", { name: new RegExp(DELETED_TITLE) }));
  fireEvent.change(screen.getByRole("textbox", { name: "Dietary requirements" }), { target: { value: DIETARY_DRAFT } });
  expect(screen.getByRole("radio", { name: new RegExp(DELETED_TITLE) })).toBeChecked();
  expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)?.events[0].id).toBe(EVENT_ID);
  return mounted;
}
async function openDeletion(kind: "event" | "ticket type") {
  await act(async () => navigateFrame(kind === "event" ? sectionManagementPath(SECTION_ID, "events") : eventManagementPath(SECTION_ID, EVENT_ID, "tickets")));
  const opener = await screen.findByRole("button", { name: `Delete ${kind === "event" ? EVENT_TITLE : DELETED_TITLE}` });
  await userEvent.setup().click(opener);
  return opener;
}
async function startDeletion(kind: "event" | "ticket type" = "ticket type") {
  await openDeletion(kind);
  await userEvent.setup().click(within(screen.getByRole("dialog", { name: `Delete ${kind}?` })).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0]).toEqual([kind === "event" ? "DeleteEvent" : "DeleteTicketType", { id: kind === "event" ? EVENT_ID : DELETED_ID }]);
  expect(ticketTypes.map(row => row.id)).toContain(DELETED_ID);
  // This observable retirement is required even if the transport later rejects.
  expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toBeUndefined();
}
async function settleDeletion(options: { writeError?: Error; refreshError?: Error } = {}) {
  await act(async () => {
    if (options.writeError) rejectDeletion!(options.writeError);
    else releaseDeletion!();
    await pendingDeletion?.catch(error => { expect(error).toBe(options.writeError); });
    // Observe the actual session-wrapped write and real refresh promises, not
    // just the earlier transport resolution or a transient rendered snapshot.
    await settleObservedPromise(vi.mocked(execution.executeDataConnectMutation).mock.results[0].value.catch((error: unknown) => {
      if (options.writeError) { expect(error).toBe(options.writeError); return; }
      if (!(error instanceof SessionChangedError)) throw error;
    }));
    const refreshes = vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.results.map(result => result.value);
    if (options.refreshError) {
      await settleObservedPromise(Promise.allSettled(refreshes).then(results => {
        const failures = results.filter(result => result.status === "rejected");
        expect(failures).toHaveLength(1);
        expect(failures[0].reason).toBe(options.refreshError);
      }));
    } else await settleObservedPromise(Promise.all(refreshes));
  });
  if (vi.isFakeTimers()) {
    // First commit React's settlement updates, then let their MUI exit timers
    // run. This is a bounded setTimeout observation, not arbitrary future work.
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  }
}
async function settleObservedPromise(promise: Promise<unknown>) {
  if (!vi.isFakeTimers()) { await promise; return; }
  let settled = false;
  let failed = false;
  let failure: unknown;
  // SDK/query notifications can themselves use timers. Drive that scheduler
  // while observing the actual promise, rather than deadlocking on frozen time.
  const observed = promise.then(() => { settled = true; }, error => { settled = true; failed = true; failure = error; });
  for (let tick = 0; !settled && tick < 100; tick++) await vi.advanceTimersByTimeAsync(10);
  expect(settled, "The synthetic SDK operation must settle while its virtual scheduler is driven").toBe(true);
  await observed;
  if (failed) throw failure;
}
const detailKey = () => dataConnectQueryOptions(getEventByIdRef(context.dc, { id: EVENT_ID })).queryKey;
const catalogueIds = () => queryClient.getQueryData<{ event: { ticketTypes: { id: string }[] } }>(detailKey())?.event.ticketTypes.map(row => row.id);
const adminReadCounts = () => ({
  detail: read.mock.calls.filter(([name]) => name === "GetEventById").length,
  list: read.mock.calls.filter(([name]) => name === "GetEventsForSection").length,
});

async function openReplacementDraft(kind: "event" | "ticket type") {
  await act(async () => navigateFrame(kind === "event" ? eventEditorPath(SECTION_ID) : ticketEditorPath(SECTION_ID, EVENT_ID)));
  const dialog = await screen.findByRole("dialog", { name: kind === "event" ? "Add event" : "Add ticket type" });
  fireEvent.change(within(dialog).getByLabelText(/^title/i), { target: { value: `Unrelated ${kind} draft` } });
  if (kind === "ticket type") {
    fireEvent.change(within(dialog).getByLabelText(/^price/i), { target: { value: "17" } });
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("combobox", { name: /access group/i }));
    await user.click(await screen.findByRole("option", { name: group.name }));
  } else fireEvent.change(within(dialog).getByLabelText(/^location/i), { target: { value: "Unrelated draft location" } });
  return dialog;
}

function expectReplacementDraft(kind: "event" | "ticket type", suffix = "") {
  const dialog = screen.getByRole("dialog", { name: kind === "event" ? "Add event" : "Add ticket type" });
  expect(dialog).toBeVisible();
  expect(within(dialog).getByLabelText(/^title/i)).toHaveValue(`Unrelated ${kind} draft${suffix}`);
  if (kind === "ticket type") {
    expect(within(dialog).getByLabelText(/^price/i)).toHaveValue(17);
    expect(within(dialog).getByRole("combobox", { name: /access group/i })).toHaveValue(group.name);
  } else expect(within(dialog).getByLabelText(/^location/i)).toHaveValue("Unrelated draft location");
  expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();
}

describe("ticket deletion after leaving administration", () => {
  it("refreshes warm Home → section → booking and preserves the remaining draft without replaying deletion", async () => {
    await warmJourney();
    await startDeletion();
    const session = captureSession();
    const adminReadsBefore = adminReadCounts();
    await act(async () => navigateFrame("/elsewhere"));
    await screen.findByText("Outside administration");
    await settleDeletion();
    await waitFor(() => expect(catalogueIds()).toEqual([RETAINED_ID]));
    expect(adminReadCounts()).toEqual({ detail: adminReadsBefore.detail + 1, list: adminReadsBefore.list + 1 });
    expect(isSessionCurrent(session)).toBe(true);
    // A default/cache-preferring installed-SDK read must also see the refresh;
    // a mocked TanStack snapshot alone would not establish this boundary.
    const readsBeforeSdk = read.mock.calls.length;
    expect((await executeQuery(getEventByIdRef(context.dc, { id: EVENT_ID }))).data.event?.ticketTypes.map(row => row.id)).toEqual([RETAINED_ID]);
    expect(read).toHaveBeenCalledTimes(readsBeforeSdk);
    await act(async () => navigateFrame("/"));
    await homeToBooking();
    expect(screen.queryByRole("radio", { name: new RegExp(DELETED_TITLE) })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: new RegExp(RETAINED_TITLE) })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Dietary requirements" })).toHaveValue(DIETARY_DRAFT);
    expect(callable.mock.calls.filter(([name]) => name === "getSectionEventsForUser")).toHaveLength(2);
    expect(callable.mock.calls.filter(([name]) => name === "getEventForUser")).toHaveLength(2);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("keeps a replacement ticket editor and its unsaved fields when the departed deletion settles", async () => {
    await warmJourney();
    await startDeletion();
    await act(async () => navigateFrame(ticketEditorPath(SECTION_ID, EVENT_ID)));
    const title = await screen.findByLabelText(/^title/i);
    fireEvent.change(title, { target: { value: "Separate unsaved ticket" } });
    fireEvent.change(screen.getByLabelText(/^price/i), { target: { value: "17" } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: /access group/i }));
    await user.click(await screen.findByRole("option", { name: group.name }));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    await settleDeletion();
    expect(catalogueIds()).toEqual([RETAINED_ID]);
    expect(screen.getByLabelText(/^title/i)).toHaveValue("Separate unsaved ticket");
    expect(screen.getByLabelText(/^price/i)).toHaveValue(17);
    expect(screen.getByRole("combobox", { name: /access group/i })).toHaveValue(group.name);
    expect(screen.getByRole("dialog", { name: "Add ticket type" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(screen.queryByText("Ticket type deleted", { exact: true })).not.toBeInTheDocument();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it("does not refresh or overwrite replacement-session caches and drafts when the old deletion completes", async () => {
    const oldView = await warmJourney();
    await startDeletion();
    const oldSession = captureSession();
    oldView.unmount();
    owner.retire(); uninstallRuntime();
    queryClient = newClient(); installOwner("replacement-member");
    render(view());
    await homeToBooking();
    expect(screen.getByRole("textbox", { name: "Dietary requirements" })).toHaveValue("");
    fireEvent.change(screen.getByRole("textbox", { name: "Dietary requirements" }), { target: { value: "Replacement member draft" } });
    await queryClient.fetchQuery(dataConnectQueryOptions(getEventByIdRef(context.dc, { id: EVENT_ID })));
    await queryClient.fetchQuery(dataConnectQueryOptions(getEventsForSectionRef(context.dc, { sectionId: SECTION_ID })));
    const beforeCache = copy(queryClient.getQueryData(detailKey()));
    const beforeSummaries = copy(getFreshSectionEventSummaries(queryClient, SECTION_ID));
    const readsBeforeSdkSnapshot = read.mock.calls.length;
    const beforeSdkDetail = copy((await executeQuery(getEventByIdRef(context.dc, { id: EVENT_ID }))).data);
    const beforeSdkList = copy((await executeQuery(getEventsForSectionRef(context.dc, { sectionId: SECTION_ID }))).data);
    expect(read).toHaveBeenCalledTimes(readsBeforeSdkSnapshot);
    expect(beforeSdkDetail.event?.ticketTypes.map(row => row.id)).toEqual([DELETED_ID, RETAINED_ID]);
    const readsBefore = read.mock.calls.length;
    const callablesBefore = callable.mock.calls.length;
    const replacementSession = captureSession();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    await settleDeletion();
    await act(async () => { await expect(vi.mocked(execution.executeDataConnectMutation).mock.results[0].value).rejects.toBeInstanceOf(SessionChangedError); });
    expect(ticketTypes.map(row => row.id)).toEqual([RETAINED_ID]);
    expect(isSessionCurrent(oldSession)).toBe(false);
    expect(isSessionCurrent(replacementSession)).toBe(true);
    expect(queryClient.getQueryData(detailKey())).toEqual(beforeCache);
    expect(getFreshSectionEventSummaries(queryClient, SECTION_ID)).toEqual(beforeSummaries);
    expect((await executeQuery(getEventByIdRef(context.dc, { id: EVENT_ID }))).data).toEqual(beforeSdkDetail);
    expect((await executeQuery(getEventsForSectionRef(context.dc, { sectionId: SECTION_ID }))).data).toEqual(beforeSdkList);
    expect(screen.getByRole("textbox", { name: "Dietary requirements" })).toHaveValue("Replacement member draft");
    expect(read).toHaveBeenCalledTimes(readsBefore);
    expect(callable).toHaveBeenCalledTimes(callablesBefore);
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);
});

describe("departed deletion confirmation lifecycle", () => {
  it.each(["event", "ticket type"] as const)("closes the settled %s confirmation without closing or changing a replacement draft", async kind => {
    await warmJourney();
    await startDeletion(kind);
    await openReplacementDraft(kind);
    const title = screen.getByLabelText(/^title/i);
    act(() => title.focus());
    expect(title).toHaveFocus();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    await settleDeletion();
    expect(screen.queryByRole("dialog", { name: `Delete ${kind}?`, hidden: true })).not.toBeInTheDocument();
    expectReplacementDraft(kind);
    expect(title).toHaveFocus();
    await act(async () => { await settleObservedPromise(userEvent.setup().keyboard(" continued")); });
    expectReplacementDraft(kind, " continued");
    expect(kind === "event" ? eventExists : ticketTypes.some(row => row.id === DELETED_ID)).toBe(false);
    expect(write).toHaveBeenCalledOnce();
    // Closing the replacement must not uncover a second, stuck confirmation.
    act(() => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" })));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(["event", "ticket type"] as const)("releases a departed rejected %s confirmation without refreshing, retrying or changing the replacement draft", async kind => {
    await warmJourney();
    await startDeletion(kind);
    await openReplacementDraft(kind);
    const title = screen.getByLabelText(/^title/i);
    act(() => title.focus());
    expect(title).toHaveFocus();
    const readsBefore = adminReadCounts();
    const failure = new Error(kind === "event" ? "EVENT_HAS_TICKETS" : "TICKET_TYPE_IN_USE");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    await settleDeletion({ writeError: failure });
    await expect(vi.mocked(execution.executeDataConnectMutation).mock.results[0].value).rejects.toBe(failure);
    expect(screen.queryByRole("dialog", { name: `Delete ${kind}?`, hidden: true })).not.toBeInTheDocument();
    expectReplacementDraft(kind);
    expect(title).toHaveFocus();
    await act(async () => { await settleObservedPromise(userEvent.setup().keyboard(" continued")); });
    expectReplacementDraft(kind, " continued");
    expect(adminReadCounts()).toEqual(readsBefore);
    expect(eventExists).toBe(true);
    expect(ticketTypes.map(row => row.id)).toEqual([DELETED_ID, RETAINED_ID]);
    expect(write).toHaveBeenCalledOnce();
    // A fresh confirmation is usable after the rejection; the old lock must
    // remain held only for its own mutation, never for the abandoned dialog.
    await act(async () => navigateFrame(kind === "event" ? sectionManagementPath(SECTION_ID, "events") : eventManagementPath(SECTION_ID, EVENT_ID, "tickets")));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    act(() => fireEvent.click(screen.getByRole("button", { name: `Delete ${kind === "event" ? EVENT_TITLE : DELETED_TITLE}` })));
    const fresh = screen.getByRole("dialog", { name: `Delete ${kind}?` });
    expect(within(fresh).getByRole("button", { name: "Delete" })).toBeEnabled();
    expect(within(fresh).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);

  it.each(["event", "ticket type"] as const)("consumes a failed departed %s refresh without an unhandled rejection or replay, and fresh member reads still work", async kind => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      await warmJourney();
      await startDeletion(kind);
      await openReplacementDraft(kind);
      const failure = new Error("Synthetic post-delete detail read failure");
      failingRead = { name: kind === "event" ? "GetEventsForSection" : "GetEventById", error: failure };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
      await settleDeletion({ refreshError: failure });
      // Node reports an unhandled async event-handler rejection at a host-turn
      // boundary; do not replace that observation with an immediate negative.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      const failedKey = kind === "event" ? dataConnectQueryOptions(getEventsForSectionRef(context.dc, { sectionId: SECTION_ID })).queryKey : detailKey();
      expect(queryClient.getQueryState(failedKey)?.isInvalidated).toBe(true);
      expect(screen.queryByRole("dialog", { name: `Delete ${kind}?`, hidden: true })).not.toBeInTheDocument();
      expectReplacementDraft(kind);
      expect(screen.queryByRole("button", { name: "Retry refresh", hidden: true })).not.toBeInTheDocument();
      expect(screen.queryByText(kind === "event" ? `Event "${EVENT_TITLE}" deleted` : "Ticket type deleted", { exact: true })).not.toBeInTheDocument();
      expect(write).toHaveBeenCalledOnce();
      failingRead = undefined;
      vi.useRealTimers();
      await act(async () => navigateFrame("/"));
      if (kind === "ticket type") {
        await homeToBooking();
        expect(screen.queryByRole("radio", { name: new RegExp(DELETED_TITLE) })).not.toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: "Dietary requirements" })).toHaveValue(DIETARY_DRAFT);
      } else {
        const home = await screen.findByRole("main", { name: "Member Home" });
        await within(home).findByText(/^Nothing in the diary yet/);
        expect(within(home).queryByText(EVENT_TITLE)).not.toBeInTheDocument();
      }
      expect(write).toHaveBeenCalledOnce();
    } finally { process.off("unhandledRejection", unhandled); }
  }, 20_000);

  it.each([
    ["event", "Cancel"], ["event", "Escape"],
    ["ticket type", "Cancel"], ["ticket type", "Escape"],
  ] as const)("returns focus to the surviving %s opener after ordinary %s", async (kind, action) => {
    await warmJourney();
    const opener = await openDeletion(kind);
    const dialog = screen.getByRole("dialog", { name: `Delete ${kind}?` });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    const user = userEvent.setup();
    if (action === "Cancel") await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    else await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
    expect(write).not.toHaveBeenCalled();
  }, 20_000);

  it.each(["event", "ticket type"] as const)("keeps a current-view rejected %s confirmation usable through its transition window", async kind => {
    await warmJourney();
    await startDeletion(kind);
    const failure = new Error(kind === "event" ? "EVENT_HAS_TICKETS" : "TICKET_TYPE_IN_USE");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    await settleDeletion({ writeError: failure });
    const dialog = screen.getByRole("dialog", { name: `Delete ${kind}?` });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(kind === "event"
      ? "This event cannot be deleted because tickets already exist."
      : "This ticket type cannot be deleted because tickets already exist.");
    expect(within(dialog).getByRole("button", { name: "Delete" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(write).toHaveBeenCalledOnce();
  }, 20_000);
});
