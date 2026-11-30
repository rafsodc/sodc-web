import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { MembershipStatus, SectionType, SectionUserGroupPurpose, type GetSectionsForUserData } from "@dataconnect/generated";
import { act, fireEvent, render, screen } from "../../../test-utils";
import MemberWelcomePage from "../../../features/welcome/components/MemberWelcomePage";
import SectionsList from "../../../features/sections/components/SectionsList";
import AppSideNav from "../../components/AppSideNav";
import MobileNavigationMenu from "../../components/MobileNavigationMenu";
import { sectionDetailLocationState } from "../sectionNavigationState";

const mocks = vi.hoisted(() => ({
  load: vi.fn(() => Promise.resolve({ default: () => null })),
  sections: vi.fn(),
  events: vi.fn(),
}));
vi.mock("../../../features/sections/components/sectionDetailModule", () => ({ loadSectionDetail: mocks.load }));
vi.mock("../../../features/welcome/hooks/useUpcomingEventsForUser", () => ({ useUpcomingEventsForUser: mocks.events }));
vi.mock("../../../features/users/hooks/useAdminClaim", () => ({ useAdminClaim: () => false }));
vi.mock("../../query/authoritativeHooks", () => ({
  useGetSectionsForUser: mocks.sections,
  useListSections: () => ({ isLoading: false, isError: false }),
}));

const sectionsData: GetSectionsForUserData = {
  user: {
    id: "member-1",
    membershipStatus: MembershipStatus.REGULAR,
    userGroups: [{ userGroup: { id: "group-1", name: "Members", purposeLinks: [{
      purposes: [SectionUserGroupPurpose.ACCESS],
      section: { id: "section-1", name: "Events", type: SectionType.EVENTS, description: "Club events" },
    }] } }],
  },
  allUserGroups: [],
};
const links = [{ label: "Events", to: "/sections/section-1", state: sectionDetailLocationState("/") }];
const adminLinks = [{ label: "Manage users", to: "/admin/users" }];
const surfaces = ["Home section", "Home event", "side navigation", "mobile navigation", "Sections list"] as const;
type Surface = typeof surfaces[number];

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Current location">{JSON.stringify({ pathname: location.pathname, state: location.state })}</output>;
}

function enter(link: HTMLElement, pointerType = "mouse") {
  fireEvent(link, Object.assign(new MouseEvent("pointerover", { bubbles: true }), { pointerType }));
}

function leave(link: HTMLElement) {
  fireEvent(link, Object.assign(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }), { pointerType: "mouse" }));
}

function renderSurface(surface: Surface) {
  const onClose = vi.fn();
  const onSelect = vi.fn();
  const content = surface.startsWith("Home")
    ? <MemberWelcomePage userData={null} sectionsData={sectionsData} />
    : surface === "side navigation"
      ? <AppSideNav sections={links} adminLinks={adminLinks} pathname="/" />
      : surface === "mobile navigation"
        ? <MobileNavigationMenu anchorEl={document.body} onClose={onClose} sections={links} adminLinks={adminLinks} pathname="/" />
        : <SectionsList onBack={() => {}} onSelectSection={onSelect} />;
  const result = render(<MemoryRouter>{content}<LocationProbe /></MemoryRouter>);
  const href = surface === "Home event" ? "/sections/section-1/events/event-1" : "/sections/section-1";
  const link = screen.getAllByRole("link").find((candidate) => candidate.getAttribute("href") === href)!;
  expect(link).toBeDefined();
  return { ...result, link, onClose, onSelect, href };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.load.mockResolvedValue({ default: () => null });
  mocks.sections.mockReturnValue({ data: sectionsData, isLoading: false, isError: false });
  mocks.events.mockReturnValue({
    events: [{ id: "event-1", title: "Club dinner", sectionId: "section-1", sectionName: "Events", startDateTime: "2030-06-01T18:00:00Z" }],
    loading: false,
    isError: false,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(surfaces)("%s section navigation intent", (surface) => {
  it("waits for deliberate hover and does not navigate or read more member data on abandoned intent", () => {
    const { link, onClose, onSelect } = renderSurface(surface);
    const sectionReads = mocks.sections.mock.calls.length;
    const eventReads = mocks.events.mock.calls.length;
    act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.load).not.toHaveBeenCalled();

    enter(link);
    act(() => vi.advanceTimersByTime(99));
    expect(mocks.load).not.toHaveBeenCalled();
    leave(link);
    act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.load).not.toHaveBeenCalled();

    enter(link);
    act(() => vi.advanceTimersByTime(100));
    expect(mocks.load).toHaveBeenCalledOnce();
    leave(link);
    expect(screen.getByLabelText("Current location")).toHaveTextContent('{"pathname":"/","state":null}');
    expect(onClose).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(mocks.sections).toHaveBeenCalledTimes(sectionReads);
    expect(mocks.events).toHaveBeenCalledTimes(eventReads);
  });

  it("preloads immediately when the actual link receives keyboard focus and preserves Enter navigation", async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const { link, href, onClose } = renderSurface(surface);
    // JSDOM cannot track keyboard modality for :focus-visible during onFocus.
    // The browser suite exercises the native pseudo-class with real input.
    const matches = link.matches.bind(link);
    vi.spyOn(link, "matches").mockImplementation((selector) => selector === ":focus-visible" || matches(selector));
    for (let index = 0; index < 12 && document.activeElement !== link; index += 1) await user.tab();
    expect(link).toHaveFocus();
    expect(mocks.load).toHaveBeenCalledOnce();
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("Current location")).toHaveTextContent(`"pathname":"${href}"`);
    if (surface !== "Sections list") {
      expect(screen.getByLabelText("Current location")).toHaveTextContent(JSON.stringify(sectionDetailLocationState("/")));
    }
    if (surface === "mobile navigation") expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(["mouse", "pen"] as const)("preloads on primary %s pointer-down before activation", (pointerType) => {
    const { link, href } = renderSurface(surface);
    // Dispatch a real event with pointer metadata even where JSDOM has no PointerEvent constructor.
    fireEvent(link, Object.assign(new MouseEvent("pointerdown", { bubbles: true, button: 0 }), { pointerType }));
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(link).toHaveAttribute("href", href);
    expect(screen.getByLabelText("Current location")).toHaveTextContent('{"pathname":"/","state":null}');
  });

  it("does not preload for abandoned touch and preserves tap navigation", () => {
    const { link, href, onClose, onSelect } = renderSurface(surface);
    const sectionReads = mocks.sections.mock.calls.length;
    const eventReads = mocks.events.mock.calls.length;
    const matches = link.matches.bind(link);
    vi.spyOn(link, "matches").mockImplementation((selector) => selector !== ":focus-visible" && matches(selector));

    enter(link, "touch");
    fireEvent(link, Object.assign(new MouseEvent("pointerdown", { bubbles: true, button: 0 }), { pointerType: "touch" }));
    fireEvent.focus(link);
    fireEvent.pointerCancel(link);
    act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.sections).toHaveBeenCalledTimes(sectionReads);
    expect(mocks.events).toHaveBeenCalledTimes(eventReads);
    expect(screen.getByLabelText("Current location")).toHaveTextContent('{"pathname":"/","state":null}');
    expect(onClose).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(link);
    expect(screen.getByLabelText("Current location")).toHaveTextContent(`"pathname":"${href}"`);
    if (surface !== "Sections list") {
      expect(screen.getByLabelText("Current location")).toHaveTextContent(JSON.stringify(sectionDetailLocationState("/")));
    }
    if (surface === "mobile navigation") expect(onClose).toHaveBeenCalledOnce();
  });
});

