import { useEffect, type ComponentType } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor } from "../../../../test-utils";
import { dataConnectQueryResult } from "../../../../test-utils/dataConnectMocks";
import * as hooks from "../../../../shared/query/authoritativeHooks";
import * as functions from "../../../../shared/utils/firebaseFunctions";
import { guestCall } from "../../../guests/api";

const panel = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("../sectionAdminPanels", () => ({ loadSectionAnnouncementsPanel: panel.load }));
vi.mock("../../../../shared/query/authoritativeHooks", () => ({
  useGetEventsForSection: vi.fn(), useGetEventById: vi.fn(),
  useListEventBookingsForAdmin: vi.fn(), useListTicketOrdersForAdmin: vi.fn(),
  useListBookingPaymentAdjustmentsForAdmin: vi.fn(),
}));
vi.mock("../../../../config/firebase", () => ({
  dataConnect: {}, auth: { currentUser: { uid: "communications-admin" } }, functions: {},
}));
vi.mock("firebase/data-connect", () => ({
  executeQuery: vi.fn().mockResolvedValue({ data: null }), executeMutation: vi.fn(),
  queryRef: vi.fn((dataConnect, name, variables) => ({ type: "query", dataConnect, name, variables })),
  validateArgs: vi.fn((_config: unknown, dcOrVars: unknown, vars: unknown) => ({ dc: {}, vars: vars ?? dcOrVars })),
}));
vi.mock("../../../../shared/utils/firebaseFunctions", () => ({
  getSectionMemberNamesByIds: vi.fn().mockResolvedValue({ users: [] }), reviewBookingRevision: vi.fn(),
  getAnnouncementTemplates: vi.fn().mockResolvedValue([]),
  getAnnouncementDeliveryConfiguration: vi.fn().mockResolvedValue({ siteDeliveryMode: "SIMULATION" }),
  getAnnouncementSendHistory: vi.fn().mockResolvedValue([]), previewAnnouncementTemplate: vi.fn(),
  previewEventAnnouncementAudience: vi.fn(), sendSectionAnnouncement: vi.fn(),
}));
vi.mock("../../../guests/api", () => ({
  guestCall: vi.fn().mockResolvedValue({ event: {}, guests: [], ticketTypes: [] }),
  money: (value: number) => String(value), paymentLabel: (value: string) => value,
}));

const event = {
  id: "event-1", title: "Communications dinner", location: null, guestOfHonour: null, sponsors: null, details: null,
  startDateTime: "2030-03-01T18:00:00Z", endDateTime: "2030-03-01T22:00:00Z",
  bookingStartDateTime: "2030-02-01T00:00:00Z", bookingEndDateTime: "2030-02-28T23:59:59Z",
  maxGuestsWithoutModeratorApproval: 0, section: { id: "section-1" }, ticketTypes: [],
};
const eventPath = "/sections/section-1/manage/events/event-1";
const communicationsPath = `${eventPath}?task=communications`;
let Manager: ComponentType<{ sectionId: string; sectionName: string; initialEventId?: string; routeControlled?: boolean; onBack: () => void }>;
let navigate: ReturnType<typeof useNavigate>;
let resolvePanel: (value: typeof import("../SendAnnouncementPage")) => void;
let rejectPanel: (reason: Error) => void;
let releaseSession: () => void;

function CurrentRoute() {
  const { sectionId = "section-1", eventId } = useParams();
  return <Manager key={`${sectionId}:${eventId ?? "list"}`} sectionId={sectionId} sectionName="Events section" initialEventId={eventId} routeControlled onBack={() => {}} />;
}
function Location() {
  const current = useLocation(); const next = useNavigate();
  useEffect(() => { navigate = next; }, [next]);
  return <output aria-label="Current route">{current.pathname + current.search}</output>;
}
function routed(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Location /><Routes>
    <Route path="/sections/:sectionId/manage/events/:eventId" element={<CurrentRoute />} />
    <Route path="/sections/:sectionId/manage/events" element={<CurrentRoute />} />
    <Route path="/elsewhere" element={<h1>Elsewhere</h1>} />
  </Routes></MemoryRouter>);
}
function expectNoComposerReads() {
  expect(functions.getAnnouncementTemplates).not.toHaveBeenCalled();
  expect(functions.getAnnouncementDeliveryConfiguration).not.toHaveBeenCalled();
  expect(functions.getAnnouncementSendHistory).not.toHaveBeenCalled();
  expect(functions.previewEventAnnouncementAudience).not.toHaveBeenCalled();
  expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
}
async function finishImport() {
  const composer = await import("../SendAnnouncementPage");
  await act(async () => { resolvePanel(composer); });
}

