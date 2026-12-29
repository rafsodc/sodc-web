import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { act, cleanup, render, screen, waitFor } from "../../../../test-utils";
import {
  MembershipStatus, SectionType, SectionUserGroupPurpose,
  type GetSectionsForUserData,
} from "@dataconnect/generated";
import SectionDetail from "../SectionDetail";
import type {
  EventForUserResponse, GetSectionMembersMergedResponse, SectionEventsForUserResponse, SectionForUserResponse,
} from "../../../../shared/utils/firebaseFunctions/sectionAccess";
import type { SectionMember } from "../../utils/sectionHelpers";
import {
  captureSession, createSessionLifecycle, installSessionRuntime, isSessionCurrent,
  type SessionLifecycle,
} from "../../../../shared/appShell/sessionLifecycle";
import { beginAuthorizationUpdate } from "../../../../shared/auth/authorizationUpdate";

const transport = vi.hoisted(() => ({
  getSectionForUser: vi.fn(),
  getSectionMembersMerged: vi.fn(),
  getSectionEventsForUser: vi.fn(),
  getEventForUser: vi.fn(),
  subscribeToUserGroup: vi.fn(),
}));
const identity = vi.hoisted(() => ({ uid: "access-read-user" }));
const navigation = vi.hoisted(() => ({
  data: undefined as GetSectionsForUserData | undefined,
  revision: 0,
}));
const detailRenders = vi.hoisted(() => vi.fn());
const contentRenders = vi.hoisted(() => ({ members: vi.fn(), events: vi.fn() }));

vi.mock("firebase/functions", () => ({
  httpsCallable: (_functions: unknown, name: keyof typeof transport) => {
    if (!transport[name]) throw new Error(`Unexpected callable ${name}`);
    return transport[name];
  },
}));
vi.mock("../../../../config/firebase", () => ({
  dataConnect: {}, functions: {},
  auth: { get currentUser() { return { uid: identity.uid }; } },
}));
vi.mock("../../../../shared/query/authoritativeHooks", () => ({
  useGetUserAccessGroups: () => ({ data: { user: { userGroups: [] } }, isLoading: false }),
  useGetSectionsForUser: () => ({
    data: navigation.data, dataUpdatedAt: navigation.revision,
    isLoading: false, isPending: false, isError: false,
    isSuccess: navigation.data !== undefined,
  }),
}));
vi.mock("../AnnouncementOptOutToggle", () => ({ default: () => null }));
// Only presentation and transport/configuration are synthetic. SectionDetail,
// request guards, callable wrappers, session ownership and authority epochs run
// normally. The separate SDK journey exercises real navigation and booking UI.
vi.mock("../SectionDetailViews", () => ({
  SectionDescriptionHeader: () => null,
  SectionMembersView: ({ paginatedMembers, loading, isError }: {
    paginatedMembers: SectionMember[]; loading: boolean; isError: boolean;
  }) => {
    contentRenders.members({ names: paginatedMembers.map(member => member.firstName), loading, isError });
    return <section aria-label="Member directory">
      {loading && <p>Directory loading</p>}
      {isError && <p>Directory read failed</p>}
      {paginatedMembers.map(member => <p key={member.userId}>{member.firstName} {member.lastName}</p>)}
    </section>;
  },
  SectionEventsListView: ({ events, loading, isError }: {
    events: SectionEventsForUserResponse["events"]; loading: boolean; isError: boolean;
  }) => {
    contentRenders.events({ titles: events.map(event => event.title), loading, isError });
    return <section aria-label="Events list">
      {loading && <p>Events loading</p>}
      {isError && <p>Events read failed</p>}
      {events.map(event => <p key={event.id}>{event.title}</p>)}
    </section>;
  },
  SectionEventDetailView: ({ event, loading, isError }: {
    event: EventForUserResponse["event"]; loading: boolean; isError: boolean;
  }) => {
    detailRenders({ title: event?.title, loading, isError });
    return <section aria-label="Event detail">
      {loading && <p>Event detail loading</p>}
      {isError && <p>Event read failed</p>}
      {event && <p>{event.title}</p>}
    </section>;
  },
}));

const SECTION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SECTION_ID = "22222222-2222-4222-8222-222222222222";
const EVENT_ID = "33333333-3333-4333-8333-333333333333";
const GROUP_ID = "44444444-4444-4444-8444-444444444444";
const EVENT_TITLE = "Current authorized event";
const STALE_TITLE = "Obsolete private event";
const sdk = <T,>(data: T) => ({ data });