it("a touch-down cancels an earlier mouse hover without starting a preload", () => {
  const { link } = renderSurface("Home section");
  enter(link);
  act(() => vi.advanceTimersByTime(50));
  fireEvent(link, Object.assign(new MouseEvent("pointerdown", { bubbles: true, button: 0 }), { pointerType: "touch" }));
  act(() => vi.advanceTimersByTime(1_000));
  expect(mocks.load).not.toHaveBeenCalled();
});

it("cancels pending hover when navigation links unmount", () => {
  const { link, unmount } = renderSurface("Home section");
  enter(link);
  unmount();
  act(() => vi.advanceTimersByTime(1_000));
  expect(mocks.load).not.toHaveBeenCalled();
});

it("ignores pointer focus and cancels pending hover on focus loss or pointer cancellation", () => {
  const { link } = renderSurface("Home section");
  const matches = link.matches.bind(link);
  vi.spyOn(link, "matches").mockImplementation((selector) => selector !== ":focus-visible" && matches(selector));
  fireEvent.focus(link);
  expect(mocks.load).not.toHaveBeenCalled();
  enter(link);
  fireEvent.pointerCancel(link);
  act(() => vi.advanceTimersByTime(1_000));
  expect(mocks.load).not.toHaveBeenCalled();
  enter(link, "pen");
  fireEvent.blur(link);
  act(() => vi.advanceTimersByTime(1_000));
  expect(mocks.load).not.toHaveBeenCalled();
});

it("ignores touch hover, secondary and modified presses, and unrelated Home and admin links", () => {
  const home = renderSurface("Home section");
  enter(home.link, "touch");
  act(() => vi.advanceTimersByTime(1_000));
  for (const options of [{ button: 2 }, { button: 0, ctrlKey: true }, { button: 0, metaKey: true }, { button: 0, shiftKey: true }, { button: 0, altKey: true }]) {
    fireEvent(home.link, Object.assign(new MouseEvent("pointerdown", { bubbles: true, ...options }), { pointerType: "mouse" }));
  }
  enter(screen.getByRole("link", { name: "Browse all sections" }));
  act(() => vi.advanceTimersByTime(100));
  expect(mocks.load).not.toHaveBeenCalled();
  home.unmount();
  renderSurface("side navigation");
  enter(screen.getByRole("link", { name: "Manage users" }));
  act(() => vi.advanceTimersByTime(100));
  fireEvent.pointerDown(screen.getByRole("link", { name: "Manage users" }));
  expect(mocks.load).not.toHaveBeenCalled();
});

it("keeps a failed abandoned preload silent and leaves navigation available", async () => {
  mocks.load.mockRejectedValue(new Error("Failed to fetch dynamically imported module"));
  const { link } = renderSurface("Home section");
  enter(link);
  await act(async () => vi.advanceTimersByTime(100));
  expect(mocks.load).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(link).toHaveAttribute("href", "/sections/section-1");
  expect(screen.getByLabelText("Current location")).toHaveTextContent('{"pathname":"/","state":null}');
});