beforeEach(async () => {
  // A fresh module models a fresh document, including the retained public-module cache.
  vi.resetModules();
  vi.clearAllMocks();
  const pending = new Promise<typeof import("../SendAnnouncementPage")>((resolve, reject) => { resolvePanel = resolve; rejectPanel = reject; });
  panel.load.mockReturnValue(pending);
  vi.mocked(hooks.useGetEventsForSection).mockReturnValue(dataConnectQueryResult({ data: { section: { id: "section-1", events: [event] } } }) as never);
  vi.mocked(hooks.useGetEventById).mockReturnValue(dataConnectQueryResult({ data: { event } }) as never);
  vi.mocked(hooks.useListEventBookingsForAdmin).mockReturnValue(dataConnectQueryResult({ data: { event: { id: event.id, bookings: [] } } }) as never);
  vi.mocked(hooks.useListTicketOrdersForAdmin).mockReturnValue(dataConnectQueryResult({ data: { event: { id: event.id, ticketOrders: [] } } }) as never);
  vi.mocked(hooks.useListBookingPaymentAdjustmentsForAdmin).mockReturnValue(dataConnectQueryResult({ data: { event: { id: event.id, bookings: [] } } }) as never);
  const { createSessionLifecycle, installSessionRuntime } = await import("../../../../shared/appShell/sessionLifecycle");
  const lifecycle = createSessionLifecycle(); lifecycle.observe("communications-admin");
  const uninstall = installSessionRuntime({ lifecycle, retire: () => lifecycle.retire(), signOut: async () => lifecycle.retire() });
  releaseSession = () => { lifecycle.retire(); uninstall(); };
  Manager = (await import("../SectionEventsManager")).default;
});
afterEach(() => { cleanup(); releaseSession(); vi.restoreAllMocks(); });

