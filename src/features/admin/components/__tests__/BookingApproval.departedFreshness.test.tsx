import { useEffect } from "react";
import { setImmediate } from "node:timers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { executeQuery, getDataConnect, type DataConnect } from "firebase/data-connect";
import {
  BookingApprovalStatus, BookingStatus, connectorConfig, getMyBookingsRef,
  getMyBookingsForEventRef, getMyTicketOrdersRef, getMyBookingPaymentAdjustmentsRef,
  listEventBookingsForAdminRef, listTicketOrdersForAdminRef, listBookingPaymentAdjustmentsForAdminRef,
  MembershipStatus, SectionType, SectionUserGroupPurpose, TicketAudience,
} from "@dataconnect/generated";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "../../../../test-utils";
import SectionEventsManager from "../SectionEventsManager";
import type { EventBookingAdminRow } from "../sectionEventsManagerTypes";
import SectionDetail from "../../../sections/components/SectionDetail";
import MyBookings from "../../../sections/components/MyBookings";
import { dataConnectQueryOptions } from "../../../../shared/query/authoritativeDataConnect";
import * as authoritativeDataConnect from "../../../../shared/query/authoritativeDataConnect";
import * as firebaseFunctions from "../../../../shared/utils/firebaseFunctions";
import {
  captureSession, createSessionLifecycle, installSessionRuntime, isSessionCurrent,
  SessionChangedError, signOutPrivateSession,
} from "../../../../shared/appShell/sessionLifecycle";
import { eventManagementPath, memberEventPath, ticketEditorPath } from "../../../../shared/navigation/sectionRoutes";

