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
  MembershipStatus, SectionType, SectionUserGroupPurpose, TicketAudience, TicketOrderStatus,
  type GetMyBookingsData, type GetMyBookingsForEventData, type GetMyTicketOrdersData,
  type ListTicketOrdersForAdminData,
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
import * as guestsApi from "../../../guests/api";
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
const TARGET_LINE_ID = "77777777-7777-4777-8777-777777777777";
const RETAINED_LINE_ID = "77777777-7777-4777-8777-777777777778";
const TARGET_PLACE_ID = "88888888-8888-4888-8888-888888888888";
const RETAINED_PLACE_ID = "88888888-8888-4888-8888-888888888889";
const TARGET_ORDER_ID = "99999999-9999-4999-8999-999999999991";
const RETAINED_ORDER_ID = "99999999-9999-4999-8999-999999999992";
const ATTENDANCE_VERSION = 4;
const ATTENDANCE_UPDATED_AT = "2026-01-02T00:00:00Z";
const MEMBER_NAME = "Synthetic Booker";
const NEW_NAME = "Updated attendee name";
const NEW_NOTE = "Updated dietary requirements";
type AttendanceAction = "delete" | "restore" | "edit";
type AttendanceChange = Exclude<AttendanceAction, "delete">;
const RETAINED_NAME = "Invented Companion";
const SECTION_NAME = "Invented booking section";
const EVENT_TITLE = "Invented attendance dinner";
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
const guestTicket = { ...ticket, id: "55555555-5555-4555-8555-555555555556", title: "Invented companion dinner", audience: TicketAudience.GUEST };
const currentEvent = () => copy({ ...event, section: { id: SECTION_ID }, ticketTypes: [ticket, guestTicket] });
type AdminOrder = NonNullable<ListTicketOrdersForAdminData["event"]>["ticketOrders"][number];
const historicalOrders: AdminOrder[] = [ticket, guestTicket].map((type, index) => ({
  id: index === 0 ? TARGET_ORDER_ID : RETAINED_ORDER_ID, status: TicketOrderStatus.PAID,
  quantity: 1, totalAmountMinor: 2500, currency: "GBP", refundedAmountMinor: 0,
  stripeCheckoutSessionId: `synthetic-historical-checkout-${index}`, stripePaymentIntentId: `synthetic-historical-payment-${index}`,
  createdAt: "2025-12-01T00:00:00Z", updatedAt: "2025-12-01T00:00:00Z", createdBy: "attendance-admin", updatedBy: "attendance-admin",
  user: { id: "attendance-admin", firstName: "Synthetic", lastName: "Booker", email: "synthetic@example.invalid" },
  ticketType: { id: type.id, title: type.title },
}));
const orderStatuses = () => historicalOrders.map(({ id, status }) => ({ id, status }));
const memberOrders = (): NonNullable<GetMyTicketOrdersData["user"]>["ticketOrders"] => context.uid !== "attendance-admin" ? [] : historicalOrders.map(order => ({
  id: order.id, status: order.status, quantity: order.quantity, totalAmountMinor: order.totalAmountMinor, currency: order.currency,
  refundedAmountMinor: order.refundedAmountMinor, stripeCheckoutSessionId: order.stripeCheckoutSessionId, stripePaymentIntentId: order.stripePaymentIntentId,
  createdAt: order.createdAt, updatedAt: order.updatedAt, ticketType: order.ticketType,
  event: { id: EVENT_ID, title: EVENT_TITLE, startDateTime: event.startDateTime },
}));
const newBooking = (): EventBookingAdminRow => ({
  id: BOOKING_ID, status: BookingStatus.CONFIRMED, approvalStatus: BookingApprovalStatus.APPROVED,
  revisionGroupId: "66666666-6666-4666-8666-666666666666", revisionNumber: REVISION, supersededAt: null,
  accommodationRequested: false, accommodationNote: null, sitNextToUserIds: [],
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", createdBy: "attendance-admin", updatedBy: "attendance-admin",
  booker: { id: "attendance-admin", firstName: "Synthetic", lastName: "Booker", email: "synthetic@example.invalid", membershipStatus: MembershipStatus.REGULAR, rank: null },
  lines: [ticket, guestTicket].map((type, index) => ({
    id: index === 0 ? TARGET_LINE_ID : RETAINED_LINE_ID, sortOrder: index,
    guestDisplayName: index === 0 ? null : RETAINED_NAME, dietaryNote: index === 0 ? "Synthetic target dietary note" : "Synthetic retained dietary note",
    ticketType: { id: type.id, title: type.title, audience: type.audience, price: type.price, includesDinner: type.includesDinner, includesSymposium: type.includesSymposium },
    bookingPlace: { id: index === 0 ? TARGET_PLACE_ID : RETAINED_PLACE_ID, attendanceRemoved: false, attendanceVersion: ATTENDANCE_VERSION,
      paymentAllocations: [{ id: index === 0 ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" : "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", allocatedAmountMinor: 2500, refundedAmountMinor: 0, ticketOrderId: index === 0 ? TARGET_ORDER_ID : RETAINED_ORDER_ID }] },
  })),
});
let app: FirebaseApp;
let queryClient: QueryClient;
let uninstallRuntime: () => void;
let navigateFrame: ReturnType<typeof useNavigate>;
let booking: EventBookingAdminRow;
let originalBooking: EventBookingAdminRow;
let expectedAction: AttendanceAction;
let releaseAttendance: (() => void) | undefined;
let pendingAttendance: Promise<unknown> | undefined;
let heldRemovalActivity: { refreshes: number; invalidations: number } | undefined;
let failBookingRefresh = false;
let bookingRefreshGate: Promise<void> | undefined;
const clients = new Set<QueryClient>();
const owners = new Set<ReturnType<typeof createSessionLifecycle>>();
const read = vi.fn();
const write = vi.fn();
const unexpectedOperations: string[] = [];
const unexpectedFetch = vi.fn(() => { throw new Error("unexpected-network"); });
const unexpectedXhr = vi.fn(() => { throw new Error("unexpected-network"); });
// Return each generated query's own projection, never an admin row in an own-booking response.
const ownBookings = (): NonNullable<GetMyBookingsData["user"]>["bookings"] => context.uid !== booking.booker.id ? [] : [{
  id: booking.id, status: booking.status, approvalStatus: booking.approvalStatus, revisionNumber: booking.revisionNumber, updatedAt: booking.updatedAt,
  event: { id: EVENT_ID, title: EVENT_TITLE, startDateTime: event.startDateTime, endDateTime: event.endDateTime, section: { id: SECTION_ID, name: SECTION_NAME } },
  lines: booking.lines.map(line => ({ id: line.id, ticketType: { id: line.ticketType.id, title: line.ticketType.title, audience: line.ticketType.audience, price: line.ticketType.price },
    bookingPlace: { id: line.bookingPlace.id, attendanceRemoved: line.bookingPlace.attendanceRemoved, attendanceName: line.bookingPlace.attendanceName,
      attendanceTicketType: line.bookingPlace.attendanceTicketType ? { id: line.bookingPlace.attendanceTicketType.id, title: line.bookingPlace.attendanceTicketType.title } : undefined } })),
}];
const ownEventBookings = (): NonNullable<GetMyBookingsForEventData["user"]>["bookings"] => context.uid !== booking.booker.id ? [] : [{
  id: booking.id, status: booking.status, approvalStatus: booking.approvalStatus, revisionNumber: booking.revisionNumber, supersededAt: booking.supersededAt,
  accommodationRequested: booking.accommodationRequested, accommodationNote: booking.accommodationNote, sitNextToUserIds: booking.sitNextToUserIds,
  createdAt: booking.createdAt, updatedAt: booking.updatedAt,
  lines: booking.lines.map(line => ({ id: line.id, sortOrder: line.sortOrder, guestDisplayName: line.guestDisplayName, dietaryNote: line.dietaryNote,
    ticketType: { id: line.ticketType.id, title: line.ticketType.title, audience: line.ticketType.audience, price: line.ticketType.price },
    bookingPlace: { id: line.bookingPlace.id, attendanceRemoved: line.bookingPlace.attendanceRemoved, attendanceName: line.bookingPlace.attendanceName,
      attendanceTicketType: line.bookingPlace.attendanceTicketType ? { id: line.bookingPlace.attendanceTicketType.id, title: line.bookingPlace.attendanceTicketType.title } : undefined,
      paymentAllocations: line.bookingPlace.paymentAllocations.map(({ id, ticketOrderId, refundedAmountMinor }) => ({ id, ticketOrderId, refundedAmountMinor })) } })),
}];
const publicAttendees = () => booking.lines.filter(line => !line.bookingPlace.attendanceRemoved).map(line => line.ticketType.audience === TicketAudience.MEMBER
  ? { firstName: "Synthetic", lastName: "Booker", audience: "MEMBER", includesDinner: true, includesSymposium: false }
  : { displayName: RETAINED_NAME, audience: "GUEST", includesDinner: true, includesSymposium: false });
function unexpected(name: string): never { unexpectedOperations.push(name); throw new Error(`Unmodelled attendance removal I/O: ${name}`); }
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
  vi.spyOn(guestsApi, "guestCall");
  vi.spyOn(authoritativeDataConnect, "refreshDataConnectQuery");
  vi.stubGlobal("fetch", unexpectedFetch);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(unexpectedXhr);
  clients.clear(); owners.clear(); unexpectedOperations.length = 0;
  expectedAction = "delete";
  bookingRefreshGate = undefined;
  releaseAttendance = undefined; pendingAttendance = undefined; heldRemovalActivity = undefined; failBookingRefresh = false; booking = newBooking(); originalBooking = copy(booking);
  queryClient = newClient(); vi.spyOn(queryClient, "invalidateQueries"); installOwner("attendance-admin");
  // Default generated preference refs and app readers share this real SDK.
  app = initializeApp({ projectId: "offline-departed-attendance-removal", apiKey: "fake" });
  context.dc = getDataConnect(app, connectorConfig);
  read.mockImplementation(async (name: string, variables: Record<string, unknown>) => {
    let data: unknown;
    switch (name) {
      case "GetEventById": expect(variables).toEqual({ id: EVENT_ID }); data = { event: currentEvent() }; break;
      case "GetEventsForSection": expect(variables).toEqual({ sectionId: SECTION_ID }); data = { section: { id: SECTION_ID, events: [event] } }; break;
      case "ListEventBookingsForAdmin":
        expect(variables).toEqual({ eventId: EVENT_ID });
        if (bookingRefreshGate) await bookingRefreshGate;
        if (failBookingRefresh) throw new Error("Synthetic attendance refresh failed");
        data = { event: { id: EVENT_ID, bookings: [booking], bookingTicketOrders: orderStatuses() } }; break;
      case "ListTicketOrdersForAdmin": expect(variables).toEqual({ eventId: EVENT_ID }); data = { event: { id: EVENT_ID, title: EVENT_TITLE, ticketOrders: historicalOrders } }; break;
      case "ListBookingPaymentAdjustmentsForAdmin": expect(variables).toEqual({ eventId: EVENT_ID }); data = { event: { id: EVENT_ID, bookings: [] } }; break;
      case "GetMyBookingsForEvent": expect(variables).toEqual({ eventId: EVENT_ID }); data = { user: { id: context.uid, bookings: ownEventBookings(), bookingTicketOrders: context.uid === booking.booker.id ? orderStatuses() : [] } }; break;
      case "GetMyBookings": data = { user: { id: context.uid, bookings: ownBookings() } }; break;
      case "GetMyTicketOrders": data = { user: { id: context.uid, ticketOrders: memberOrders() } }; break;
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
        return Promise.resolve({ data: { attendees: copy(publicAttendees()) } });
      case "getOrganiserGuestList": expect(args).toEqual({ eventId: EVENT_ID }); return Promise.resolve({ data: { event, guests: [], ticketTypes: [] } });
      case "manageTicketAttendance": {
        const removing = expectedAction === "delete";
        expect(args).toEqual({
          eventId: EVENT_ID, id: TARGET_LINE_ID, version: ATTENDANCE_VERSION, action: expectedAction,
          attendeeName: removing ? MEMBER_NAME : NEW_NAME, dietaryNote: removing ? "Synthetic target dietary note" : NEW_NOTE, ticketTypeId: TYPE_ID,
        });
        if (pendingAttendance) return unexpected("duplicate manageTicketAttendance");
        pendingAttendance = new Promise(resolve => {
          releaseAttendance = () => {
            releaseAttendance = undefined;
            // Model the selected UpdateTicketAttendance audit/override fields.
            // BookingPlace.updatedAt/updatedBy are not selected by these reads.
            booking = { ...booking, updatedAt: ATTENDANCE_UPDATED_AT, updatedBy: "attendance-admin", lines: booking.lines.map(line => line.id !== TARGET_LINE_ID ? line : {
              ...line, bookingPlace: { ...line.bookingPlace, attendanceRemoved: removing, attendanceVersion: ATTENDANCE_VERSION + 1,
                attendanceName: removing ? MEMBER_NAME : NEW_NAME, attendanceDietaryNote: removing ? "Synthetic target dietary note" : NEW_NOTE,
                attendanceTicketType: { id: ticket.id, title: ticket.title, audience: ticket.audience, includesDinner: ticket.includesDinner, includesSymposium: ticket.includesSymposium },
                attendanceAccommodationRequested: null, attendanceAccommodationNote: null, attendanceSitNextToUserIds: null },
            }) };
            resolve({ data: { success: true } });
          };
        });
        return pendingAttendance;
      }
      default: return unexpected(`callable:${name}`);
    }
  });
});
afterEach(async () => {
  try {
    cleanup(); owners.forEach(lifecycle => lifecycle.retire()); releaseAttendance?.(); await pendingAttendance;
    clients.forEach(client => client.clear()); uninstallRuntime(); await deleteApp(app);
    expect(unexpectedOperations).toEqual([]); expect(unexpectedFetch).not.toHaveBeenCalled(); expect(unexpectedXhr).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

async function move(path: string) { await act(async () => navigateFrame(path)); }
async function warmViews() {
  const mounted = render(view());
  await screen.findByText("Approved", { exact: true });
  expect(screen.getByText(new RegExp(guestTicket.title))).toBeInTheDocument();
  expect(screen.getByText(new RegExp(ticket.title))).toBeInTheDocument();
  await move(memberEventPath(SECTION_ID, EVENT_ID, "book"));
  await screen.findByRole("heading", { name: "Confirmed" });
  await move(memberEventPath(SECTION_ID, EVENT_ID, "attendees"));
  await screen.findByRole("row", { name: new RegExp(`^${MEMBER_NAME}`) });
  await screen.findByRole("row", { name: new RegExp(RETAINED_NAME) });
  return mounted;
}
async function startRemoval() {
  await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: `Delete ticket for ${MEMBER_NAME}` }));
  const dialog = screen.getByRole("dialog", { name: "Delete ticket?" });
  expect(within(dialog).getByText(`Remove ${MEMBER_NAME}'s ticket from attendance? Other tickets in this booking are kept.`)).toBeInTheDocument();
  expect(within(dialog).getByText(/Transactions stay unchanged/)).toBeInTheDocument();
  expect(attendanceCalls()).toHaveLength(0);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  heldRemovalActivity = {
    refreshes: vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.calls.length,
    invalidations: vi.mocked(queryClient.invalidateQueries).mock.calls.length,
  };
  await user.click(within(dialog).getByRole("button", { name: "Delete ticket" }));
  await waitFor(() => expect(attendanceCalls()).toHaveLength(1));
  expect(attendanceCalls()[0]).toEqual(["manageTicketAttendance", { eventId: EVENT_ID, id: TARGET_LINE_ID, version: ATTENDANCE_VERSION, action: "delete", attendeeName: MEMBER_NAME, dietaryNote: "Synthetic target dietary note", ticketTypeId: TYPE_ID }]);
  expect(booking).toEqual(originalBooking);
  expect(within(dialog).getByRole("button", { name: "Delete ticket" })).toBeDisabled();
}
const attendanceCalls = () => callable.mock.calls.filter(([name]) => name === "manageTicketAttendance");
const bookingKey = () => dataConnectQueryOptions(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID })).queryKey;
const adminKey = () => dataConnectQueryOptions(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID })).queryKey;
const cachedRemoval = (key: QueryKey = bookingKey()) => queryClient.getQueryData<{ user?: { bookings: { lines: { id: string; bookingPlace: { attendanceRemoved: boolean } }[] }[] }; event?: { bookings: { lines: { id: string; bookingPlace: { attendanceRemoved: boolean } }[] }[] } }>(key);
function expectOnlyTargetRemoved(lines: { id: string; bookingPlace: { attendanceRemoved: boolean } }[] | undefined) {
  expect(lines?.map(({ id, bookingPlace }) => ({ id, removed: bookingPlace.attendanceRemoved }))).toEqual([
    { id: TARGET_LINE_ID, removed: true }, { id: RETAINED_LINE_ID, removed: false },
  ]);
}
async function steppedWait() {
  // A bounded late-work observation, not a claim to drain arbitrary future work.
  for (let step = 0; step < 12; step++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  await new Promise<void>(resolve => setImmediate(resolve));
}
async function acknowledgeAttendance(sessionChanged = false) {
  await act(async () => {
    releaseAttendance!(); await pendingAttendance;
    const wrapped = vi.mocked(guestsApi.guestCall).mock.results.find((_, index) => vi.mocked(guestsApi.guestCall).mock.calls[index][0] === "manageTicketAttendance")!.value;
    if (sessionChanged) await expect(wrapped).rejects.toBeInstanceOf(SessionChangedError);
    else await expect(wrapped).resolves.toEqual({ success: true });
  });
}
async function settleRemoval() {
  // Capture before the click, then inspect at the held destination. Ordinary
  // route reads are allowed; post-removal refresh must wait for its ACK.
  await steppedWait();
  expect(heldRemovalActivity).toBeDefined();
  expect(authoritativeDataConnect.refreshDataConnectQuery).toHaveBeenCalledTimes(heldRemovalActivity!.refreshes);
  expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(heldRemovalActivity!.invalidations);
  await acknowledgeAttendance();
  await act(async () => {
    await Promise.all(vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.results.map(result => result.value));
    await Promise.all(vi.mocked(queryClient.invalidateQueries).mock.results.map(result => result.value));
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await waitFor(() => expectOnlyTargetRemoved(cachedRemoval()?.user?.bookings[0]?.lines));
  await steppedWait();
}
function expectHistoryUnchanged(action: AttendanceAction = "delete") {
  expect(booking).toEqual({ ...originalBooking, updatedAt: ATTENDANCE_UPDATED_AT, updatedBy: "attendance-admin", lines: originalBooking.lines.map(line => line.id !== TARGET_LINE_ID ? line : {
    ...line, bookingPlace: { ...line.bookingPlace, attendanceRemoved: action === "delete", attendanceVersion: ATTENDANCE_VERSION + 1,
      attendanceName: action === "delete" ? MEMBER_NAME : NEW_NAME, attendanceDietaryNote: action === "delete" ? "Synthetic target dietary note" : NEW_NOTE,
      attendanceTicketType: { id: ticket.id, title: ticket.title, audience: ticket.audience, includesDinner: ticket.includesDinner, includesSymposium: ticket.includesSymposium },
      attendanceAccommodationRequested: null, attendanceAccommodationNote: null, attendanceSitNextToUserIds: null },
  }) });
  expect(historicalOrders).toEqual(originalHistoricalOrders);
  expect(attendanceCalls()).toHaveLength(1);
}
function expectWarmHistoryUnchanged() {
  expectHistoryUnchanged();
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyTicketOrdersRef(context.dc)).queryKey))
    .toEqual({ user: { id: context.uid, ticketOrders: memberOrders() } });
  expect(queryClient.getQueryData(dataConnectQueryOptions(listTicketOrdersForAdminRef(context.dc, { eventId: EVENT_ID })).queryKey))
    .toEqual({ event: { id: EVENT_ID, title: EVENT_TITLE, ticketOrders: originalHistoricalOrders } });
  const cached = queryClient.getQueryData<{ event: { bookings: EventBookingAdminRow[] } }>(adminKey());
  expect(cached?.event.bookings[0]).toEqual(booking);
}
const originalHistoricalOrders = copy(historicalOrders);
function expectReplacementOwnBookings() {
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyBookingsRef(context.dc)).queryKey))
    .toEqual({ user: { id: "replacement-admin", bookings: [] } });
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID })).queryKey))
    .toEqual({ user: { id: "replacement-admin", bookings: [], bookingTicketOrders: [] } });
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyTicketOrdersRef(context.dc)).queryKey))
    .toEqual({ user: { id: "replacement-admin", ticketOrders: [] } });
  expect(queryClient.getQueryData(dataConnectQueryOptions(getMyBookingPaymentAdjustmentsRef(context.dc)).queryKey))
    .toEqual({ user: { id: "replacement-admin", bookings: [] } });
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
function expectNoLateRemovalNotice() {
  expect(screen.queryByText("Ticket deleted. Transactions unchanged.", { exact: true })).not.toBeInTheDocument();
  // Hidden modal/page content counts too; the retired confirmation's original
  // information is no longer permitted behind the replacement editor.
  expect(screen.queryByText("Delete ticket?", { exact: true })).not.toBeInTheDocument();
  expect(screen.queryAllByRole("alert", { hidden: true })).toEqual([]);
}
function expectDraft(title = DRAFT_TITLE) {
  const dialog = screen.getByRole("dialog", { name: "Add ticket type" });
  expect(within(dialog).getByLabelText(/^title/i)).toHaveValue(title);
  expect(within(dialog).getByLabelText(/^price/i)).toHaveValue(17);
  expect(within(dialog).getByRole("combobox", { name: /access group/i })).toHaveValue(group.name);
  expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();
}