function accessSnapshot(allowed: boolean, unrelatedName = "Other section"): GetSectionsForUserData {
  return {
    user: {
      id: identity.uid, membershipStatus: MembershipStatus.REGULAR,
      userGroups: [{ userGroup: {
        id: GROUP_ID, name: "Synthetic group", membershipStatuses: [],
        purposeLinks: [
          {
            purposes: [allowed ? SectionUserGroupPurpose.ACCESS : SectionUserGroupPurpose.BOOKER],
            section: { id: SECTION_ID, name: "Current section", type: SectionType.EVENTS },
          },
          {
            purposes: [SectionUserGroupPurpose.ACCESS],
            section: { id: OTHER_SECTION_ID, name: unrelatedName, type: SectionType.EVENTS },
          },
        ],
      } }],
    },
    allUserGroups: [],
  };
}
function metadata(canModerate = false, type: SectionType = SectionType.EVENTS): SectionForUserResponse {
  return {
    section: { id: SECTION_ID, name: "Current section", type, description: "", purposeLinks: [] },
    hasAccess: true, canModerate,
  };
}
function denied(): SectionForUserResponse {
  return { section: null, hasAccess: false, canModerate: false };
}
function eventResult(title = EVENT_TITLE): EventForUserResponse {
  return { event: {
    id: EVENT_ID, title, section: { id: SECTION_ID }, ticketTypes: [],
    startDateTime: "2030-03-01T18:00:00Z", endDateTime: "2030-03-01T22:00:00Z",
    bookingStartDateTime: "2030-02-01T00:00:00Z", bookingEndDateTime: "2030-02-28T23:59:59Z",
    maxGuestsWithoutModeratorApproval: 0,
  } };
}
function membersResult(name: string): GetSectionMembersMergedResponse {
  return { members: [{
    id: GROUP_ID, firstName: name, lastName: "Member", email: null, mobileNumber: null,
    membershipStatus: MembershipStatus.REGULAR, rank: null, sharesContactInfo: false,
  }] };
}
function eventsResult(title: string): SectionEventsForUserResponse {
  return { events: [{ ...eventResult().event!, title }] };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function mount(selectedEventId: string | null = EVENT_ID) {
  let sectionId = SECTION_ID;
  const component = () => <MemoryRouter>
    <SectionDetail sectionId={sectionId} eventId={selectedEventId ?? undefined} onBack={() => {}} />
  </MemoryRouter>;
  const result = render(component());
  return {
    refreshAccess(data: GetSectionsForUserData | undefined) {
      navigation.data = data;
      navigation.revision += 1;
      result.rerender(component());
    },
    changeSection(id: string, data: GetSectionsForUserData | undefined) {
      sectionId = id;
      navigation.data = data;
      navigation.revision += 1;
      result.rerender(component());
    },
  };
}
async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
function expectNoIrrelevantReads() {
  expect(transport.getSectionMembersMerged).not.toHaveBeenCalled();
  expect(transport.getSectionEventsForUser).not.toHaveBeenCalled();
}
const owners: SessionLifecycle[] = [];
const uninstalls: (() => void)[] = [];
function installOwner(uid = "access-read-user") {
  identity.uid = uid;
  const owner = createSessionLifecycle();
  owner.observe(uid);
  owners.push(owner);
  uninstalls.push(installSessionRuntime({ lifecycle: owner, retire: () => owner.retire(), signOut: async () => owner.retire() }));
  return owner;
}
let owner: SessionLifecycle;

beforeEach(() => {
  vi.clearAllMocks();
  owner = installOwner();
  navigation.data = accessSnapshot(true);
  navigation.revision = 1;
  transport.getSectionForUser.mockReset().mockResolvedValue(sdk(metadata()));
  transport.getEventForUser.mockReset().mockResolvedValue(sdk(eventResult()));
  transport.getSectionMembersMerged.mockReset();
  transport.getSectionEventsForUser.mockReset();
  transport.subscribeToUserGroup.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  owners.splice(0).forEach(lifecycle => lifecycle.retire());
  uninstalls.splice(0).reverse().forEach(uninstall => uninstall());
  vi.restoreAllMocks();
});

describe("SectionDetail mounted access refresh", () => {
  it("rejects older allowed metadata and its bundle after a newer same-route denial", async () => {
    const older = deferred<ReturnType<typeof sdk<SectionForUserResponse>>>();
    transport.getSectionForUser.mockReturnValueOnce(older.promise).mockResolvedValueOnce(sdk(denied()));
    const view = mount();
    await waitFor(() => expect(transport.getSectionForUser).toHaveBeenCalledOnce());

    view.refreshAccess(accessSnapshot(false));
    await screen.findByRole("heading", { name: "Section unavailable" });
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    await act(async () => older.resolve(sdk({
      ...metadata(), content: { kind: "EVENT", status: "ready", ...eventResult(STALE_TITLE) },
    })));

    expect(screen.getByRole("heading", { name: "Section unavailable" })).toBeInTheDocument();
    expect(screen.queryByText(STALE_TITLE)).not.toBeInTheDocument();
    expect(detailRenders.mock.calls.some(([props]) => props.title === STALE_TITLE)).toBe(false);
    expect(transport.getEventForUser).not.toHaveBeenCalled();
    expectNoIrrelevantReads();
  });

  it.each(["resolve", "reject"] as const)("ignores a late original event %s after a same-route denial", async outcome => {
    const older = deferred<ReturnType<typeof sdk<EventForUserResponse>>>();
    transport.getEventForUser.mockReturnValueOnce(older.promise);
    transport.getSectionForUser.mockResolvedValueOnce(sdk(metadata())).mockResolvedValueOnce(sdk(denied()));
    const view = mount();
    await waitFor(() => expect(transport.getEventForUser).toHaveBeenCalledOnce());

    view.refreshAccess(accessSnapshot(false));
    await screen.findByRole("heading", { name: "Section unavailable" });
    await act(async () => {
      if (outcome === "resolve") older.resolve(sdk(eventResult(STALE_TITLE)));
      else older.reject(new Error("Obsolete event failure"));
    });

    expect(screen.getByRole("heading", { name: "Section unavailable" })).toBeInTheDocument();
    expect(screen.queryByText(STALE_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText("Event read failed")).not.toBeInTheDocument();
    expect(detailRenders.mock.calls.some(([props]) => props.title === STALE_TITLE)).toBe(false);
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it.each([SectionType.MEMBERS, SectionType.EVENTS] as const)("retires mounted %s content and rejects its late read after a same-route denial", async type => {
    const olderMembers = deferred<ReturnType<typeof sdk<GetSectionMembersMergedResponse>>>();
    const olderEvents = deferred<ReturnType<typeof sdk<SectionEventsForUserResponse>>>();
    transport.getSectionForUser.mockResolvedValueOnce(sdk(metadata(false, type))).mockResolvedValueOnce(sdk(denied()));
    transport.getSectionMembersMerged.mockReturnValueOnce(olderMembers.promise);
    transport.getSectionEventsForUser.mockReturnValueOnce(olderEvents.promise);
    const view = mount(null);
    const contentRead = type === SectionType.MEMBERS ? transport.getSectionMembersMerged : transport.getSectionEventsForUser;
    await waitFor(() => expect(contentRead).toHaveBeenCalledOnce());
    expect(screen.getByText(type === SectionType.MEMBERS ? "Directory loading" : "Events loading")).toBeInTheDocument();

    view.refreshAccess(accessSnapshot(false));
    await screen.findByRole("heading", { name: "Section unavailable" });
    await act(async () => {
      if (type === SectionType.MEMBERS) olderMembers.resolve(sdk(membersResult(STALE_TITLE)));
      else olderEvents.resolve(sdk(eventsResult(STALE_TITLE)));
    });

    expect(screen.getByRole("heading", { name: "Section unavailable" })).toBeInTheDocument();
    expect(screen.queryByText(STALE_TITLE, { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: type === SectionType.MEMBERS ? "Member directory" : "Events list" })).not.toBeInTheDocument();
    expect(contentRenders.members.mock.calls.some(([props]) => props.names.includes(STALE_TITLE))).toBe(false);
    expect(contentRenders.events.mock.calls.some(([props]) => props.titles.includes(STALE_TITLE))).toBe(false);
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(contentRead).toHaveBeenCalledOnce();
    expect(type === SectionType.MEMBERS ? transport.getSectionEventsForUser : transport.getSectionMembersMerged).not.toHaveBeenCalled();
    expect(transport.getEventForUser).not.toHaveBeenCalled();
  });

  it("keeps a pending original event usable when the server still grants administrator access", async () => {
    const originalEvent = deferred<ReturnType<typeof sdk<EventForUserResponse>>>();
    const recheck = deferred<ReturnType<typeof sdk<SectionForUserResponse>>>();
    transport.getEventForUser.mockReturnValueOnce(originalEvent.promise);
    transport.getSectionForUser.mockResolvedValueOnce(sdk(metadata())).mockReturnValueOnce(recheck.promise);
    const view = mount();
    await waitFor(() => expect(transport.getEventForUser).toHaveBeenCalledOnce());
    const session = captureSession();

    view.refreshAccess(accessSnapshot(false));
    await waitFor(() => expect(transport.getSectionForUser).toHaveBeenCalledTimes(2));
    await act(async () => recheck.resolve(sdk(metadata(true))));
    await screen.findByText("Event detail loading");
    expect(screen.queryByRole("heading", { name: "Section unavailable" })).not.toBeInTheDocument();
    await act(async () => originalEvent.resolve(sdk(eventResult("Administrator-authorized event"))));

    await screen.findByRole("heading", { name: "Administrator-authorized event" });
    expect(isSessionCurrent(session)).toBe(true);
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("shows an original event that resolves during a held administrator recheck after metadata allows it", async () => {
    const originalEvent = deferred<ReturnType<typeof sdk<EventForUserResponse>>>();
    const recheck = deferred<ReturnType<typeof sdk<SectionForUserResponse>>>();
    transport.getEventForUser.mockReturnValueOnce(originalEvent.promise);
    transport.getSectionForUser.mockResolvedValueOnce(sdk(metadata())).mockReturnValueOnce(recheck.promise);
    const view = mount();
    await waitFor(() => expect(transport.getEventForUser).toHaveBeenCalledOnce());

    view.refreshAccess(accessSnapshot(false));
    await waitFor(() => expect(transport.getSectionForUser).toHaveBeenCalledTimes(2));
    await act(async () => originalEvent.resolve(sdk(eventResult("Event resolved during recheck"))));
    expect(screen.getByRole("progressbar", { name: "Loading section details" })).toBeInTheDocument();
    expect(screen.queryByText("Event resolved during recheck")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Event detail" })).not.toBeInTheDocument();

    await act(async () => recheck.resolve(sdk(metadata(true))));

    await screen.findByRole("heading", { name: "Event resolved during recheck" });
    expect(screen.getByRole("region", { name: "Event detail" })).toHaveTextContent("Event resolved during recheck");
    expect(screen.queryByText("Event detail loading")).not.toBeInTheDocument();
    expect(screen.queryByText("Event read failed")).not.toBeInTheDocument();
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("hides already-loaded content while a metadata recheck is pending", async () => {
    const recheck = deferred<ReturnType<typeof sdk<SectionForUserResponse>>>();
    transport.getSectionForUser.mockResolvedValueOnce(sdk(metadata())).mockReturnValueOnce(recheck.promise);
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });
    expect(screen.getByRole("region", { name: "Event detail" })).toHaveTextContent(EVENT_TITLE);

    view.refreshAccess(accessSnapshot(false));
    await waitFor(() => expect(transport.getSectionForUser).toHaveBeenCalledTimes(2));

    expect(screen.getByRole("progressbar", { name: "Loading section details" })).toBeInTheDocument();
    expect(screen.queryByText(EVENT_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Event detail" })).not.toBeInTheDocument();
    await act(async () => recheck.resolve(sdk(metadata(true))));

    await screen.findByRole("heading", { name: EVENT_TITLE });
    expect(screen.getByRole("region", { name: "Event detail" })).toHaveTextContent(EVENT_TITLE);
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("does not recheck metadata or content when navigation access changes from absent to granted", async () => {
    navigation.data = accessSnapshot(false);
    transport.getSectionForUser.mockResolvedValue(sdk(metadata(true)));
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });

    view.refreshAccess(accessSnapshot(true));
    await settle();

    expect(screen.getByRole("heading", { name: EVENT_TITLE })).toBeInTheDocument();
    expect(transport.getSectionForUser).toHaveBeenCalledOnce();
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("does not refetch current metadata or content for an unrelated navigation snapshot change", async () => {
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });

    view.refreshAccess(accessSnapshot(true, "Renamed unrelated section"));
    await settle();
    view.refreshAccess(accessSnapshot(true, "Another unrelated update"));
    await settle();

    expect(screen.getByRole("heading", { name: EVENT_TITLE })).toBeInTheDocument();
    expect(transport.getSectionForUser).toHaveBeenCalledOnce();
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("does not invent an access loss when initially missing navigation first resolves without this section", async () => {
    navigation.data = undefined;
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });

    view.refreshAccess(accessSnapshot(false));
    await settle();

    expect(screen.getByRole("heading", { name: EVENT_TITLE })).toBeInTheDocument();
    expect(transport.getSectionForUser).toHaveBeenCalledOnce();
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("waits through temporarily absent navigation without forgetting a same-section access loss", async () => {
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });
    view.refreshAccess(undefined);
    await settle();
    expect(screen.getByRole("heading", { name: EVENT_TITLE })).toBeInTheDocument();
    expect(transport.getSectionForUser).toHaveBeenCalledOnce();
    transport.getSectionForUser.mockResolvedValueOnce(sdk(denied()));

    view.refreshAccess(accessSnapshot(false));
    await screen.findByRole("heading", { name: "Section unavailable" });
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("does not treat moving to another section as loss of the previous section's access", async () => {
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });
    const nextNavigation = accessSnapshot(true);
    nextNavigation.user!.userGroups[0].userGroup.purposeLinks =
      nextNavigation.user!.userGroups[0].userGroup.purposeLinks.filter(link => link.section.id !== OTHER_SECTION_ID);
    transport.getSectionForUser.mockResolvedValue(sdk({
      ...metadata(true), section: { ...metadata(true).section!, id: OTHER_SECTION_ID },
      content: { kind: "EVENT", status: "ready", event: {
        ...eventResult("Other server-authorized event").event!, section: { id: OTHER_SECTION_ID },
      } },
    }));

    view.changeSection(OTHER_SECTION_ID, nextNavigation);
    await screen.findByRole("heading", { name: "Other server-authorized event" });
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it("forgets the old section observation when navigating away with missing navigation", async () => {
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });
    transport.getSectionForUser.mockImplementation(async ({ sectionId }: { sectionId: string }) => sdk({
      ...metadata(true), section: { ...metadata(true).section!, id: sectionId },
      content: { kind: "EVENT", status: "ready", event: {
        ...eventResult(sectionId === OTHER_SECTION_ID ? "Other allowed event" : "Returned allowed event").event!,
        section: { id: sectionId },
      } },
    }));
    view.changeSection(OTHER_SECTION_ID, undefined);
    await screen.findByRole("heading", { name: "Other allowed event" });

    view.changeSection(SECTION_ID, accessSnapshot(false));
    await screen.findByRole("heading", { name: "Returned allowed event" });
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(3);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expectNoIrrelevantReads();
  });

  it.each(["session", "authority"] as const)("rejects an allowed recheck whose %s owner changes while it is pending", async replacement => {
    const recheck = deferred<ReturnType<typeof sdk<SectionForUserResponse>>>();
    transport.getSectionForUser.mockResolvedValueOnce(sdk(metadata())).mockReturnValueOnce(recheck.promise);
    const view = mount();
    await screen.findByRole("heading", { name: EVENT_TITLE });
    const session = captureSession();
    view.refreshAccess(accessSnapshot(false));
    await waitFor(() => expect(transport.getSectionForUser).toHaveBeenCalledTimes(2));

    act(() => {
      if (replacement === "session") {
        owner.observe("replacement-user");
        installOwner("replacement-user");
      } else beginAuthorizationUpdate(session).finish(true);
    });
    await act(async () => recheck.resolve(sdk({
      ...metadata(true), content: { kind: "EVENT", status: "ready", ...eventResult(STALE_TITLE) },
    })));

    await screen.findByRole("heading", { name: "Section unavailable" });
    expect(screen.queryByText(STALE_TITLE)).not.toBeInTheDocument();
    expect(detailRenders.mock.calls.some(([props]) => props.title === STALE_TITLE)).toBe(false);
    expect(transport.getSectionForUser).toHaveBeenCalledTimes(2);
    expect(transport.getEventForUser).toHaveBeenCalledOnce();
    expect(isSessionCurrent(session)).toBe(replacement === "authority");
    expectNoIrrelevantReads();
  });
});