// Retain the installed SDK/cache, callable session wrapper, real routed manager,
// member booking/attendee panels, query hooks and session draft store. Replace
// only final transports, configuration/identity and the admin claim. This is a
// browser-freshness regression, not a server authorization test.
vi.unmock("firebase/data-connect");
const context = vi.hoisted(() => ({ dc: undefined as unknown as DataConnect, uid: null as string | null }));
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
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";
const TYPE_ID = "55555555-5555-4555-8555-555555555555";
const REVISION = 7;
const MEMBER_NAME = "Synthetic Booker";
const SECTION_NAME = "Invented booking section";
const EVENT_TITLE = "Invented approval dinner";
const NOTE = "Synthetic exact revision decision";
const DRAFT_TITLE = "Unrelated unsaved ticket";
const copy = <T,>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const group = { id: GROUP_ID, name: "Invented members", membershipStatuses: [MembershipStatus.REGULAR] };
const section = {
  id: SECTION_ID, name: SECTION_NAME, type: SectionType.EVENTS, description: "Synthetic section",
  purposeLinks: [{ purposes: [SectionUserGroupPurpose.ACCESS, SectionUserGroupPurpose.BOOKER], userGroup: group }],
};
const event = {
  id: EVENT_ID, title: EVENT_TITLE, location: "Invented hall", details: null, sponsors: null, guestOfHonour: null,
  startDateTime: "2099-04-01T18:00:00Z", endDateTime: "2099-04-01T22:00:00Z",
  bookingStartDateTime: "2020-01-01T00:00:00Z", bookingEndDateTime: "2099-03-31T23:00:00Z", maxGuestsWithoutModeratorApproval: 0,
};
const ticket = {
  id: TYPE_ID, title: "Invented paid-price dinner", description: "Synthetic ticket", price: 25, sortOrder: 0,
  audience: TicketAudience.MEMBER, includesDinner: true, includesSymposium: false, userGroup: group,
};
const currentEvent = () => copy({ ...event, section: { id: SECTION_ID }, ticketTypes: [ticket] });
const newBooking = (): EventBookingAdminRow => ({
  id: BOOKING_ID, status: BookingStatus.SUBMITTED, approvalStatus: BookingApprovalStatus.PENDING,
  revisionGroupId: "66666666-6666-4666-8666-666666666666", revisionNumber: REVISION, supersededAt: null,
  accommodationRequested: false, accommodationNote: null, sitNextToUserIds: [],
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", createdBy: "approval-admin", updatedBy: "approval-admin",
  booker: { id: "approval-admin", firstName: "Synthetic", lastName: "Booker", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR, rank: null },
  lines: [{ id: "77777777-7777-4777-8777-777777777777", sortOrder: 0, guestDisplayName: null, dietaryNote: "Synthetic dietary note", ticketType: ticket,
    bookingPlace: { id: "88888888-8888-4888-8888-888888888888", attendanceRemoved: false, attendanceVersion: 1, paymentAllocations: [] } }],
});
let app: FirebaseApp;
let queryClient: QueryClient;
let uninstallRuntime: () => void;
let navigateFrame: ReturnType<typeof useNavigate>;
let booking: EventBookingAdminRow;
let releaseApproval: (() => void) | undefined;
let pendingApproval: Promise<unknown> | undefined;
let heldApprovalActivity: { refreshes: number; invalidations: number } | undefined;
const clients = new Set<QueryClient>();
const owners = new Set<ReturnType<typeof createSessionLifecycle>>();
const read = vi.fn();
const write = vi.fn();
const unexpectedOperations: string[] = [];
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhr = vi.fn(() => { throw new Error("unexpected-network"); });
const ownBookings = () => context.uid === booking.booker.id ? [copy({ ...booking, event: { ...event, section: { id: SECTION_ID, name: SECTION_NAME } } })] : [];
function unexpected(name: string): never { unexpectedOperations.push(name); throw new Error(`Unmodelled approval I/O: ${name}`); }
function newClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  clients.add(client); return client;
}
function installOwner(uid: string) {
  context.uid = uid;
  const lifecycle = createSessionLifecycle(); owners.add(lifecycle); lifecycle.observe(uid);
  uninstallRuntime = installSessionRuntime({ lifecycle, queryClient, retire: () => lifecycle.retire(), signOut: async () => { lifecycle.retire(); context.uid = null; } });
}
function MemberSection() {
  const { sectionId, eventId } = useParams();
  return <main aria-label="Member event"><SectionDetail sectionId={sectionId!} eventId={eventId} onBack={() => navigateFrame("/elsewhere")} /></main>;
}
function AdminEvent() {
  const { eventId } = useParams();
  return <SectionEventsManager sectionId={SECTION_ID} sectionName={SECTION_NAME} initialEventId={eventId} routeControlled onBack={() => navigateFrame("/elsewhere")} />;
}
function Journey() {
  const navigate = useNavigate(); useEffect(() => { navigateFrame = navigate; }, [navigate]);
  return <Routes>
    <Route path="/sections/:sectionId/events/:eventId" element={<MemberSection />} />
    <Route path="/sections/:sectionId/manage/events/:eventId" element={<AdminEvent />} />
    <Route path="/my-bookings" element={<MyBookings onBack={() => navigateFrame("/elsewhere")} />} />
    <Route path="/elsewhere" element={<p>Outside administration</p>} />
  </Routes>;
}
function view(path = "/my-bookings") {
  return <QueryClientProvider client={queryClient}><MemoryRouter initialEntries={[path]}><Journey /></MemoryRouter></QueryClientProvider>;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(firebaseFunctions, "reviewBookingRevision");
  vi.spyOn(authoritativeDataConnect, "refreshDataConnectQuery");
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
  clients.clear(); owners.clear(); unexpectedOperations.length = 0;
  releaseApproval = undefined; pendingApproval = undefined; heldApprovalActivity = undefined; booking = newBooking();
  queryClient = newClient(); vi.spyOn(queryClient, "invalidateQueries"); installOwner("approval-admin");
  // Default generated preference refs and app readers share this real SDK.
  app = initializeApp({ projectId: "offline-departed-booking-approval", apiKey: "fake" });
  context.dc = getDataConnect(app, connectorConfig);
  read.mockImplementation(async (name: string, variables: Record<string, unknown>) => {
    let data: unknown;
    switch (name) {
      case "GetEventById": expect(variables).toEqual({ id: EVENT_ID }); data = { event: currentEvent() }; break;
      case "GetEventsForSection": expect(variables).toEqual({ sectionId: SECTION_ID }); data = { section: { id: SECTION_ID, events: [event] } }; break;
      case "ListEventBookingsForAdmin": expect(variables).toEqual({ eventId: EVENT_ID }); data = { event: { id: EVENT_ID, bookings: [booking], bookingTicketOrders: [] } }; break;
      case "ListTicketOrdersForAdmin": expect(variables).toEqual({ eventId: EVENT_ID }); data = { event: { id: EVENT_ID, ticketOrders: [] } }; break;
      case "ListBookingPaymentAdjustmentsForAdmin": expect(variables).toEqual({ eventId: EVENT_ID }); data = { event: { id: EVENT_ID, bookings: [] } }; break;
      case "GetMyBookingsForEvent": expect(variables).toEqual({ eventId: EVENT_ID }); data = { user: { id: context.uid, bookings: ownBookings(), bookingTicketOrders: [] } }; break;
      case "GetMyBookings": data = { user: { id: context.uid, bookings: ownBookings() } }; break;
      case "GetMyTicketOrders": data = { user: { id: context.uid, ticketOrders: [] } }; break;
      case "GetMyBookingPaymentAdjustments": data = { user: { id: context.uid, bookings: [] } }; break;
      case "GetSectionsForUser": data = { user: { id: context.uid, membershipStatus: MembershipStatus.REGULAR, userGroups: [{ userGroup: { ...group, purposeLinks: [{ purposes: [SectionUserGroupPurpose.ACCESS], section }] } }] }, allUserGroups: [] }; break;
      case "GetCurrentUser": data = { user: { id: context.uid, firstName: "Synthetic", lastName: "Booker", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR } }; break;
      case "GetUserAccessGroups": data = { user: { id: context.uid, userGroups: [{ userGroup: group }] } }; break;
      case "GetSectionAnnouncementOptOut": expect(variables).toEqual({ sectionId: SECTION_ID }); data = { sectionAnnouncementOptOut: null }; break;
      case "ListSectionTicketAccessGroups": data = { userGroups: [group] }; break;
      default: return unexpected(name);
    }
    return { data: copy(data), extensions: {} };
  });
  write.mockImplementation((name: string) => unexpected(`mutation:${name}`));
  (context.dc as DataConnect & { _transportClass: unknown })._transportClass = class {
    invokeQuery = read; invokeMutation = write; _setCallerSdkType() { /* SDK-local metadata only. */ }
  };
  callable.mockImplementation((name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "getSectionForUser": expect(args.sectionId).toBe(SECTION_ID); return Promise.resolve({ data: copy({ section, hasAccess: true, canModerate: true }) });
      case "getEventForUser": expect(args).toEqual({ eventId: EVENT_ID }); return Promise.resolve({ data: { event: currentEvent() } });
      case "getEventAttendees":
        expect(args).toEqual({ eventId: EVENT_ID });
        // Approved unpaid tickets are attendees; this does not imply payment.
        return Promise.resolve({ data: { attendees: booking.approvalStatus === BookingApprovalStatus.APPROVED ? [{ firstName: "Synthetic", lastName: "Booker", audience: "MEMBER", includesDinner: true, includesSymposium: false }] : [] } });
      case "getOrganiserGuestList": expect(args).toEqual({ eventId: EVENT_ID }); return Promise.resolve({ data: { event, guests: [], ticketTypes: [] } });
      case "reviewBookingRevision":
        expect(args).toEqual({ bookingId: BOOKING_ID, expectedRevisionNumber: REVISION, decision: "APPROVED", moderatorNote: NOTE });
        if (pendingApproval) return unexpected("duplicate reviewBookingRevision");
        pendingApproval = new Promise(resolve => {
          releaseApproval = () => {
            releaseApproval = undefined;
            booking = { ...booking, approvalStatus: BookingApprovalStatus.APPROVED, approvalNote: NOTE, approvalReviewedAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" };
            resolve({ data: { success: true, bookingId: BOOKING_ID, revisionNumber: REVISION, approvalStatus: "APPROVED", paymentDelta: null } });
          };
        });
        return pendingApproval;
      default: return unexpected(`callable:${name}`);
    }
  });
});
afterEach(async () => {
  try {
    cleanup(); owners.forEach(lifecycle => lifecycle.retire()); releaseApproval?.(); await pendingApproval;
    clients.forEach(client => client.clear()); uninstallRuntime(); await deleteApp(app);
    expect(unexpectedOperations).toEqual([]); expect(unexpectedFetch).not.toHaveBeenCalled(); expect(unexpectedXhr).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

async function move(path: string) { await act(async () => navigateFrame(path)); }
async function warmViews() {
  const mounted = render(view());
  await screen.findByText("Awaiting approval");
  await move(memberEventPath(SECTION_ID, EVENT_ID, "book"));
  await screen.findByRole("heading", { name: "Awaiting approval" });
  await move(memberEventPath(SECTION_ID, EVENT_ID, "attendees"));
  await screen.findByText("No attendees yet.");
  return mounted;
}
async function startApproval() {
  await move(eventManagementPath(SECTION_ID, EVENT_ID, "approvals"));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Review change" }));
  const dialog = screen.getByRole("dialog", { name: /Review booking change.*Revision 7/ });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Moderator note" }), { target: { value: `  ${NOTE}  ` } });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  heldApprovalActivity = {
    refreshes: vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.calls.length,
    invalidations: vi.mocked(queryClient.invalidateQueries).mock.calls.length,
  };
  await user.click(within(dialog).getByRole("button", { name: "Approve revision" }));
  await waitFor(() => expect(approvalCalls()).toHaveLength(1));
  expect(approvalCalls()[0]).toEqual(["reviewBookingRevision", { bookingId: BOOKING_ID, expectedRevisionNumber: REVISION, decision: "APPROVED", moderatorNote: NOTE }]);
  expect(booking.approvalStatus).toBe(BookingApprovalStatus.PENDING);
  expect(within(dialog).getByRole("button", { name: "Saving decision…" })).toBeDisabled();
}
const approvalCalls = () => callable.mock.calls.filter(([name]) => name === "reviewBookingRevision");
const bookingKey = () => dataConnectQueryOptions(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID })).queryKey;
const adminKey = () => dataConnectQueryOptions(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID })).queryKey;
const cachedApproval = (key: QueryKey = bookingKey()) => queryClient.getQueryData<{ user?: { bookings: { approvalStatus: string }[] }; event?: { bookings: { approvalStatus: string }[] } }>(key);
async function steppedWait() {
  // A bounded late-work observation, not a claim to drain arbitrary future work.
  for (let step = 0; step < 12; step++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  await new Promise<void>(resolve => setImmediate(resolve));
}
async function settleApproval(sessionChanged = false) {
  if (!sessionChanged) {
    // Capture before the click, then inspect at the held destination. Ordinary
    // route reads are allowed; post-decision refresh must wait for its ACK.
    await steppedWait();
    expect(heldApprovalActivity).toBeDefined();
    expect(authoritativeDataConnect.refreshDataConnectQuery).toHaveBeenCalledTimes(heldApprovalActivity!.refreshes);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(heldApprovalActivity!.invalidations);
  }
  await act(async () => {
    releaseApproval!(); await pendingApproval;
    const wrapped = vi.mocked(firebaseFunctions.reviewBookingRevision).mock.results[0].value;
    if (sessionChanged) await expect(wrapped).rejects.toBeInstanceOf(SessionChangedError);
    else await expect(wrapped).resolves.toEqual({ success: true, bookingId: BOOKING_ID, revisionNumber: REVISION, approvalStatus: "APPROVED", paymentDelta: null });
  });
  if (!sessionChanged) {
    await act(async () => {
      await Promise.all(vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.results.map(result => result.value));
      await Promise.all(vi.mocked(queryClient.invalidateQueries).mock.results.map(result => result.value));
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await waitFor(() => expect(cachedApproval()?.user?.bookings[0]?.approvalStatus).toBe("APPROVED"));
  }
  await steppedWait();
}
function expectUnpaid() {
  expect(booking.status).toBe(BookingStatus.SUBMITTED);
  expect(booking.lines[0].bookingPlace!.paymentAllocations).toEqual([]);
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyTicketOrdersRef(context.dc)).queryKey)).toEqual({ user: { id: context.uid, ticketOrders: [] } });
  expect(callable.mock.calls.map(([name]) => name)).not.toContain("createEventBookingCheckoutSession");
  expect(approvalCalls()).toHaveLength(1);
}
function expectReplacementOwnBookings() {
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyBookingsRef(context.dc)).queryKey))
    .toEqual({ user: { id: "replacement-admin", bookings: [] } });
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID })).queryKey))
    .toEqual({ user: { id: "replacement-admin", bookings: [], bookingTicketOrders: [] } });
}
async function openReplacementDraft(title = DRAFT_TITLE) {
  await move(ticketEditorPath(SECTION_ID, EVENT_ID));
  const dialog = await screen.findByRole("dialog", { name: "Add ticket type" });
  fireEvent.change(within(dialog).getByLabelText(/^title/i), { target: { value: title } });
  fireEvent.change(within(dialog).getByLabelText(/^price/i), { target: { value: "17" } });
  const user = userEvent.setup();
  await user.click(within(dialog).getByRole("combobox", { name: /access group/i }));
  await user.click(await screen.findByRole("option", { name: group.name }));
  return dialog;
}
function expectDraft(title = DRAFT_TITLE) {
  const dialog = screen.getByRole("dialog", { name: "Add ticket type" });
  expect(within(dialog).getByLabelText(/^title/i)).toHaveValue(title);
  expect(within(dialog).getByLabelText(/^price/i)).toHaveValue(17);
  expect(within(dialog).getByRole("combobox", { name: /access group/i })).toHaveValue(group.name);
  expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();
}