describe("ticket attendance removal completing after leaving administration", () => {
  it("refreshes warm admin/member SDK caches and revisited views while retaining the other ticket and historical transactions", async () => {
    await warmViews(); await startRemoval();
    const session = captureSession();
    await move("/elsewhere"); await screen.findByText("Outside administration");
    await settleRemoval();
    expect(isSessionCurrent(session)).toBe(true);
    expectOnlyTargetRemoved(cachedRemoval()?.user?.bookings[0]?.lines);
    expectOnlyTargetRemoved(cachedRemoval(adminKey())?.event?.bookings[0]?.lines);
    const readsBeforeSdk = read.mock.calls.length;
    expectOnlyTargetRemoved((await executeQuery(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID }))).data.user?.bookings[0].lines);
    expectOnlyTargetRemoved((await executeQuery(getMyBookingsRef(context.dc))).data.user?.bookings[0].lines);
    expectOnlyTargetRemoved((await executeQuery(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }))).data.event?.bookings[0].lines);
    expect((await executeQuery(listTicketOrdersForAdminRef(context.dc, { eventId: EVENT_ID }))).data.event?.ticketOrders).toEqual(originalHistoricalOrders);
    expect((await executeQuery(getMyTicketOrdersRef(context.dc))).data.user?.ticketOrders).toEqual(memberOrders());
    expect(read).toHaveBeenCalledTimes(readsBeforeSdk);
    await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
    const retainedRow = await screen.findByRole("row", { name: new RegExp(RETAINED_NAME) });
    expect(within(retainedRow).getByText("PAID", { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: new RegExp(`^${MEMBER_NAME}`) })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Delete ticket for ${MEMBER_NAME}` })).not.toBeInTheDocument();
    await move(eventManagementPath(SECTION_ID, EVENT_ID, "removed"));
    expect(await screen.findByRole("button", { name: `Restore ticket for ${MEMBER_NAME}` })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Restore ticket for ${RETAINED_NAME}` })).not.toBeInTheDocument();
    await move("/my-bookings"); await screen.findByText("Approved", { exact: true });
    expect(screen.getByText(new RegExp(guestTicket.title))).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(ticket.title))).not.toBeInTheDocument();
    await move(memberEventPath(SECTION_ID, EVENT_ID, "book"));
    await screen.findByRole("heading", { name: "Confirmed" });
    expect(screen.getByRole("row", { name: new RegExp(guestTicket.title) })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: new RegExp(ticket.title) })).not.toBeInTheDocument();
    await move(memberEventPath(SECTION_ID, EVENT_ID, "attendees"));
    expect(await screen.findByRole("row", { name: new RegExp(RETAINED_NAME) })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: new RegExp(`^${MEMBER_NAME}`) })).not.toBeInTheDocument();
    expectWarmHistoryUnchanged();
  }, 30_000);

  it("updates the already-open attendee view after the departed removal ACK without remounting it", async () => {
    await warmViews(); await startRemoval();
    await move(memberEventPath(SECTION_ID, EVENT_ID, "attendees"));
    await screen.findByRole("row", { name: new RegExp(`^${MEMBER_NAME}`) });
    const panel = screen.getByRole("region", { name: "Attendees" });
    const callsBefore = callable.mock.calls.filter(([name]) => name === "getEventAttendees").length;
    await settleRemoval();
    await waitFor(() => expect(screen.queryByRole("row", { name: new RegExp(`^${MEMBER_NAME}`) })).not.toBeInTheDocument());
    expect(screen.getByRole("row", { name: new RegExp(RETAINED_NAME) })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Attendees" })).toBe(panel);
    expect(callable.mock.calls.filter(([name]) => name === "getEventAttendees")).toHaveLength(callsBefore + 1);
    expectWarmHistoryUnchanged();
  }, 30_000);

  it("preserves an unrelated ticket draft through the ACK and an actual SPA departure/revisit", async () => {
    await warmViews(); await startRemoval();
    const replacement = await openReplacementDraft();
    const titleInput = within(replacement).getByLabelText(/^title/i);
    await userEvent.setup().click(titleInput);
    expect(titleInput).toHaveFocus();
    const session = captureSession();
    await settleRemoval();
    expectOnlyTargetRemoved(cachedRemoval(adminKey())?.event?.bookings[0]?.lines);
    expectDraft();
    expect(screen.getByRole("dialog", { name: "Add ticket type" })).toBe(replacement);
    expect(titleInput).toHaveFocus();
    expectNoLateRemovalNotice();
    await move("/elsewhere"); await screen.findByText("Outside administration");
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    await move(ticketEditorPath(SECTION_ID, EVENT_ID)); await screen.findByRole("dialog", { name: "Add ticket type" });
    expectDraft();
    expectNoLateRemovalNotice();
    expect(isSessionCurrent(session)).toBe(true); expectWarmHistoryUnchanged();
  }, 30_000);

  it("keeps Delete closed on Enter and focuses the task heading while the confirmed removal refresh is held", async () => {
    await warmViews(); await startRemoval();
    const user = userEvent.setup();
    const adminReads = () => read.mock.calls.filter(([name]) => name === "ListEventBookingsForAdmin").length;
    const before = adminReads();
    let releaseRefresh!: () => void;
    bookingRefreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
    try {
      await act(async () => { releaseAttendance!(); await pendingAttendance; });
      await waitFor(() => expect(adminReads()).toBe(before + 1));
      await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
      // The write is acknowledged but the real query still has its old row.
      expect(queryClient.getQueryState(adminKey())?.fetchStatus).toBe("fetching");
      expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(originalBooking.lines);
      const heading = screen.getByRole("heading", { name: "Tickets & attendees" });
      const focused = document.activeElement;
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
      expect(focused).toBe(heading);
      expect(heading).toHaveFocus();
      expect(screen.queryByLabelText(`Delete ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(`Edit ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();
      const companion = screen.getByRole("button", { name: `Edit ticket for ${RETAINED_NAME}` });
      expect(companion).toBeEnabled();
      companion.focus();
      expect(companion).toHaveFocus();
      expectHistoryUnchanged();
    } finally {
      await act(async () => {
        releaseRefresh();
        await Promise.all(vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.results.map(result => result.value));
      });
    }
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expectOnlyTargetRemoved(cachedRemoval(adminKey())?.event?.bookings[0].lines);
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Edit ticket for ${RETAINED_NAME}` })).toHaveFocus();
    expectWarmHistoryUnchanged();
  }, 30_000);

  it("keeps the stale ticket unavailable after a failed refresh and accepts a later restored version on read-only retry", async () => {
    await warmViews(); await startRemoval();
    failBookingRefresh = true;
    await act(async () => { releaseAttendance!(); await pendingAttendance; });
    const retry = await screen.findByRole("button", { name: "Retry refresh" });
    expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(originalBooking.lines);
    expect(screen.queryByLabelText(`Delete ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Tickets & attendees" })).toHaveFocus();
    expectHistoryUnchanged();

    // Model a separate administrator restoring the same ticket before retry.
    // Only the authoritative read changes here, never replay the original write.
    failBookingRefresh = false;
    const place = booking.lines.find(line => line.id === TARGET_LINE_ID)!.bookingPlace;
    place.attendanceRemoved = false;
    place.attendanceVersion = ATTENDANCE_VERSION + 2;
    await userEvent.setup().click(retry);
    expect(await screen.findByRole("button", { name: `Delete ticket for ${MEMBER_NAME}` })).toBeEnabled();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry refresh" })).not.toBeInTheDocument());
    expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(booking.lines);
    expect(attendanceCalls()).toHaveLength(1);
    expect(historicalOrders).toEqual(originalHistoricalOrders);
  }, 30_000);

  it("keeps both confirmed deletions hidden when each admin booking refresh fails", async () => {
    await warmViews(); await startRemoval();
    failBookingRefresh = true;
    await act(async () => { releaseAttendance!(); await pendingAttendance; });
    await screen.findByRole("button", { name: "Retry refresh" });
    expect(queryClient.getQueryState(adminKey())?.errorUpdateCount).toBe(1);
    expectHistoryUnchanged();
    expect(screen.queryByLabelText(`Delete ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: `Delete ticket for ${RETAINED_NAME}` }));
    const dialog = screen.getByRole("dialog", { name: "Delete ticket?" });
    const companionRequest = {
      eventId: EVENT_ID, id: RETAINED_LINE_ID, version: ATTENDANCE_VERSION, action: "delete",
      attendeeName: RETAINED_NAME, dietaryNote: "Synthetic retained dietary note", ticketTypeId: guestTicket.id,
    };
    // Allow only this second confirmation. The default transport still rejects replays.
    callable.mockImplementationOnce(async (name, args) => {
      expect([name, args]).toEqual(["manageTicketAttendance", companionRequest]);
      const place = booking.lines.find(line => line.id === RETAINED_LINE_ID)!.bookingPlace;
      place.attendanceRemoved = true;
      place.attendanceVersion += 1;
      return { data: { success: true } };
    });
    await user.click(within(dialog).getByRole("button", { name: "Delete ticket" }));
    // The first warning may still be visible. Require a separate failed read.
    await waitFor(() => expect(queryClient.getQueryState(adminKey())?.errorUpdateCount).toBe(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(originalBooking.lines);
    expect(screen.queryByLabelText(`Delete ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(`Delete ticket for ${RETAINED_NAME}`)).not.toBeInTheDocument();
    expect(screen.getByText("No active attendee tickets in this list.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Tickets & attendees" })).toHaveFocus();
    expect(attendanceCalls()).toHaveLength(2);
    expect(attendanceCalls()[1]).toEqual(["manageTicketAttendance", companionRequest]);
    expect(booking.lines.map(line => line.bookingPlace)).toEqual(originalBooking.lines.map(line =>
      expect.objectContaining({ attendanceRemoved: true, attendanceVersion: ATTENDANCE_VERSION + 1,
        paymentAllocations: line.bookingPlace.paymentAllocations })));
    expect(historicalOrders).toEqual(originalHistoricalOrders);
  }, 30_000);

  it("cancels the current confirmation without a write and restores its original opener", async () => {
    await warmViews();
    await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
    const user = userEvent.setup();
    const opener = await screen.findByRole("button", { name: `Delete ticket for ${MEMBER_NAME}` });
    await user.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Delete ticket?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
    expect(attendanceCalls()).toHaveLength(0);
    expect(booking).toEqual(originalBooking);
    expect(historicalOrders).toEqual(originalHistoricalOrders);
  }, 30_000);

  it("does not reveal the already-completed Delete confirmation when its replacement editor is cancelled", async () => {
    await warmViews(); await startRemoval();
    const replacement = await openReplacementDraft();
    await settleRemoval();
    expectDraft();
    // Exercise the original resurfacing sequence before any route unmount
    // could dispose of the old confirmation for us.
    await userEvent.setup().click(within(replacement).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add ticket type" })).not.toBeInTheDocument());
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByText("Delete ticket?", { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete ticket", hidden: true })).not.toBeInTheDocument();
    expectHistoryUnchanged();
  }, 30_000);

  it.each([MEMBER_NAME, RETAINED_NAME])("keeps a newer same-URL attendance editor for %s when the older removal completes", async name => {
    await warmViews(); await startRemoval();
    const oldOpener = screen.getByLabelText(`Delete ticket for ${MEMBER_NAME}`);
    // This deliberately dispatches the real parent selection handler through
    // its hidden page button. It tests asynchronous owner replacement, not a
    // claim that a user can click through MUI's blocking confirmation.
    // Arm before selection: the old dialog unmounts during this click, and a
    // focus trap may repair an escaped focus before a final-focus assertion.
    // These are captured DOM focus events, not paint or OS-focus observations.
    const focusTargets: HTMLElement[] = [];
    const recordFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) focusTargets.push(event.target);
    };
    document.addEventListener("focusin", recordFocus, true);
    let replacement: HTMLElement;
    try {
      fireEvent.click(screen.getByLabelText(`Edit ticket for ${name}`));
      replacement = await screen.findByRole("dialog", { name: "Edit ticket" });
      // Include the replacement's FocusTrap sentinels, which belong to its
      // modal surface even though they sit outside the role=dialog paper.
      const replacementRoot = replacement.closest('[role="presentation"]') ?? replacement;
      expect(oldOpener.isConnected).toBe(true);
      const expectFocusStayedInReplacement = () => {
        const escaped = focusTargets.filter(target => !replacementRoot.contains(target));
        expect(escaped.map(target => target.getAttribute("aria-label") ?? target.tagName),
          "Focus must not leave the replacement attendance dialog, even briefly").toEqual([]);
      };
      const nameInput = within(replacement).getByLabelText("Attendee name");
      const noteInput = within(replacement).getByLabelText("Dietary requirements");
      await userEvent.setup().click(nameInput);
      expect(nameInput).toHaveFocus();
      expect(focusTargets).toContain(nameInput);
      fireEvent.change(nameInput, { target: { value: "Current attendance owner draft" } });
      fireEvent.change(noteInput, { target: { value: "Current unsaved dietary note" } });
      expect(within(replacement).getByRole("button", { name: "Save" })).toBeEnabled();
      expectFocusStayedInReplacement();
      await settleRemoval();
      expect(screen.getByRole("dialog", { name: "Edit ticket" })).toBe(replacement);
      expect(nameInput).toHaveValue("Current attendance owner draft");
      expect(noteInput).toHaveValue("Current unsaved dietary note");
      expect(nameInput).toHaveFocus();
      expectFocusStayedInReplacement();
      expect(within(replacement).getByRole("button", { name: "Save" })).toBeEnabled();
      expect(screen.queryByText("Delete ticket?", { exact: true })).not.toBeInTheDocument();
      expect(screen.queryByText("Ticket deleted. Transactions unchanged.", { exact: true })).not.toBeInTheDocument();
      const alerts = screen.queryAllByRole("alert", { hidden: true });
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toHaveTextContent(/^Transactions stay unchanged\. Handle any payment or refund adjustment manually\.$/);
      expect(alerts[0].closest('[role="dialog"]')).toBe(replacement);
      expectHistoryUnchanged();
    } finally {
      document.removeEventListener("focusin", recordFocus, true);
    }
    await userEvent.setup().click(within(replacement).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    expect(attendanceCalls()).toHaveLength(1);
  }, 30_000);

  it("retires the confirmed Delete owner even when its departed refresh fails, without invading the replacement draft", async () => {
    await warmViews(); await startRemoval();
    const replacement = await openReplacementDraft();
    // The write ACK commits canonically; the following SDK read fails. It is
    // not a failed/uncertain write and must not offer the old Delete again.
    const adminReadsBefore = read.mock.calls.filter(([name]) => name === "ListEventBookingsForAdmin").length;
    failBookingRefresh = true;
    await act(async () => {
      releaseAttendance!(); await pendingAttendance;
      const wrapped = vi.mocked(guestsApi.guestCall).mock.results.find((_, index) => vi.mocked(guestsApi.guestCall).mock.calls[index][0] === "manageTicketAttendance")!.value;
      await expect(wrapped).resolves.toEqual({ success: true });
    });
    await waitFor(() => expect(read.mock.calls.filter(([name]) => name === "ListEventBookingsForAdmin").length).toBeGreaterThan(adminReadsBefore));
    const failedReadIndex = read.mock.calls.map(([name], index) => name === "ListEventBookingsForAdmin" ? index : -1).filter(index => index >= 0).at(-1)!;
    await expect(read.mock.results[failedReadIndex].value).rejects.toThrow("Synthetic attendance refresh failed");
    await act(async () => {
      await Promise.allSettled(vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.results.map(result => result.value));
      await Promise.allSettled(vi.mocked(queryClient.invalidateQueries).mock.results.map(result => result.value));
    });
    await steppedWait();
    expectDraft();
    expect(screen.getByRole("dialog", { name: "Add ticket type" })).toBe(replacement);
    expectNoLateRemovalNotice();
    expectHistoryUnchanged();
    await userEvent.setup().click(within(replacement).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
    await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
    expect(await screen.findByRole("button", { name: `Delete ticket for ${RETAINED_NAME}` })).toBeEnabled();
    expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(originalBooking.lines);
    expect(screen.queryByLabelText(`Delete ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();
    expect(attendanceCalls()).toHaveLength(1);
  }, 30_000);
});

// Start on the actual row button. Restore via the Add ticket picker has a
// different opener and is outside these direct re-entry checks.
async function openChange(action: AttendanceChange) {
  expectedAction = action;
  // Keep an unrelated actionable ticket on the same tab in both cases.
  if (action === "restore") {
    for (const line of booking.lines) line.bookingPlace.attendanceRemoved = true;
    originalBooking = copy(booking);
  }
  const task = action === "restore" ? "removed" : "attendees";
  const mounted = render(view(eventManagementPath(SECTION_ID, EVENT_ID, task)));
  const user = userEvent.setup();
  const label = action === "restore" ? "Restore ticket" : "Edit ticket";
  const opener = await screen.findByRole("button", { name: `${label} for ${MEMBER_NAME}` });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog", { name: label });
  expect(within(dialog).getByLabelText("Attendee name")).toHaveValue(MEMBER_NAME);
  expect(within(dialog).getByLabelText("Dietary requirements")).toHaveValue("Synthetic target dietary note");
  expect(attendanceCalls()).toHaveLength(0);
  return { mounted, user, label, opener, dialog };
}

const adminReadCount = () => read.mock.calls.filter(([name]) => name === "ListEventBookingsForAdmin").length;
async function startChange(action: AttendanceChange) {
  const opened = await openChange(action);
  const { dialog, user } = opened;
  fireEvent.change(within(dialog).getByLabelText("Attendee name"), { target: { value: NEW_NAME } });
  fireEvent.change(within(dialog).getByLabelText("Dietary requirements"), { target: { value: NEW_NOTE } });
  const submit = within(dialog).getByRole("button", { name: action === "restore" ? "Restore ticket" : "Save" });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  const before = adminReadCount();
  await user.click(submit);
  await waitFor(() => expect(attendanceCalls()).toEqual([["manageTicketAttendance", {
    eventId: EVENT_ID, id: TARGET_LINE_ID, version: ATTENDANCE_VERSION, action,
    attendeeName: NEW_NAME, dietaryNote: NEW_NOTE, ticketTypeId: TYPE_ID,
  }]]));
  expect(submit).toBeDisabled();
  expect(booking).toEqual(originalBooking);
  expect(adminReadCount()).toBe(before);
  return opened;
}

async function withHeldList<T>(action: AttendanceChange, observe: () => Promise<T> | T): Promise<T> {
  let result: T;
  const before = adminReadCount();
  let release!: () => void;
  bookingRefreshGate = new Promise<void>(resolve => { release = resolve; });
  try {
    await acknowledgeAttendance();
    await waitFor(() => expect(adminReadCount()).toBe(before + 1));
    expect(queryClient.getQueryState(adminKey())?.fetchStatus).toBe("fetching");
    expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(originalBooking.lines);
    expectHistoryUnchanged(action);
    result = await observe();
  } finally {
    await act(async () => {
      release();
      await Promise.all(vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.results.map(result => result.value));
      await Promise.all(vi.mocked(queryClient.invalidateQueries).mock.results.map(result => result.value));
    });
    bookingRefreshGate = undefined;
  }
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(adminReadCount()).toBe(before + 1);
  expect(cachedRemoval(adminKey())?.event?.bookings[0]).toEqual(booking);
  expectHistoryUnchanged(action);
  return result;
}

it("keeps the newer edit protected when two replies arrive in reverse order and both refreshes fail", async () => {
  const { user, dialog } = await openChange("edit");
  const finalName = "Latest attendee name";
  const place = booking.lines.find(line => line.id === TARGET_LINE_ID)!.bookingPlace;
  let releaseFirst!: () => void;
  const firstReply = new Promise<void>(resolve => { releaseFirst = resolve; });

  // Commit in version order. Delay only delivery of the first success.
  async function edit(editor: HTMLElement, version: number, name: string, reply?: Promise<void>) {
    const request = {
      eventId: EVENT_ID, id: TARGET_LINE_ID, version, action: "edit",
      attendeeName: name, dietaryNote: NEW_NOTE, ticketTypeId: TYPE_ID,
    };
    fireEvent.change(within(editor).getByLabelText("Attendee name"), { target: { value: name } });
    fireEvent.change(within(editor).getByLabelText("Dietary requirements"), { target: { value: NEW_NOTE } });
    callable.mockImplementationOnce(async (operation, args) => {
      expect([operation, args]).toEqual(["manageTicketAttendance", request]);
      expect(place.attendanceVersion).toBe(version);
      place.attendanceName = name;
      place.attendanceDietaryNote = NEW_NOTE;
      place.attendanceVersion += 1;
      await reply;
      return { data: { success: true } };
    });
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(attendanceCalls().at(-1)).toEqual(["manageTicketAttendance", request]);
    expect(place.attendanceVersion).toBe(version + 1);
  }

  try {
    await edit(dialog, ATTENDANCE_VERSION, NEW_NAME, firstReply);
    await act(async () => {
      await authoritativeDataConnect.refreshDataConnectQuery(queryClient, listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }));
    });
    const intermediate = copy(booking);
    expect(cachedRemoval(adminKey())?.event?.bookings[0]).toEqual(intermediate);
    // Force owner replacement through the hidden opener. A user cannot
    // normally click through the first editor's blocking dialog.
    fireEvent.click(await screen.findByLabelText(`Edit ticket for ${NEW_NAME}`));
    const replacement = await screen.findByRole("dialog", { name: "Edit ticket" });
    expect(within(replacement).getByLabelText("Attendee name")).toHaveValue(NEW_NAME);
    const before = adminReadCount();
    failBookingRefresh = true;
    await edit(replacement, ATTENDANCE_VERSION + 1, finalName);

    async function expectProtected(failures: number) {
      await waitFor(() => expect(queryClient.getQueryState(adminKey())?.errorUpdateCount).toBe(failures));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(adminReadCount()).toBe(before + failures);
      expect(cachedRemoval(adminKey())?.event?.bookings[0]).toEqual(intermediate);
      expect(screen.getByText("Showing 2 of 2 attendees")).toBeInTheDocument();
      expect(screen.queryByLabelText(`Edit ticket for ${NEW_NAME}`)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(`Delete ticket for ${NEW_NAME}`)).not.toBeInTheDocument();
      expect(screen.getByLabelText(`Edit ticket for ${RETAINED_NAME}`)).toBeEnabled();
      expect(screen.getByRole("heading", { name: "Tickets & attendees" })).toHaveFocus();
    }
    await screen.findByRole("button", { name: "Retry refresh" });
    await expectProtected(1);
    await act(async () => { releaseFirst(); await firstReply; });
    await expectProtected(2);

    failBookingRefresh = false;
    await user.click(screen.getByRole("button", { name: "Retry refresh" }));
    expect(await screen.findByLabelText(`Edit ticket for ${finalName}`)).toBeEnabled();
    expect(screen.getByLabelText(`Delete ticket for ${finalName}`)).toBeEnabled();
    expect(adminReadCount()).toBe(before + 3);
    expect(cachedRemoval(adminKey())?.event?.bookings[0]).toEqual(booking);
    expect(attendanceCalls()).toHaveLength(2);
    expect(booking.lines[1]).toEqual(originalBooking.lines[1]);
    expect(place.paymentAllocations).toEqual(originalBooking.lines[0].bookingPlace.paymentAllocations);
    expect(historicalOrders).toEqual(originalHistoricalOrders);
  } finally {
    releaseFirst();
  }
}, 30_000);

describe.each(["restore", "edit"] as const)("%s during attendee-list refresh", action => {
  // A modal can hide the underlying task from role queries. Wait for the
  // rendered list as well as the cache before inspecting the final dialog.
  async function waitForFreshList(label: string) {
    await waitFor(() => {
      expect(screen.queryByLabelText(`${label} for ${MEMBER_NAME}`)).not.toBeInTheDocument();
      expect(screen.getByLabelText(`${label} for ${RETAINED_NAME}`)).toBeEnabled();
      if (action === "edit") expect(screen.getByLabelText(`Edit ticket for ${NEW_NAME}`)).toBeEnabled();
    });
    await steppedWait();
  }

  it("keeps the stale action closed on Enter through the authoritative refresh", async () => {
    const { user, label } = await startChange(action);
    const session = captureSession();
    // Collect both observations before asserting. A dialog that survives a
    // fresh read can still have a stale, enabled submit button. Never use it.
    const dialogs = () => screen.queryAllByRole("dialog", { hidden: true }).map(dialog => {
      const ui = within(dialog);
      return {
        title: ui.queryByRole("heading", { hidden: true })?.textContent,
        name: ui.queryByLabelText<HTMLInputElement>("Attendee name")?.value,
        note: ui.queryByLabelText<HTMLTextAreaElement>("Dietary requirements")?.value,
        canSubmit: ui.queryByText(action === "restore" ? "Restore ticket" : "Save", { selector: "button" })?.matches(":enabled"),
      };
    });
    const during = await withHeldList(action, async () => {
      await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
      const heading = screen.getByRole("heading", { name: "Tickets & attendees" });
      // Moving focus alone must not leave actions on the old version usable.
      const enabledOldActions = screen.queryAllByRole("button", { name: new RegExp(`ticket for ${MEMBER_NAME}$`) })
        .filter(button => button.matches(":enabled")).map(button => button.getAttribute("aria-label"));
      const focused = document.activeElement;
      await user.keyboard("{Enter}");
      return {
        enabledOldActions,
        focusBeforeEnter: focused === heading ? "heading" : focused?.getAttribute("aria-label"),
        headingKeptFocus: document.activeElement === heading,
        reopened: dialogs(),
      };
    });
    expect(isSessionCurrent(session)).toBe(true);
    await waitForFreshList(label);
    const observed = { during, after: dialogs() };
    expect(observed, JSON.stringify(observed)).toEqual({
      during: { enabledOldActions: [], focusBeforeEnter: "heading", headingKeptFocus: true, reopened: [] }, after: [],
    });
    expect(screen.getByRole("heading", { name: "Tickets & attendees" })).toHaveFocus();
  }, 30_000);

  it("leaves the companion usable and focused, then offers only the fresh version without Enter", async () => {
    const { user, label } = await startChange(action);
    const otherAction = () => screen.getByRole("button", { name: `${label} for ${RETAINED_NAME}` });
    await withHeldList(action, async () => {
      await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument());
      expect(otherAction()).toBeEnabled();
      if (action === "edit") expect(screen.getByText("Showing 2 of 2 attendees")).toBeInTheDocument();
      otherAction().focus();
      expect(otherAction()).toHaveFocus();
    });
    await waitForFreshList(label);
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expect(otherAction()).toHaveFocus();
    if (action === "restore") {
      await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
    }
    // A newer authoritative version must be usable with the saved values.
    const freshOpener = await screen.findByRole("button", { name: `Edit ticket for ${NEW_NAME}` });
    await user.click(freshOpener);
    const current = screen.getByRole("dialog", { name: "Edit ticket" });
    expect(within(current).getByLabelText("Attendee name")).toHaveValue(NEW_NAME);
    expect(within(current).getByLabelText("Dietary requirements")).toHaveValue(NEW_NOTE);
    expect(within(current).getByRole("button", { name: "Save" })).toBeEnabled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(freshOpener).toHaveFocus());
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expectHistoryUnchanged(action);
  }, 30_000);

  it("blocks old actions after a failed read and accepts the new version on read-only retry", async () => {
    const { user, label } = await startChange(action);
    const before = adminReadCount();
    failBookingRefresh = true;
    await acknowledgeAttendance();
    const retry = await screen.findByRole("button", { name: "Retry refresh" });
    expect(adminReadCount()).toBe(before + 1);
    expect(queryClient.getQueryState(adminKey())?.errorUpdateCount).toBe(1);
    expect(cachedRemoval(adminKey())?.event?.bookings[0].lines).toEqual(originalBooking.lines);
    expect(screen.getByRole("heading", { name: "Tickets & attendees" })).toHaveFocus();
    expect(screen.queryByLabelText(`${label} for ${MEMBER_NAME}`)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(`Delete ticket for ${MEMBER_NAME}`)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: `${label} for ${RETAINED_NAME}` })).toBeEnabled();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    failBookingRefresh = false;
    await user.click(retry);
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(adminReadCount()).toBe(before + 2);
    expect(cachedRemoval(adminKey())?.event?.bookings[0]).toEqual(booking);
    if (action === "restore") await move(eventManagementPath(SECTION_ID, EVENT_ID, "attendees"));
    expect(await screen.findByRole("button", { name: `Edit ticket for ${NEW_NAME}` })).toBeEnabled();
    expect(screen.getByRole("button", { name: `Delete ticket for ${NEW_NAME}` })).toBeEnabled();
    expectHistoryUnchanged(action);
  }, 30_000);

  it("returns focus to the opener on cancellation without submitting", async () => {
    const { user, opener, dialog } = await openChange(action);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expect(attendanceCalls()).toHaveLength(0);
    expect(booking).toEqual(originalBooking);
  }, 30_000);

  it("keeps a replacement draft and its focus through the acknowledgement and held read", async () => {
    const { user } = await startChange(action);
    const replacement = await openReplacementDraft();
    const title = within(replacement).getByLabelText(/^title/i);
    await user.click(title);
    const check = () => {
      expectDraft();
      expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
      expect(screen.getByRole("dialog", { name: "Add ticket type" })).toBe(replacement);
      expect(title).toHaveFocus();
      expect(screen.queryAllByRole("alert", { hidden: true })).toHaveLength(0);
    };
    expect(title).toHaveFocus();
    await withHeldList(action, check);
    await steppedWait();
    check();
    expectHistoryUnchanged(action);
  }, 30_000);
});

// Keep the same retirement assertions for all three real callable paths.
describe.each(["delete", "restore", "edit"] as const)("held %s response", action => {
  it.each(["signout", "replacement UID"] as const)("fences the held real callable after %s with no old refresh or draft/cache overwrite", async boundary => {
    const oldView = action === "delete" ? await warmViews() : (await startChange(action)).mounted;
    if (action === "delete") await startRemoval();
    const oldSession = captureSession(); oldView.unmount();
    await act(async () => signOutPrivateSession());
    expect(isSessionCurrent(oldSession)).toBe(false);
    let replacementSession: ReturnType<typeof captureSession> | undefined;
    if (boundary === "replacement UID") {
      uninstallRuntime(); queryClient = newClient(); vi.spyOn(queryClient, "invalidateQueries"); installOwner("replacement-admin");
      render(view("/elsewhere"));
      const draft = await openReplacementDraft("Replacement account draft");
      await userEvent.setup().click(within(draft).getByLabelText(/^title/i));
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyBookingsForEventRef(context.dc, { eventId: EVENT_ID })));
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyBookingsRef(context.dc)));
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyTicketOrdersRef(context.dc)));
      await queryClient.fetchQuery(dataConnectQueryOptions(getMyBookingPaymentAdjustmentsRef(context.dc)));
      expectReplacementOwnBookings();
      await queryClient.fetchQuery(dataConnectQueryOptions(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID })));
      await queryClient.fetchQuery(dataConnectQueryOptions(listTicketOrdersForAdminRef(context.dc, { eventId: EVENT_ID })));
      await queryClient.fetchQuery(dataConnectQueryOptions(listBookingPaymentAdjustmentsForAdminRef(context.dc, { eventId: EVENT_ID })));
      replacementSession = captureSession();
    } else render(<p>Signed out document</p>);
    // Let ordinary gcTime:0 unmount disposal finish before the held ACK; the
    // snapshots below observe only work that completion itself could launch.
    await waitFor(() => expect([...clients].every(client => client.isFetching() === 0)).toBe(true));
    await steppedWait();
    const cacheSnapshots = () => [...clients].map(client => client.getQueryCache().getAll().filter(query => query.state.data !== undefined).map(query => ({ key: query.queryKey, data: copy(query.state.data) })));
    const beforeCache = cacheSnapshots();
    const beforeSdk = copy((await executeQuery(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }))).data);
    const readsBefore = read.mock.calls.length, callablesBefore = callable.mock.calls.length;
    const refreshesBefore = vi.mocked(authoritativeDataConnect.refreshDataConnectQuery).mock.calls.length;
    const invalidationsBefore = [...clients].map(client => vi.mocked(client.invalidateQueries).mock.calls.length);
    await acknowledgeAttendance(true);
    await steppedWait();
    expectHistoryUnchanged(action);
    expect(cacheSnapshots()).toEqual(beforeCache);
    expect((await executeQuery(listEventBookingsForAdminRef(context.dc, { eventId: EVENT_ID }))).data).toEqual(beforeSdk);
    expect(read).toHaveBeenCalledTimes(readsBefore); expect(callable).toHaveBeenCalledTimes(callablesBefore);
    expect(authoritativeDataConnect.refreshDataConnectQuery).toHaveBeenCalledTimes(refreshesBefore);
    expect([...clients].map(client => vi.mocked(client.invalidateQueries).mock.calls.length)).toEqual(invalidationsBefore);
    expect(attendanceCalls()).toHaveLength(1);
    if (replacementSession) {
      expect(isSessionCurrent(replacementSession)).toBe(true);
      expectReplacementOwnBookings();
      expectDraft("Replacement account draft");
      expect(screen.getByLabelText(/^title/i)).toHaveFocus();
      expect(screen.queryAllByRole("alert", { hidden: true })).toHaveLength(0);
    } else expect(screen.getByText("Signed out document")).toBeInTheDocument();
  }, 30_000);
});