describe("event Communications code loading", () => {
  it("keeps details usable without composer code or reads, then loads only the selected Communications panel", async () => {
    const user = userEvent.setup();
    routed(`${eventPath}?task=details`);
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Unsent event edit" } });
    expect(panel.load).not.toHaveBeenCalled();
    expectNoComposerReads();
    await user.click(screen.getByRole("tab", { name: "Communications" }));
    expect(screen.getByRole("progressbar", { name: "Loading communications" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: event.title })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Event details" })).toBeEnabled();
    expect(panel.load).toHaveBeenCalledOnce();
    expectNoComposerReads();
    expect(guestCall).not.toHaveBeenCalled();
    await finishImport();
    expect(await screen.findByRole("heading", { name: "Event attendees" })).toBeInTheDocument();
    await waitFor(() => expect(functions.getAnnouncementTemplates).toHaveBeenCalledExactlyOnceWith("section-1"));
    expect(functions.getAnnouncementDeliveryConfiguration).toHaveBeenCalledExactlyOnceWith("section-1");
    expect(functions.previewEventAnnouncementAudience).not.toHaveBeenCalled();
    expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "Attendee name" }), { target: { value: "Unsent audience filter" } });
    await user.click(screen.getByRole("tab", { name: "Event details" }));
    expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue("Unsent event edit");
    await user.click(screen.getByRole("tab", { name: "Communications" }));
    expect(await screen.findByRole("textbox", { name: "Attendee name" })).toHaveValue("Unsent audience filter");
    expect(panel.load).toHaveBeenCalledOnce();
    expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
  }, 20_000);

  it("does not mount or read a composer whose import finishes after leaving, and preserves its audience on return", async () => {
    routed(`${eventPath}?task=announcement&recipientTarget=BOOKERS&audience.paymentState=UNPAID`);
    expect(screen.getByRole("progressbar", { name: "Loading communications" })).toBeInTheDocument();
    await act(async () => navigate("/elsewhere"));
    await finishImport();
    expect(screen.getByRole("heading", { name: "Elsewhere" })).toBeInTheDocument();
    expectNoComposerReads();
    await act(async () => navigate(-1));
    expect(await screen.findByRole("heading", { name: "Booking owners" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Payment" })).toHaveTextContent("Unpaid");
    expect(panel.load).toHaveBeenCalledOnce();
    expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
  });

  it.each(["event", "audience"] as const)("uses the current %s when navigation changes during the import", async (change) => {
    const user = userEvent.setup();
    routed(`${eventPath}?task=announcement&recipientTarget=BOOKERS&audience.paymentState=UNPAID`);
    expect(screen.getByRole("progressbar", { name: "Loading communications" })).toBeInTheDocument();
    // Audience-only navigation keeps the Manager and loading panel mounted;
    // the shared public import must still render the latest requested props.
    const second = change === "event" ? { ...event, id: "event-2", title: "Second dinner" } : event;
    vi.mocked(hooks.useGetEventsForSection).mockReturnValue(dataConnectQueryResult({ data: { section: { id: "section-1", events: [event, second] } } }) as never);
    vi.mocked(hooks.useGetEventById).mockReturnValue(dataConnectQueryResult({ data: { event: second } }) as never);
    await act(async () => navigate(`/sections/section-1/manage/events/${second.id}?task=announcement&recipientTarget=BOOKERS&audience.paymentState=PAID`));
    expectNoComposerReads();
    await finishImport();
    expect(await screen.findByRole("heading", { level: 1, name: second.title })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Payment" })).toHaveTextContent("Paid");
    vi.mocked(functions.previewEventAnnouncementAudience).mockResolvedValue({
      eventTitle: second.title, recipients: [], matchedTicketCount: 0, skipped: [], recipientTarget: "BOOKERS",
    } as never);
    await user.click(screen.getByRole("button", { name: "Preview recipients" }));
    expect(functions.previewEventAnnouncementAudience).toHaveBeenCalledExactlyOnceWith("section-1", second.id, expect.objectContaining({ paymentState: "PAID" }), "BOOKERS");
    expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
    expect(panel.load).toHaveBeenCalledOnce();
  });

  it("reuses warm code across events without sharing composer props, audiences or retained drafts", async () => {
    const user = userEvent.setup();
    const second = { ...event, id: "event-2", title: "Second dinner" };
    const firstPath = `${eventPath}?task=announcement&recipientTarget=BOOKERS&audience.paymentState=UNPAID`;
    const secondPath = "/sections/section-1/manage/events/event-2?task=announcement&recipientTarget=ATTENDEES&audience.paymentState=PAID&audience.audience=GUEST";
    const { emptyEventAttendeeTicketFilters } = await import("../../utils/bookingApprovalsAdmin");
    const firstFilters = { ...emptyEventAttendeeTicketFilters, paymentState: "UNPAID", attendeeName: "First audience draft" };
    const secondFilters = { ...emptyEventAttendeeTicketFilters, paymentState: "PAID", audience: "GUEST", attendeeName: "Second audience draft" };
    vi.mocked(hooks.useGetEventsForSection).mockReturnValue(dataConnectQueryResult({ data: { section: { id: "section-1", events: [event, second] } } }) as never);
    vi.mocked(functions.previewEventAnnouncementAudience).mockImplementation(async (_sectionId, eventId, _filters, target) => ({
      eventTitle: eventId === event.id ? event.title : second.title,
      recipients: [], matchedTicketCount: 0, skipped: [], ...(target ? { recipientTarget: target } : {}),
    } as never));
    const visit = async (current: typeof event, path: string) => {
      vi.mocked(hooks.useGetEventById).mockReturnValue(dataConnectQueryResult({ data: { event: current } }) as never);
      await act(async () => navigate(path));
    };
    const preview = async (title: string) => {
      await user.click(screen.getByRole("button", { name: "Preview recipients" }));
      // This title comes from the composer's audience response, not the workspace header.
      expect(await screen.findByText(new RegExp(`${title}: 0 matching tickets`))).toBeInTheDocument();
    };

    routed(firstPath);
    await finishImport();
    await screen.findByRole("heading", { name: "Booking owners" });
    fireEvent.change(screen.getByRole("textbox", { name: "Attendee name" }), { target: { value: firstFilters.attendeeName } });
    await preview(event.title);
    expect(functions.previewEventAnnouncementAudience).toHaveBeenNthCalledWith(1, "section-1", event.id, firstFilters, "BOOKERS");

    // The module is already ready before this navigation; no import is pending.
    await visit(second, secondPath);
    expect(await screen.findByRole("heading", { name: "Event attendees" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Booking owners" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Attendee name" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Payment" })).toHaveTextContent("Paid");
    expect(screen.getByRole("combobox", { name: "Audience" })).toHaveTextContent("Guest");
    fireEvent.change(screen.getByRole("textbox", { name: "Attendee name" }), { target: { value: secondFilters.attendeeName } });
    await preview(second.title);
    expect(functions.previewEventAnnouncementAudience).toHaveBeenNthCalledWith(2, "section-1", second.id, secondFilters);

    await visit(event, firstPath);
    expect(await screen.findByRole("heading", { name: "Booking owners" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Attendee name" })).toHaveValue(firstFilters.attendeeName);
    expect(screen.getByRole("combobox", { name: "Payment" })).toHaveTextContent("Unpaid");
    await preview(event.title);
    expect(functions.previewEventAnnouncementAudience).toHaveBeenNthCalledWith(3, "section-1", event.id, firstFilters, "BOOKERS");

    await visit(second, secondPath);
    expect(await screen.findByRole("heading", { name: "Event attendees" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Attendee name" })).toHaveValue(secondFilters.attendeeName);
    expect(screen.getByRole("combobox", { name: "Payment" })).toHaveTextContent("Paid");
    expect(screen.getByRole("combobox", { name: "Audience" })).toHaveTextContent("Guest");
    await preview(second.title);
    expect(functions.previewEventAnnouncementAudience).toHaveBeenNthCalledWith(4, "section-1", second.id, secondFilters);
    expect(functions.previewEventAnnouncementAudience).toHaveBeenCalledTimes(4);
    expect(panel.load).toHaveBeenCalledOnce();
    expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
  }, 20_000);

  it("does not import a composer for an invalid recipient target or an event outside this section", async () => {
    const view = routed(`${communicationsPath}&recipientTarget=UNKNOWN`);
    expect(screen.getByText(/This announcement link has an invalid recipient target/)).toBeInTheDocument();
    expect(panel.load).not.toHaveBeenCalled();
    view.unmount();
    vi.mocked(hooks.useGetEventById).mockReturnValue(dataConnectQueryResult({ data: { event: { ...event, section: { id: "other-section" } } } }) as never);
    routed(communicationsPath);
    expect(screen.getByText(/Event unavailable in this section/)).toBeInTheDocument();
    expect(panel.load).not.toHaveBeenCalled();
    expectNoComposerReads();
  });

  it("defers the legacy section announcement and mounts the existing section-wide composer", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Manager sectionId="section-1" sectionName="Events section" onBack={() => {}} /></MemoryRouter>);
    await user.click(screen.getByRole("button", { name: "Send announcement" }));
    expect(screen.getByRole("progressbar", { name: "Loading communications" })).toBeInTheDocument();
    expectNoComposerReads();
    await finishImport();
    expect(await screen.findByRole("heading", { name: "Send announcement — Events section" })).toBeInTheDocument();
    await waitFor(() => expect(functions.getAnnouncementTemplates).toHaveBeenCalledExactlyOnceWith("section-1"));
    expect(screen.queryByRole("heading", { name: "Event attendees" })).not.toBeInTheDocument();
    expect(functions.sendSectionAnnouncement).not.toHaveBeenCalled();
  });

  it.each(["routed", "legacy"] as const)("keeps a failed %s import local with Back and manual Reload, without retrying the import", async (mode) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    if (mode === "routed") routed(communicationsPath);
    else {
      render(<MemoryRouter><Manager sectionId="section-1" sectionName="Events section" onBack={() => {}} /></MemoryRouter>);
      await user.click(screen.getByRole("button", { name: "Send announcement" }));
    }
    expect(screen.getByRole("progressbar", { name: "Loading communications" })).toBeInTheDocument();
    await act(async () => { rejectPanel(new Error("Failed to fetch dynamically imported module: /assets/communications.js")); });
    expect(await screen.findByRole("heading", { name: "This page couldn’t load" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    if (mode === "routed") {
      expect(screen.getByRole("heading", { level: 1, name: event.title })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Event details" })).toBeEnabled();
    }
    expectNoComposerReads();
    await user.click(screen.getByRole("button", { name: "Back" }));
    if (mode === "routed") {
      expect(screen.getByRole("heading", { name: "Overview" })).toBeInTheDocument();
      await user.click(screen.getByRole("tab", { name: "Communications" }));
    } else {
      await user.click(screen.getByRole("button", { name: "Send announcement" }));
    }
    expect(await screen.findByRole("button", { name: "Reload page" })).toBeEnabled();
    expect(panel.load).toHaveBeenCalledOnce();
    expectNoComposerReads();
  });
});