describe("booking approval completing after leaving administration", () => {
  it("refreshes warm admin/member SDK caches and real revisited booking and attendee views without manufacturing payment", async () => {
    await warmViews(); await startApproval();
    const session = captureSession();
    await move("/elsewhere"); await screen.findByText("Outside administration");
    await settleApproval();
    expect(isSessionCurrent(session)).toBe(true);
    expect(cachedApproval()?.user?.bookings[0]?.approvalStatus).toBe("APPROVED");
    expect(cachedApproval(adminKey())?.event?.bookings[0]?.approvalStatus).toBe("APPROVED");
    const readsBeforeSdk = read.mock.calls.length;
    expect((await executeQuery(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID }))).data.user?.bookings[0].approvalStatus).toBe("APPROVED");
    expect((await executeQuery(getMyBookingsRef(context.dc))).data.user?.bookings[0].approvalStatus).toBe("APPROVED");
    expect((await executeQuery(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }))).data.event?.bookings[0].approvalStatus).toBe("APPROVED");
    expect(read).toHaveBeenCalledTimes(readsBeforeSdk);
    await move(eventManagementPath(SECTION_ID, EVENT_ID, "approvals"));
    await screen.findByText("No booking revisions for this filter.");
    expect(screen.queryByRole("button", { name: "Review change" })).not.toBeInTheDocument();
    await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
    const row = await screen.findByRole("row", { name: new RegExp(MEMBER_NAME) });
    expect(within(row).getByText("UNPAID", { exact: true })).toBeInTheDocument();
    expect(within(row).queryByText("PAID", { exact: true })).not.toBeInTheDocument();
    await move("/my-bookings"); await screen.findByText("Approved", { exact: true });
    expect(screen.queryByText("Awaiting approval", { exact: true })).not.toBeInTheDocument();
    await move(memberEventPath(SECTION_ID, EVENT_ID, "book"));
    await screen.findByRole("heading", { name: "Payment required" });
    expect(screen.getByText("Your booking is approved. Pay for all tickets to confirm it.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Confirmed" })).not.toBeInTheDocument();
    await move(memberEventPath(SECTION_ID, EVENT_ID, "attendees"));
    expect(await screen.findByRole("row", { name: new RegExp(MEMBER_NAME) })).toBeInTheDocument();
    expect(callable.mock.calls.filter(([name]) => name === "getEventAttendees")).toHaveLength(2);
    expectUnpaid();
  }, 30_000);

  it("updates the already-open attendee view after the departed approval ACK without remounting it", async () => {
    await warmViews(); await startApproval();
    await move(memberEventPath(SECTION_ID, EVENT_ID, "attendees"));
    await screen.findByText("No attendees yet.");
    const panel = screen.getByRole("region", { name: "Attendees" });
    const callsBefore = callable.mock.calls.filter(([name]) => name === "getEventAttendees").length;
    await settleApproval();
    expect(await screen.findByRole("row", { name: new RegExp(MEMBER_NAME) })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Attendees" })).toBe(panel);
    expect(screen.queryByText("No attendees yet.")).not.toBeInTheDocument();
    expect(callable.mock.calls.filter(([name]) => name === "getEventAttendees")).toHaveLength(callsBefore + 1);
    expectUnpaid();
  }, 30_000);

  it("preserves an unrelated ticket draft through the ACK and an actual SPA departure/revisit", async () => {
    await warmViews(); await startApproval(); await openReplacementDraft();
    const session = captureSession();
    await settleApproval();
    expect(cachedApproval(adminKey())?.event?.bookings[0]?.approvalStatus).toBe("APPROVED");
    expectDraft();
    expect(screen.queryByText("Booking revision approved", { exact: true })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("alert", { hidden: true })).toHaveLength(0);
    await move("/elsewhere"); await screen.findByText("Outside administration");
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    await move(ticketEditorPath(SECTION_ID, EVENT_ID)); await screen.findByRole("dialog", { name: "Add ticket type" });
    expectDraft();
    expect(screen.queryAllByRole("alert", { hidden: true })).toHaveLength(0);
    expect(isSessionCurrent(session)).toBe(true); expectUnpaid();
  }, 30_000);

  it.each(["signout", "replacement UID"] as const)("fences the held real callable after %s with no old refresh or draft/cache overwrite", async boundary => {
    const oldView = await warmViews(); await startApproval();
    const oldSession = captureSession(); oldView.unmount();
    await act(async () => signOutPrivateSession());
    expect(isSessionCurrent(oldSession)).toBe(false);
    let replacementSession: ReturnType<typeof captureSession> | undefined;
    if (boundary === "replacement UID") {
      uninstallRuntime(); queryClient = newClient(); vi.spyOn(queryClient, "invalidateQueries"); installOwner("replacement-admin");
      render(view("/elsewhere")); await openReplacementDraft("Replacement account draft");
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID })));
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyBookingsRef(context.dc)));
      expectReplacementOwnBookings();
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyTicketOrdersRef(context.dc)));
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyBookingPaymentAdjustmentsRef(context.dc)));
      await queryClient.fetchQuery(dataConnectQueryOptions(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID })));
      await queryClient.fetchQuery(dataConnectQueryOptions(listTicketOrdersForAdminRef(context.dc, { eventId: EVENT_ID })));
      await queryClient.fetchQuery(dataConnectQueryOptions(listBookingPaymentAdjustmentsForAdminRef(context.dc, { eventId: EVENT_ID })));
      replacementSession = captureSession();
    } else render(<p>Signed out document</p>);
    const cacheSnapshots = () => [...clients].map(client => client.getQueryCache().getAll().filter(query => query.state.data !== undefined).map(query => ({ key: query.queryKey, data: copy(query.state.data) })));
    const beforeCache = cacheSnapshots();
    const beforeSdk = copy((await executeQuery(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }))).data);
    const readsBefore = read.mock.calls.length, callablesBefore = callable.mock.calls.length;
    const refreshesBefore = vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.calls.length;
    await settleApproval(true);
    // Observe beyond immediate settlement in bounded real-time React act steps
    // plus a host turn, so deferred old-session follow-up is observable.
    expect(booking.approvalStatus).toBe(BookingApprovalStatus.APPROVED);
    expect(booking.status).toBe(BookingStatus.SUBMITTED);
    expect(booking.lines[0].bookingPlace!.paymentAllocations).toEqual([]);
    expect(cacheSnapshots()).toEqual(beforeCache);
    expect((await executeQuery(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }))).data).toEqual(beforeSdk);
    expect(read).toHaveBeenCalledTimes(readsBefore); expect(callable).toHaveBeenCalledTimes(callablesBefore);
    expect(authoritativeDataConnect.refreshDataConnectQuery).toHaveBeenCalledTimes(refreshesBefore);
    expect(approvalCalls()).toHaveLength(1);
    if (replacementSession) { expect(isSessionCurrent(replacementSession)).toBe(true); expectReplacementOwnBookings(); expectDraft("Replacement account draft"); }
    else expect(screen.getByText("Signed out document")).toBeInTheDocument();
  }, 30_000);
});
