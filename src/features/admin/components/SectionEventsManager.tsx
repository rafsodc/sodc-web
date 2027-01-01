import { useSessionMutation } from "../../../shared/hooks/useSessionMutation";
import {
  captureSession,
  isSessionCurrent,
  isPrivateSessionSuspended,
} from "../../../shared/appShell/sessionLifecycle";
import { idsEqual } from "../../../shared/utils/uuid";
import { authorizationReadEpoch, privateReadsBlocked, subscribeAuthorizationUpdates } from "../../../shared/auth/authorizationUpdate";
import {
  eventAnnouncementPath,
  readEventAnnouncementFilters,
  readEventAnnouncementTarget,
} from "../utils/eventAnnouncementNavigation";
import {
  useSessionDraft,
  useDraftUnloadWarning,
} from "../../../shared/hooks/useSessionDraft";
import type { Dispatch, SetStateAction, ReactNode } from "react";
import { listSectionTicketAccessGroupsRef } from "../../../shared/query/sectionModerationMetadata";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import {
  eventManagementPath,
  eventEditorPath,
  ticketEditorPath,
  normalizedResourceId,
  sectionManagementPath,
  readEventManagementTask,
  type EventManagementTask,
} from "../../../shared/navigation/sectionRoutes";
import { emptyEventAttendeeTicketFilters } from "../utils/bookingApprovalsAdmin";
import type { EventAttendeeTicketFilters } from "../utils/bookingApprovalsAdmin";
import TicketAttendanceDialog from "./TicketAttendanceDialog";
import AddUserTicketDialog from "./AddUserTicketDialog";
import type { EventAttendeeTicketRow } from "../utils/bookingApprovalsAdmin";
import { isCancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import { guestCall, type GuestList } from "../../guests/api";
import { organiserGuestTicketRows } from "../../guests/reporting";
import OrganiserGuestsManager from "../../guests/OrganiserGuestsManager";
import EventWorkspaceShell from "./EventWorkspaceShell";
import EventOverview from "./EventOverview";
import { getEventWorkspaceSummary } from "../utils/eventWorkspaceSummary";
import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { Alert, Box, Button, CircularProgress, Typography } from "@mui/material";
import { invalidateMyBookings } from "../../../shared/query/invalidation";
import { removeSectionEventSummaries } from "../../../shared/query/sectionEventSummaryCache";
import { assertEventDeleteCurrent, captureEventDeleteCacheWrite, retireDeletedEventDetail } from "../../../shared/query/eventDeleteCache";
import {
  applyCommittedEventSave,
  assertCanonicalCommittedEvent,
  captureEventSaveCacheWrite,
  retireCommittedEventSave,
  type CanonicalCommittedEvent,
} from "../../../shared/query/eventSaveCache";
import {
  applyCommittedTicketSave,
  assertCanonicalCommittedTicket,
  assertCanonicalCommittedTicketResponse,
  captureTicketSaveCacheWrite,
  retireTicketSaveDependencies,
  retireCommittedTicketSave,
  type CanonicalCommittedTicket,
} from "../../../shared/query/ticketSaveCache";
import {
  DataConnectReadSupersededError,
  refreshDataConnectQuery,
  SERVER_ONLY_QUERY_OPTIONS,
} from "../../../shared/query/authoritativeDataConnect";
import { auth, dataConnect } from "../../../config/firebase";
import {
  executeDataConnectMutation,
  executeDataConnectQuery,
} from "../../../shared/query/dataConnectExecution";
import {
  getSectionMemberNamesByIds,
  reviewBookingRevision,
} from "../../../shared/utils/firebaseFunctions";
import {
  useGetEventsForSection,
  useGetEventById,
  useListBookingPaymentAdjustmentsForAdmin,
  useListEventBookingsForAdmin,
  useListTicketOrdersForAdmin,
} from "../../../shared/query/authoritativeHooks";
import {
  getEventsForSectionRef,
  getEventByIdRef,
  listEventBookingsForAdminRef,
  listTicketOrdersForAdminRef,
  listBookingPaymentAdjustmentsForAdminRef,
  createEventRef,
  updateEventRef,
  deleteEventRef,
  createTicketTypeRef,
  updateTicketTypeRef,
  deleteTicketTypeRef,
  TicketAudience,
  BookingApprovalStatus,
} from "@dataconnect/generated";
import type { UUIDString } from "@dataconnect/generated";
import type {
  EventBookingAdminRow,
  EventRow,
  BookingPaymentAdjustmentAdminRow,
  TicketOrderAdminRow,
  TicketTypeRow,
} from "./sectionEventsManagerTypes";
import { toDatetimeLocal, validateEventDateTimes } from "../utils/eventDatetime";
import {
  activeEventTicketRows,
  currentActiveBookings,
  pendingBookingRevisions,
} from "../utils/bookingApprovalsAdmin";
import {
  EventDialogSurface,
  EventListSurface,
  TicketAdminSurface,
  TicketTypeDialogSurface,
} from "./SectionEventsManagerSurfaces";
import EventCommunicationsPanel from "./EventCommunicationsPanel";
import DeferredPanel from "../../../shared/components/DeferredPanel";
import SnackbarAlert from "../../../shared/components/SnackbarAlert";
import ConfirmationDialog from "../../../shared/components/ConfirmationDialog";
import { useSnackbar } from "../../../shared/hooks/useSnackbar";
import "../../../shared/components/PageContainer.css";
import { reportError, toAdminUserFacingError } from "../../../shared/errors";

/** Async callbacks belong to the exact mounted URL activation, even on A→B→A. */
function useCurrentView(scope: string) {
  const { lifecycle, uid, generation } = captureSession();
  const activation = useMemo(
    () => ({ scope, session: { lifecycle, uid, generation } }),
    [scope, lifecycle, uid, generation],
  );
  const current = useRef<typeof activation | null>(null);
  useLayoutEffect(() => {
    current.current = activation;
    return () => {
      if (current.current === activation) current.current = null;
    };
  }, [activation]);
  return useCallback(
    () =>
      current.current === activation &&
      isSessionCurrent(activation.session) &&
      !isPrivateSessionSuspended(activation.session),
    [activation],
  );
}

type FieldSetters<T> = { [K in keyof T]: Dispatch<SetStateAction<T[K]>> };
function useFormDraft<T extends object>(key: string, initial: T, edited?: (previous: T, next: T) => T) {
  const [value, updateStored, discard] = useSessionDraft(key, initial);
  const latest = useRef(value);
  latest.current = value;
  const update = useCallback((action: SetStateAction<T>) => updateStored(previous => {
    const next = typeof action === "function" ? (action as (value: T) => T)(previous) : action;
    latest.current = next;
    return next;
  }), [updateStored]);
  const setters = useMemo(
    () =>
      Object.fromEntries(
        Object.keys(initial).map((field) => [
          field,
          (action: SetStateAction<unknown>) =>
            update((previous) => {
              const k = field as keyof T;
              const next = {
                ...previous,
                [k]:
                  typeof action === "function"
                    ? (action as (value: T[keyof T]) => T[keyof T])(previous[k])
                    : action,
              };
              return edited ? edited(previous, next) : next;
            }),
        ]),
      ) as FieldSetters<T>,
    [initial, update, edited],
  );
  return [value, setters, update, discard, latest] as const;
}
const INITIAL_EVENT_FORM = {
  initialized: false,
  baseline: "",
  revision: 0,
  createId: null as string | null,
  committedEvent: null as EventRow | null,
  lastSavedRevision: null as number | null,
  submission: null as { revision: number; snapshot: string; eventId: string; created: boolean } | null,
  title: "",
  location: "",
  guestOfHonour: "",
  sponsors: "",
  details: "",
  startDateTime: "",
  endDateTime: "",
  bookingStartDateTime: "",
  bookingEndDateTime: "",
  maxGuestsStr: "",
};
type EventForm = typeof INITIAL_EVENT_FORM;
interface EventSaveReceipt {
  receipt: object;
  cacheWrite: ReturnType<typeof captureEventSaveCacheWrite>;
  event: CanonicalCommittedEvent;
  submittedRevision: number;
  submittedSnapshot: string;
  created: boolean;
}
const editedEventForm = (previous: EventForm, next: EventForm): EventForm => ({ ...next, revision: previous.revision + 1 });
function eventFields(event: EventRow) {
  return {
    title: event.title,
    location: event.location ?? "",
    guestOfHonour: event.guestOfHonour ?? "",
    sponsors: event.sponsors ?? "",
    details: event.details ?? "",
    startDateTime: toDatetimeLocal(event.startDateTime),
    endDateTime: toDatetimeLocal(event.endDateTime),
    bookingStartDateTime: toDatetimeLocal(event.bookingStartDateTime),
    bookingEndDateTime: toDatetimeLocal(event.bookingEndDateTime),
    maxGuestsStr: String(event.maxGuestsWithoutModeratorApproval ?? ""),
  };
}
const INITIAL_TICKET_FORM = {
  initialized: false,
  baseline: "",
  revision: 0,
  createId: null as string | null,
  committedTicket: null as TicketTypeRow | null,
  lastSavedRevision: null as number | null,
  submission: null as { revision: number; snapshot: string; ticketTypeId: string; created: boolean } | null,
  ttTitle: "",
  ttDescription: "",
  ttPrice: "0",
  ttSortOrder: "0",
  ttAccessGroup: null as { id: string; name: string } | null,
  ttAudience: TicketAudience.MEMBER,
  ttIncludesDinner: false,
  ttIncludesSymposium: false,
};
type TicketForm = typeof INITIAL_TICKET_FORM;
interface TicketSaveReceipt {
  receipt: object;
  cacheWrite: ReturnType<typeof captureTicketSaveCacheWrite>;
  ticket: CanonicalCommittedTicket;
  event: CanonicalCommittedEvent;
  submittedRevision: number;
  submittedSnapshot: string;
  created: boolean;
}
interface SavedChangeNotice {
  isCurrent: () => boolean;
  refreshing: boolean;
  failed: boolean;
}
const editedTicketForm = (previous: TicketForm, next: TicketForm): TicketForm => ({ ...next, revision: previous.revision + 1 });
function ticketFields(ticket: TicketTypeRow) {
  return {
    ttTitle: ticket.title,
    ttDescription: ticket.description ?? "",
    ttPrice: String(ticket.price),
    ttSortOrder: String(ticket.sortOrder),
    ttAccessGroup: { id: ticket.userGroup.id, name: ticket.userGroup.name },
    ttAudience: ticket.audience,
    ttIncludesDinner: ticket.includesDinner,
    ttIncludesSymposium: ticket.includesSymposium,
  };
}
function formSnapshot(form: object) {
  const {
    initialized: _initialized,
    baseline: _baseline,
    revision: _revision,
    createId: _createId,
    committedEvent: _committedEvent,
    committedTicket: _committedTicket,
    lastSavedRevision: _lastSavedRevision,
    submission: _submission,
    ...fields
  } = form as Record<string, unknown>;
  void _initialized;
  void _baseline;
  void _revision;
  void _createId;
  void _committedEvent;
  void _committedTicket;
  void _lastSavedRevision;
  void _submission;
  return JSON.stringify(fields);
}

interface TicketEditRequest {
  requestId: number;
  row: EventAttendeeTicketRow;
  action: "edit" | "delete" | "restore";
  opener: HTMLElement | null;
  fromPicker: boolean;
  isCurrent: () => boolean;
}

type DeleteTarget =
  | { kind: "event"; item: EventRow }
  | { kind: "ticketType"; item: Pick<TicketTypeRow, "id" | "title"> };

interface SectionEventsManagerProps {
  sectionId: string;
  sectionName: string;
  initialEventId?: string | null;
  onBack: () => void;
  routeControlled?: boolean;
}

export default function SectionEventsManager({
  sectionId,
  sectionName,
  initialEventId,
  onBack,
  routeControlled = false,
}: SectionEventsManagerProps) {
  const routeLocation = useLocation();
  const navigate = useNavigate();
  const routeTask = readEventManagementTask(routeLocation.search);
  const task = new URLSearchParams(routeLocation.search).get("edit") === "event" ? "details" : routeTask;
  const needsBookings = !routeControlled || ["overview", "attendees", "removed", "approvals", "activity", "payments"].includes(task);
  const needsGuests = !routeControlled || ["overview", "attendees", "guests", "payments"].includes(task);
  const needsPaymentHistory = !routeControlled || task === "payments";
  const needsSeatingNames = !routeControlled || ["attendees", "removed", "approvals"].includes(task);
  const [openedGuestEventId, setOpenedGuestEventId] = useState<string | null>(null);
  useEffect(() => {
    if (task === "guests" && initialEventId) setOpenedGuestEventId(initialEventId);
  }, [task, initialEventId]);
  const isCurrentEvent = useCurrentView(`${sectionId}:${initialEventId ?? "list"}`);
  const isCurrentView = useCurrentView(
    `${sectionId}:${initialEventId ?? "list"}:${routeLocation.pathname}${routeLocation.search}`,
  );
  const queryClient = useQueryClient();
  const authorityEpoch = useSyncExternalStore(subscribeAuthorizationUpdates, authorizationReadEpoch);
  const [savedChange, setSavedChange] = useState<SavedChangeNotice | null>(null);
  const savedChangeOwner = useRef<SavedChangeNotice | null>(null);
  useEffect(() => {
    savedChangeOwner.current = null;
    setSavedChange(null);
  }, [isCurrentEvent, authorityEpoch]);
  const [refreshFailure, setRefreshFailure] = useState<{
    message: string;
    savedMessage: string;
    confirmedMessage?: string;
    retry: () => Promise<unknown>;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [ticketEdit, setTicketEdit] = useState<TicketEditRequest | null>(null);
  const ticketEditOwner = useRef<TicketEditRequest | null>(null);
  const ticketEditSequence = useRef(0);
  const confirmedAttendanceId = useRef<number | null>(null);
  const attendeeFocusTarget = useRef<HTMLElement>(null);
  const bindAttendeeFocusTarget = useCallback((node: HTMLElement | null) => {
    attendeeFocusTarget.current = node;
  }, []);
  const openTicketEdit = (row: EventAttendeeTicketRow, action: TicketEditRequest["action"], returnTo?: HTMLElement | null) => {
    const request = {
      requestId: ++ticketEditSequence.current,
      row,
      action,
      fromPicker: returnTo !== undefined,
      opener: returnTo !== undefined ? returnTo : document.activeElement instanceof HTMLElement ? document.activeElement : null,
      isCurrent: isCurrentView,
    };
    ticketEditOwner.current = request;
    setTicketEdit(request);
  };
  const retireTicketEdit = (request: TicketEditRequest) => {
    if (!isCurrentEvent() || ticketEditOwner.current !== request) return false;
    ticketEditOwner.current = null;
    setTicketEdit(current => current === request ? null : current);
    return true;
  };
  const restoreTicketEditFocus = (request: TicketEditRequest, root: HTMLDivElement | null) => {
    // After success, Enter must not act on an obsolete row. The picker's
    // original Add ticket opener is independent of the submitted version.
    const useHeading = confirmedAttendanceId.current === request.requestId && !request.fromPicker;
    const target = useHeading ? attendeeFocusTarget.current : request.opener;
    if (ticketEditSequence.current !== request.requestId || ticketEditOwner.current !== null ||
      !request.isCurrent() || !target?.isConnected || target.matches(":disabled")) return;
    const doc = target.ownerDocument;
    const active = doc.activeElement;
    if (active !== doc.body && active !== doc.documentElement && (!active || !root?.contains(active))) return;
    for (let element: HTMLElement | null = target; element; element = element.parentElement) {
      const style = doc.defaultView?.getComputedStyle(element);
      if (element.hidden || element.hasAttribute("inert") || element.getAttribute("aria-hidden") === "true" ||
        style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse") return;
    }
    target.focus({ preventScroll: !useHeading });
  };
  const [addingUserTicket, setAddingUserTicket] = useState(false);
  const addUserOpener = useRef<HTMLElement | null>(null);
  const {
    data: eventsData,
    isLoading: loadingEvents,
    isError: errorEvents,
    error: eventsQueryError,
  } = useGetEventsForSection(dataConnect, {
    sectionId: sectionId as UUIDString,
  });
  const [localEventDialogOpen, setLocalEventDialogOpen] = useState(false);
  const [localEditingEvent, setEditingEvent] = useState<EventRow | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSubmitting(false);
    setSubmittingTicketType(false);
    setRefreshing(false);
    setError(null);
    setWriteReview(null);
  }, [routeLocation.pathname, routeLocation.search]);
  const { snackbar, showSuccess, close: closeSnackbar } = useSnackbar();
  const [deletingEventId, setDeletingEventId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteConfirmationOpen, setDeleteConfirmationOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletionInFlight = useRef(false);
  const deletionFocus = useRef<{
    request: DeleteTarget;
    opener: HTMLElement | null;
    isCurrent: () => boolean;
  } | null>(null);

  // Ticket types: which event we're managing ticket types for
  const [localEventId, setLocalEventId] = useState<string | null>(
    initialEventId ?? null,
  );
  const ticketTypesEventId = routeControlled
    ? (initialEventId ?? null)
    : localEventId;
  const setTicketTypesEventId = (id: string | null) =>
    routeControlled
      ? navigate(
          id
            ? eventManagementPath(sectionId, id)
            : sectionManagementPath(sectionId, "events"),
        )
      : setLocalEventId(id);
  const selectedEventIsKnown =
    !!ticketTypesEventId &&
    idsEqual(eventsData?.section?.id, sectionId) &&
    !!eventsData?.section?.events.some((event) =>
      idsEqual(event.id, ticketTypesEventId),
    );
  const {
    data: eventDetailData,
    isLoading: loadingEventDetail,
    isError: eventDetailFailed,
    error: eventDetailError,
  } = useGetEventById(
    dataConnect,
    {
      // Compact API UUIDs and differently cased URLs must share the same
      // detail key, including explicit event and ticket recovery reads below.
      id: normalizedResourceId(ticketTypesEventId ??
        "00000000-0000-0000-0000-000000000000") as UUIDString,
    },
    {
      enabled:
        !!ticketTypesEventId && (!routeControlled || selectedEventIsKnown),
    },
  );
  const [localTicketTypeDialogOpen, setLocalTicketTypeDialogOpen] =
    useState(false);
  const [localEditingTicketType, setEditingTicketType] =
    useState<TicketTypeRow | null>(null);
  const searchParams = new URLSearchParams(routeLocation.search);
  const editSelector = searchParams.get("edit");
  const ticketSelector = searchParams.get("ticket");
  const eventDialogOpen = routeControlled
    ? editSelector === "new-event" ||
      ((editSelector === "event" || task === "details") && !!ticketTypesEventId)
    : localEventDialogOpen;
  const ticketTypeDialogOpen = routeControlled
    ? !!ticketSelector && !!ticketTypesEventId
    : localTicketTypeDialogOpen;
  const editingEvent = routeControlled
    ? editSelector === "event" || (task === "details" && !!ticketTypesEventId)
      ? (eventDetailData?.event ?? null)
      : null
    : localEditingEvent;
  const editingTicketType = routeControlled
    ? (eventDetailData?.event?.ticketTypes.find((ticket) =>
        idsEqual(ticket.id, ticketSelector),
      ) ?? null)
    : localEditingTicketType;
  const changeEditor = (name?: "edit" | "ticket", value?: string) => {
    const next = new URLSearchParams(routeLocation.search);
    next.delete("edit");
    next.delete("ticket");
    if (name && value) next.set(name, value);
    navigate({
      pathname: routeLocation.pathname,
      search: next.toString() ? `?${next}` : "",
    });
  };
  const setEventDialogOpen = (open: boolean) =>
    routeControlled && !open && ticketTypesEventId && task === "details"
      ? navigate(eventManagementPath(sectionId, ticketTypesEventId))
      : routeControlled
      ? changeEditor(
          open ? "edit" : undefined,
          open ? (ticketTypesEventId ? "event" : "new-event") : undefined,
        )
      : setLocalEventDialogOpen(open);
  const setTicketTypeDialogOpen = (open: boolean) =>
    routeControlled
      ? changeEditor(
          open ? "ticket" : undefined,
          open ? (editingTicketType?.id ?? "new") : undefined,
        )
      : setLocalTicketTypeDialogOpen(open);
  const [eventForm, eventSetters, updateEventForm, discardEventDraft, latestEventForm] =
    useFormDraft(
      `section-event:${normalizedResourceId(sectionId)}:${normalizedResourceId(editingEvent?.id ?? initialEventId ?? "new")}`,
      INITIAL_EVENT_FORM,
      editedEventForm,
    );
  const eventWrite = useSessionMutation<EventSaveReceipt>(
    `event-write:${normalizedResourceId(sectionId)}:${normalizedResourceId(editingEvent?.id ?? initialEventId ?? "new")}`,
  );
  const submittedDraftIsConfirmed = eventWrite.status === "success" && !!eventWrite.result &&
    formSnapshot(eventForm) === eventWrite.result.submittedSnapshot;
  const eventDraftDirty = eventForm.initialized && formSnapshot(eventForm) !== eventForm.baseline && !submittedDraftIsConfirmed;
  const eventEditorVisible = eventDialogOpen && (!routeControlled || task !== "details" ||
    (!!eventDetailData?.event && eventForm.initialized &&
      (!eventDetailFailed || Boolean(savedChange?.isCurrent()))));
  const ticketWrite = useSessionMutation<TicketSaveReceipt>(
    `ticket-write:${normalizedResourceId(sectionId)}:${normalizedResourceId(ticketTypesEventId ?? "none")}:${normalizedResourceId(routeControlled ? (ticketSelector ?? "new") : (editingTicketType?.id ?? "new"))}`,
  );
  const [writeReview, setWriteReview] = useState<{
    kind: "event" | "ticket";
    titles: string[];
    receipt: object;
    isCurrent: () => boolean;
    eventId?: string;
    eventFound?: boolean;
    ticketTypeId?: string;
    ticketFound?: boolean;
    ticketRecord?: TicketTypeRow;
    created?: boolean;
  } | null>(null);
  const activeWriteReview = writeReview?.isCurrent === isCurrentView && writeReview.isCurrent() &&
    (writeReview.kind === "event" ? eventWrite : ticketWrite).receipt === writeReview.receipt
    ? writeReview : null;
  const {
    title,
    location,
    guestOfHonour,
    sponsors,
    details,
    startDateTime,
    endDateTime,
    bookingStartDateTime,
    bookingEndDateTime,
    maxGuestsStr,
  } = eventForm;
  const {
    title: setTitle,
    location: setLocation,
    guestOfHonour: setGuestOfHonour,
    sponsors: setSponsors,
    details: setDetails,
    startDateTime: setStartDateTime,
    endDateTime: setEndDateTime,
    bookingStartDateTime: setBookingStartDateTime,
    bookingEndDateTime: setBookingEndDateTime,
    maxGuestsStr: setMaxGuestsStr,
  } = eventSetters;
  const [ticketForm, ticketSetters, updateTicketForm, discardTicketDraft, latestTicketForm] =
    useFormDraft(
      `section-ticket:${normalizedResourceId(sectionId)}:${normalizedResourceId(ticketTypesEventId ?? "none")}:${normalizedResourceId(routeControlled ? (ticketSelector ?? "new") : (editingTicketType?.id ?? "new"))}`,
      INITIAL_TICKET_FORM,
      editedTicketForm,
    );
  const submittedTicketDraftIsConfirmed = ticketWrite.status === "success" && !!ticketWrite.result &&
    formSnapshot(ticketForm) === ticketWrite.result.submittedSnapshot;
  const ticketDraftDirty = ticketForm.initialized && formSnapshot(ticketForm) !== ticketForm.baseline && !submittedTicketDraftIsConfirmed;
  const {
    ttTitle,
    ttDescription,
    ttPrice,
    ttSortOrder,
    ttAccessGroup,
    ttAudience,
    ttIncludesDinner,
    ttIncludesSymposium,
  } = ticketForm;
  const {
    ttTitle: setTtTitle,
    ttDescription: setTtDescription,
    ttPrice: setTtPrice,
    ttSortOrder: setTtSortOrder,
    ttAccessGroup: setTtAccessGroup,
    ttAudience: setTtAudience,
    ttIncludesDinner: setTtIncludesDinner,
    ttIncludesSymposium: setTtIncludesSymposium,
  } = ticketSetters;
  useDraftUnloadWarning(
    (eventDialogOpen && eventDraftDirty) ||
      (ticketTypeDialogOpen && ticketDraftDirty),
  );
  const [allUserGroups, setAllUserGroups] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const [loadingUserGroups, setLoadingUserGroups] = useState(false);
  const [submittingTicketType, setSubmittingTicketType] = useState(false);
  const [deletingTicketTypeId, setDeletingTicketTypeId] = useState<
    string | null
  >(null);
  const [localApprovalFilter, setLocalApprovalFilter] = useState<
    "ALL" | "PENDING" | "APPROVED" | "REJECTED"
  >("PENDING");
  const rawApprovalFilter = searchParams.get("approval");
  const approvalStatusFilter = routeControlled
    ? ["ALL", "APPROVED", "REJECTED"].includes(rawApprovalFilter ?? "")
      ? (rawApprovalFilter as "ALL" | "APPROVED" | "REJECTED")
      : "PENDING"
    : localApprovalFilter;
  const setApprovalStatusFilter = (
    value: "ALL" | "PENDING" | "APPROVED" | "REJECTED",
  ) => {
    if (!routeControlled) {
      setLocalApprovalFilter(value);
      return;
    }
    const next = new URLSearchParams(routeLocation.search);
    next.set("approval", value);
    navigate({ pathname: routeLocation.pathname, search: `?${next}` });
  };
  const [reviewingBookingId, setReviewingBookingId] = useState<string | null>(
    null,
  );
  const bookingReviewRequest = useRef<object | null>(null);
  useEffect(() => {
    bookingReviewRequest.current = null;
    setReviewingBookingId(null);
  }, [isCurrentEvent]);
  const [savedReviewDecisions, setSavedReviewDecisions] = useSessionDraft<Record<string, number>>(
    `event-review-decisions:${normalizedResourceId(sectionId)}:${normalizedResourceId(ticketTypesEventId ?? "none")}`, {},
  );
  const [eventAnnouncement, setEventAnnouncement] = useState<
    | {
        eventId: string;
        eventTitle?: string;
        filters: EventAttendeeTicketFilters;
        recipientTarget?: "BOOKERS";
      }
    | undefined
  >();
  const [sendingAnnouncement, setSendingAnnouncement] = useState(false);
  const [moderatorNoteDraft, setModeratorNoteDraft] = useSessionDraft<
    Record<string, string>
  >(
    `event-notes:${normalizedResourceId(sectionId)}:${normalizedResourceId(ticketTypesEventId ?? "none")}`,
    {},
  );
  const {
    data: eventBookingsData,
    isLoading: loadingEventBookings,
    isError: eventBookingsFailed,
    error: eventBookingsError,
  } = useListEventBookingsForAdmin(
    dataConnect,
    {
      eventId: (ticketTypesEventId ??
        "00000000-0000-0000-0000-000000000000") as UUIDString,
    },
    {
      enabled:
        !!ticketTypesEventId && (!routeControlled || selectedEventIsKnown) && needsBookings,
    },
  );
  const {
    data: ticketOrdersData,
    isLoading: loadingTicketOrders,
    isError: ticketOrdersFailed,
    error: ticketOrdersError,
  } = useListTicketOrdersForAdmin(
    dataConnect,
    {
      eventId: (ticketTypesEventId ??
        "00000000-0000-0000-0000-000000000000") as UUIDString,
    },
    {
      enabled:
        !!ticketTypesEventId && (!routeControlled || selectedEventIsKnown) && needsPaymentHistory,
    },
  );
  const seatingPreferenceUserIds = useMemo(
    () =>
      Array.from(
        new Set(
          (task === "approvals" ? (eventBookingsData?.event?.bookings ?? []) : currentActiveBookings(
            eventBookingsData?.event?.bookings ?? [],
          )).flatMap((booking) => [
            ...(booking.sitNextToUserIds ?? []),
            ...booking.lines.flatMap(
              (line) => line.bookingPlace?.attendanceSitNextToUserIds ?? [],
            ),
          ]),
        ),
      ),
    [eventBookingsData, task],
  );
  const { data: seatingPreferenceUsersData } = useQuery({
    queryKey: [
      "section-member-names",
      sectionId,
      seatingPreferenceUserIds,
      auth.currentUser?.uid,
    ],
    queryFn: async () => {
      const chunks: string[][] = [];
      for (
        let offset = 0;
        offset < seatingPreferenceUserIds.length;
        offset += 100
      )
        chunks.push(seatingPreferenceUserIds.slice(offset, offset + 100));
      const results = await Promise.all(
        chunks.map((ids) => getSectionMemberNamesByIds(sectionId, ids)),
      );
      return { users: results.flatMap((result) => result.users) };
    },
    enabled:
      !!ticketTypesEventId &&
      (!routeControlled || selectedEventIsKnown) &&
      seatingPreferenceUserIds.length > 0 && needsSeatingNames,
  });
  const {
    data: paymentAdjustmentsData,
    isLoading: loadingPaymentAdjustments,
    isError: paymentAdjustmentsFailed,
    error: paymentAdjustmentsError,
  } = useListBookingPaymentAdjustmentsForAdmin(
    dataConnect,
    {
      eventId: (ticketTypesEventId ??
        "00000000-0000-0000-0000-000000000000") as UUIDString,
    },
    {
      enabled:
        !!ticketTypesEventId && (!routeControlled || selectedEventIsKnown) && needsPaymentHistory,
    },
  );

  const refetchEvents = () =>
    refreshDataConnectQuery(
      queryClient,
      getEventsForSectionRef(dataConnect, { sectionId }),
    );
  const refetchEventDetail = () =>
    ticketTypesEventId
      ? refreshDataConnectQuery(
          queryClient,
          getEventByIdRef(dataConnect, { id: normalizedResourceId(ticketTypesEventId) }),
        )
      : Promise.resolve();
  const offerSavedChangeRefresh = ({ session, epoch }: Pick<EventSaveReceipt["cacheWrite"], "session" | "epoch">) => {
    const isCurrent = () => isCurrentEvent() && isSessionCurrent(session) &&
      authorizationReadEpoch() === epoch && !privateReadsBlocked(session);
    if (!isCurrent()) return;
    const notice = { isCurrent, refreshing: false, failed: false };
    savedChangeOwner.current = notice;
    setSavedChange(notice);
  };
  const refreshDepartedSave = async (notice: SavedChangeNotice) => {
    if (savedChangeOwner.current !== notice || notice.refreshing || !notice.isCurrent()) return;
    const pending = { ...notice, refreshing: true };
    savedChangeOwner.current = pending;
    setSavedChange(pending);
    try {
      // These two projections are already observed by the workspace. Do not
      // acknowledge another editor's receipt or fetch deferred task panels.
      const readIfCurrent = (read: () => Promise<unknown>) =>
        savedChangeOwner.current === pending && pending.isCurrent() ? read() : Promise.resolve();
      await Promise.all([readIfCurrent(refetchEvents), readIfCurrent(refetchEventDetail)]);
      if (savedChangeOwner.current !== pending || !pending.isCurrent()) return;
      savedChangeOwner.current = null;
      setSavedChange(null);
    } catch (caught) {
      if (savedChangeOwner.current !== pending || !pending.isCurrent()) return;
      // Retirement of another confirmed save can supersede these reads before
      // its replacement notice is offered. Keep Refresh available without
      // reporting that expected hand-off as a failed server read.
      const superseded = caught instanceof DataConnectReadSupersededError || isCancelledError(caught);
      if (!superseded) reportError("admin.events.saved-change-refresh", caught, { sectionId, eventId: ticketTypesEventId });
      const next = { ...pending, refreshing: false, failed: !superseded };
      savedChangeOwner.current = next;
      setSavedChange(next);
    }
  };
  const savedChangeNotice = savedChange?.isCurrent() && (
    <Alert severity={savedChange.failed ? "warning" : "info"} sx={{ mb: 2 }} action={
      <Button disabled={savedChange.refreshing} onClick={() => void refreshDepartedSave(savedChange)}>
        {savedChange.refreshing ? "Refreshing saved change…" : savedChange.failed ? "Retry saved change refresh" : "Refresh saved change"}
      </Button>
    }>
      {savedChange.failed
        ? "Your change is saved. The latest event data could not be loaded. Retry the refresh; your current edits will be kept."
        : "Your change was saved after you changed tasks. Refresh the saved event data; your current edits will be kept."}
    </Alert>
  );
  const refetchEventBookings = () =>
    ticketTypesEventId
      ? refreshDataConnectQuery(
          queryClient,
          listEventBookingsForAdminRef(dataConnect, {
            eventId: ticketTypesEventId,
          }),
        )
      : Promise.resolve();
  const refetchTicketOrders = () =>
    ticketTypesEventId
      ? refreshDataConnectQuery(
          queryClient,
          listTicketOrdersForAdminRef(dataConnect, {
            eventId: ticketTypesEventId,
          }),
        )
      : Promise.resolve();
  const refetchPaymentAdjustments = () =>
    ticketTypesEventId
      ? refreshDataConnectQuery(
          queryClient,
          listBookingPaymentAdjustmentsForAdminRef(dataConnect, {
            eventId: ticketTypesEventId,
          }),
        )
      : Promise.resolve();
  const refreshEventAdministration = () =>
    Promise.all([
      refetchEvents(),
      refetchEventDetail(),
      refetchEventBookings(),
      refetchTicketOrders(),
      refetchPaymentAdjustments(),
      guestReport.refetch({ throwOnError: true }),
      queryClient.invalidateQueries(
        { queryKey: ["eventAttendees", ticketTypesEventId] },
        { throwOnError: true },
      ),
      invalidateMyBookings(queryClient),
    ]);
  const refreshSavedChange = async (
    message: string,
    read: () => Promise<unknown>,
    confirmedMessage = message,
  ) => {
    if (isCurrentView()) setRefreshing(true);
    try {
      await read();
      if (!isCurrentView()) return;
      setRefreshFailure(null);
      showSuccess(message);
      return true;
    } catch (caught) {
      if (!isCurrentView()) return;
      reportError("admin.events.refresh-after-save", caught, {
        sectionId,
        eventId: ticketTypesEventId,
      });
      setRefreshFailure({
        message: `${confirmedMessage}. The latest event data could not be loaded. Retry the refresh; the change is already saved.`,
        savedMessage: message,
        confirmedMessage,
        retry: read,
      });
      return false;
    } finally {
      if (isCurrentView()) setRefreshing(false);
    }
  };
  const refreshWarning = refreshFailure && (
    <Alert
      severity="warning"
      action={
        <Button
          disabled={refreshing}
          onClick={() =>
            void refreshSavedChange(
              refreshFailure.savedMessage,
              refreshFailure.retry,
              refreshFailure.confirmedMessage,
            )
          }
        >
          Retry refresh
        </Button>
      }
    >
      {refreshFailure.message}
    </Alert>
  );

  useEffect(() => {
    if (!errorEvents) return;
    reportError("admin.events.list", eventsQueryError, { sectionId });
  }, [errorEvents, eventsQueryError, sectionId]);

  useEffect(() => {
    const failures = [
      {
        // The saved-change notice owns this read failure and its retry. Do not
        // leave a second, stale editor error after that recovery succeeds.
        failed: eventDetailFailed && !savedChange?.isCurrent(),
        error: eventDetailError,
        operation: "detail",
        context: "events" as const,
      },
      {
        failed: eventBookingsFailed && needsBookings,
        error: eventBookingsError,
        operation: "bookings",
        context: "tickets" as const,
      },
      {
        failed: ticketOrdersFailed && needsPaymentHistory,
        error: ticketOrdersError,
        operation: "orders",
        context: "tickets" as const,
      },
      {
        failed: paymentAdjustmentsFailed && needsPaymentHistory,
        error: paymentAdjustmentsError,
        operation: "adjustments",
        context: "payment-reconciliation" as const,
      },
    ].filter((failure) => failure.failed);

    if (failures.length === 0) return;

    for (const failure of failures) {
      reportError(`admin.events.${failure.operation}`, failure.error, {
        sectionId,
        eventId: ticketTypesEventId,
      });
    }
    setError(
      toAdminUserFacingError(failures[0].error, failures[0].context).message,
    );
  }, [
    needsBookings,
    needsPaymentHistory,
    eventBookingsError,
    eventBookingsFailed,
    eventDetailError,
    eventDetailFailed,
    savedChange,
    paymentAdjustmentsError,
    paymentAdjustmentsFailed,
    sectionId,
    ticketOrdersError,
    ticketOrdersFailed,
    ticketTypesEventId,
  ]);

  const fetchUserGroups = useCallback(async () => {
    setLoadingUserGroups(true);
    try {
      const ref = listSectionTicketAccessGroupsRef(dataConnect, { sectionId });
      const result = await executeDataConnectQuery(
        ref,
        SERVER_ONLY_QUERY_OPTIONS,
      );
      if (!isCurrentView()) return;
      setAllUserGroups(
        (result.data?.userGroups ?? []).map((ug) => ({
          id: ug.id,
          name: ug.name,
        })),
      );
    } catch (caught) {
      if (!isCurrentView()) return;
      reportError("admin.events.user-groups", caught, { sectionId });
      setAllUserGroups([]);
    } finally {
      if (isCurrentView()) setLoadingUserGroups(false);
    }
  }, [sectionId, isCurrentView]);

  const finishEventSave = (saved: EventRow, submittedRevision: number, submittedSnapshot: string) => {
    setError(null);
    setRefreshFailure(null);
    const latest = latestEventForm.current;
    if (latest.revision === submittedRevision && formSnapshot(latest) === submittedSnapshot) {
      discardEventDraft();
      setEventDialogOpen(false);
    } else {
      // Inputs remain editable during a save. Only the submitted revision was
      // committed; preserve newer fields, including edits on a newly created event.
      updateEventForm(previous => ({ ...previous, baseline: formSnapshot(eventFields(saved)),
        committedEvent: saved, lastSavedRevision: submittedRevision, submission: null }));
    }
  };
  const finishTicketSave = (saved: TicketTypeRow, submittedRevision: number, submittedSnapshot: string) => {
    setError(null);
    setRefreshFailure(null);
    const latest = latestTicketForm.current;
    if (latest.revision === submittedRevision && formSnapshot(latest) === submittedSnapshot) {
      discardTicketDraft();
      setTicketTypeDialogOpen(false);
    } else {
      updateTicketForm(previous => ({ ...previous, baseline: formSnapshot(ticketFields(saved)),
        committedTicket: saved, lastSavedRevision: submittedRevision, submission: null }));
    }
  };
  const refetchSavedEvent = async (eventId: string): Promise<EventRow> => {
    const data = await refreshDataConnectQuery(queryClient, getEventByIdRef(dataConnect, { id: normalizedResourceId(eventId) }));
    const saved = data.event;
    if (!saved || !idsEqual(saved.id, eventId) || !idsEqual(saved.section.id, sectionId)) {
      throw new Error("The saved event could not be verified in this section.");
    }
    return saved;
  };
  const refetchSavedTicket = async (ticketTypeId: string): Promise<TicketTypeRow> => {
    const data = await refetchEventDetail();
    const event = data?.event;
    const saved = event?.ticketTypes.find(ticket => idsEqual(ticket.id, ticketTypeId));
    if (!event || !ticketTypesEventId || !idsEqual(event.id, ticketTypesEventId) ||
      !idsEqual(event.section.id, sectionId) || !saved) {
      throw new Error("The saved ticket type could not be verified in this event.");
    }
    return saved;
  };
  const reconcileWrite = async (kind: "event" | "ticket") => {
    if (kind === "event") {
      const result = eventWrite.result;
      if (eventWrite.status !== "success" || !result) return;
      let saved: EventRow | undefined;
      // A receipt retained across navigation may predate newer remote changes.
      // Reconcile it with fresh server reads instead of reinstalling its snapshot.
      const refreshed = await refreshSavedChange("Saved change loaded", async () => {
        const [, detail] = await Promise.all([refetchEvents(), refetchSavedEvent(result.event.id)]);
        saved = detail;
        if (isCurrentView()) setError(null);
      }, "The event is already saved");
      if (!refreshed || !isCurrentView() || !saved || !eventWrite.acknowledgeIfCurrent(result.receipt)) return;
      finishEventSave(saved, result.submittedRevision, result.submittedSnapshot);
      return;
    }
    const result = ticketWrite.result;
    if (ticketWrite.status !== "success" || !result || !ticketTypesEventId) return;
    let saved: TicketTypeRow | undefined;
    const refreshed = await refreshSavedChange("Saved change loaded", async () => {
      saved = await refetchSavedTicket(result.ticket.id);
      if (!isCurrentView()) return;
      await retireTicketSaveDependencies(queryClient, dataConnect, { sectionId, eventId: ticketTypesEventId });
      if (isCurrentView()) setError(null);
    }, "The ticket type is already saved");
    if (!refreshed || !isCurrentView() || !saved || !ticketWrite.acknowledgeIfCurrent(result.receipt)) return;
    finishTicketSave(saved, result.submittedRevision, result.submittedSnapshot);
  };
  const reviewUnconfirmedWrite = async (kind: "event" | "ticket") => {
    const receipt = kind === "event" ? eventWrite : ticketWrite;
    if (receipt.status !== "error" || !receipt.receipt) return;
    setWriteReview(null);
    try {
      const data = kind === "event" ? await refetchEvents() : await refetchEventDetail();
      if (!isCurrentView()) return;
      const rows = kind === "event"
        ? (data as { section?: { events?: Array<{ id: string; title: string }> } })?.section?.events
        : (data as { event?: { ticketTypes?: TicketTypeRow[] } })?.event?.ticketTypes;
      if (!Array.isArray(rows)) throw new Error("The latest list could not be verified.");
      const submission = latestEventForm.current.submission;
      const eventId = submission?.eventId ?? editingEvent?.id ?? latestEventForm.current.createId ?? undefined;
      if (kind === "event" && !eventId) throw new Error("The event identity could not be verified.");
      const ticketSubmission = latestTicketForm.current.submission;
      const ticketTypeId = ticketSubmission?.ticketTypeId ?? editingTicketType?.id ??
        latestTicketForm.current.committedTicket?.id ?? latestTicketForm.current.createId ?? undefined;
      if (kind === "ticket" && !ticketTypeId) throw new Error("The ticket type identity could not be verified.");
      const ticketRecord = kind === "ticket" ? (rows as TicketTypeRow[]).find(row => idsEqual(row.id, ticketTypeId)) : undefined;
      if (kind === "ticket") {
        const event = (data as { event?: { id: string; section: { id: string } } })?.event;
        if (!event || !ticketTypesEventId || !idsEqual(event.id, ticketTypesEventId) || !idsEqual(event.section.id, sectionId)) {
          throw new Error("The latest ticket catalogue could not be verified in this section.");
        }
      }
      setWriteReview({ kind, titles: rows.map(row => row.title), receipt: receipt.receipt, isCurrent: isCurrentView,
        ...(kind === "event" ? { eventId, created: submission?.created ?? !editingEvent,
          eventFound: rows.some(row => "id" in row && idsEqual(String(row.id), eventId)) }
          : { ticketTypeId, ticketFound: !!ticketRecord, ticketRecord,
            created: ticketSubmission?.created ?? !(editingTicketType ?? latestTicketForm.current.committedTicket) }) });
    } catch (caught) {
      if (isCurrentView()) {
        setWriteReview(null);
        setError(toAdminUserFacingError(caught, "events").message);
      }
    }
  };
  const acknowledgeReviewedWrite = async (found: boolean) => {
    const review = activeWriteReview;
    if (!review?.isCurrent() || refreshing) return;
    const { kind, receipt } = review;
    const recordFound = kind === "event" ? review.eventFound : review.ticketFound;
    if ((!found && review.created && recordFound) || (found && !recordFound)) return;
    let saved: EventRow | undefined;
    let savedTicket: TicketTypeRow | undefined;
    if (found) {
      setRefreshing(true);
      try {
        if (kind === "event") saved = await refetchSavedEvent(review.eventId!);
        else {
          savedTicket = await refetchSavedTicket(review.ticketTypeId!);
          if (!review.isCurrent() || !ticketTypesEventId) return;
          await retireTicketSaveDependencies(queryClient, dataConnect, { sectionId, eventId: ticketTypesEventId });
        }
      } catch (caught) {
        if (review.isCurrent()) setError(toAdminUserFacingError(caught, kind === "event" ? "events" : "tickets").message);
        return;
      } finally {
        if (review.isCurrent()) setRefreshing(false);
      }
    }
    if (!review.isCurrent() || !(kind === "event" ? eventWrite : ticketWrite).acknowledgeIfCurrent(receipt)) return;
    setWriteReview(null);
    setError(null);
    if (!found) return;
    if (kind === "event" && saved) {
      const submission = latestEventForm.current.submission;
      finishEventSave(saved, submission?.revision ?? latestEventForm.current.revision,
        submission?.snapshot ?? formSnapshot(latestEventForm.current));
    } else if (savedTicket) {
      const submission = latestTicketForm.current.submission;
      finishTicketSave(savedTicket, submission?.revision ?? latestTicketForm.current.revision,
        submission?.snapshot ?? formSnapshot(latestTicketForm.current));
    }
  };
  const writeNotice = (kind: "event" | "ticket") => {
    const receipt = kind === "event" ? eventWrite : ticketWrite;
    const hasNewerEdits = kind === "event"
      ? eventForm.lastSavedRevision !== null && eventDraftDirty
      : ticketForm.lastSavedRevision !== null && ticketDraftDirty;
    if (receipt.status === "idle") return hasNewerEdits
      ? <Alert severity="info" sx={{ mb: 2 }}>Your previous changes were saved. These newer edits have not been saved.</Alert>
      : null;
    return (
      <Alert
        severity={
          receipt.status === "error"
            ? "warning"
            : receipt.pending
              ? "info"
              : "success"
        }
        sx={{ mb: 2 }}
        action={
          receipt.status === "success" ? (
            <Button
              disabled={submitting || submittingTicketType || refreshing}
              onClick={() => void reconcileWrite(kind)}
            >
              Load saved change
            </Button>
          ) : receipt.status === "error" ? (
            <Button onClick={() => void reviewUnconfirmedWrite(kind)}>
              Check latest list
            </Button>
          ) : undefined
        }
      >
        {receipt.pending
          ? "This save is still being confirmed. You can leave this page and return; another request will not be sent."
          : receipt.status === "success"
            ? "The previous save completed. Load the saved change before continuing."
            : "The previous save could not be confirmed and may already have completed. Check the latest list before starting another request."}
        {refreshFailure && <Box sx={{ mt: 1 }}>{refreshFailure.message}</Box>}
      </Alert>
    );
  };
  const resetWriteConfirmation = (
    <ConfirmationDialog
      open={!!activeWriteReview}
      title="Start a new save request?"
      confirmLabel="I checked — start a new request"
      confirmDisabled={!!activeWriteReview?.created && !!(activeWriteReview.kind === "event" ? activeWriteReview.eventFound : activeWriteReview.ticketFound)}
      pending={refreshing}
      pendingLabel="Loading…"
      error={error}
      onCancel={() => setWriteReview(null)}
      onConfirm={() => acknowledgeReviewedWrite(false)}
    >
      If you found the intended change in the latest list below, close this
      draft without submitting it again. Start a new request only if the change
      is absent.
      {activeWriteReview?.kind === "event" && <Box sx={{ mt: 1 }}>
        {activeWriteReview.eventFound
          ? "Your event is present in the latest list. Review its saved details before continuing."
          : "Your event is absent from the latest list."}
      </Box>}
      {activeWriteReview?.kind === "ticket" && <Box sx={{ mt: 1 }}>
        {activeWriteReview.ticketFound
          ? "Your ticket type is present in the latest list. Review its saved details before continuing."
          : "Your ticket type is absent from the latest list."}
        {activeWriteReview.ticketRecord && <Box sx={{ mt: 1 }}>
          {activeWriteReview.ticketRecord.title} — £{activeWriteReview.ticketRecord.price.toFixed(2)} — {activeWriteReview.ticketRecord.userGroup.name}
          {activeWriteReview.ticketRecord.description && <Box>{activeWriteReview.ticketRecord.description}</Box>}
        </Box>}
      </Box>}
      <Box component="ul">
        {(activeWriteReview?.titles ?? []).map((title, index) => (
          <li key={`${index}:${title}`}>{title}</li>
        ))}
      </Box>
      {activeWriteReview?.titles.length === 0 && <Box>The latest list is empty.</Box>}
      <Button disabled={refreshing || (!!activeWriteReview && !(activeWriteReview.kind === "event" ? activeWriteReview.eventFound : activeWriteReview.ticketFound))} onClick={() => void acknowledgeReviewedWrite(true)} sx={{ mt: 2 }}>
        I found the saved change — close this draft
      </Button>
    </ConfirmationDialog>
  );

  const openEventDialog = (event?: EventRow | null) => {
    setEditingEvent(event ?? null);
    setError(null);
    setEventDialogOpen(true);
  };
  useEffect(() => {
    if (
      !eventDialogOpen ||
      eventForm.initialized ||
      (routeControlled && (editSelector === "event" || task === "details") && !editingEvent)
    )
      return;
    const now = toDatetimeLocal(new Date().toISOString());
    const fields = editingEvent
      ? eventFields(editingEvent)
      : {
          ...INITIAL_EVENT_FORM,
          startDateTime: now,
          endDateTime: now,
          bookingStartDateTime: now,
          bookingEndDateTime: now,
          maxGuestsStr: "0",
        };
    updateEventForm({
      ...INITIAL_EVENT_FORM,
      ...fields,
      initialized: true,
      baseline: formSnapshot(fields),
    });
  }, [
    eventDialogOpen,
    eventForm.initialized,
    editingEvent,
    routeControlled,
    editSelector,
    task,
    updateEventForm,
  ]);

  const handleEventSubmit = async () => {
    if (eventWrite.status !== "idle") return;
    if (!title.trim()) {
      setError("Title is required");
      return;
    }
    const mg = maxGuestsStr.trim();
    const n = Number(mg);
    if (mg === "" || !Number.isInteger(n) || n < 0) {
      setError("Guests before approval is required and must be a non-negative integer");
      return;
    }
    const dates = validateEventDateTimes({ startDateTime, endDateTime, bookingStartDateTime, bookingEndDateTime });
    if (!dates.valid) {
      setError(Object.values(dates.errors)[0] ?? "Check the event and booking dates before saving.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const existingEvent = editingEvent ?? eventForm.committedEvent;
    const eventId = existingEvent?.id ?? eventForm.createId ?? crypto.randomUUID();
    const submittedRevision = eventForm.revision;
    const submittedSnapshot = formSnapshot(eventForm);
    const created = !existingEvent;
    // Persist one identity per create intent, including an uncertain response.
    // A deliberate retry uses the same key, so an already committed insert
    // cannot create another event even if a later list review races a commit.
    updateEventForm(previous => ({ ...previous, createId: previous.createId ?? eventId,
      submission: { revision: submittedRevision, snapshot: submittedSnapshot, eventId, created } }));
    try {
      const result = await eventWrite.runOnce(async receipt => {
        const cacheWrite = captureEventSaveCacheWrite(queryClient, dataConnect, { sectionId, eventId });
        removeSectionEventSummaries(queryClient);
        const fields = {
          title: title.trim(), location: location.trim() || null,
          guestOfHonour: guestOfHonour.trim() || null, sponsors: sponsors.trim() || null,
          details: details.trim() || null, ...dates.timestamps, maxGuestsWithoutModeratorApproval: n,
        };
        const response = existingEvent
          ? await executeDataConnectMutation(updateEventRef(dataConnect, { id: eventId, ...fields }))
          : await executeDataConnectMutation(createEventRef(dataConnect, { id: eventId, sectionId, ...fields }));
        const saved = response.data.saved?.event;
        // A 200 response without a complete, matching committed record is not
        // enough to release an uncertain write or overwrite a full detail cache.
        assertCanonicalCommittedEvent(saved, { sectionId, eventId });
        const written = existingEvent
          ? ("event_update" in response.data ? response.data.event_update : null)
          : ("event_insert" in response.data ? response.data.event_insert : null);
        if (!written || !idsEqual(written.id, saved.id)) {
          throw new Error("The event save could not be confirmed. Check the latest list before continuing.");
        }
        return { receipt, cacheWrite, event: saved, submittedRevision, submittedSnapshot, created };
      });
      if (!isCurrentView()) {
        await retireCommittedEventSave(result.cacheWrite, result.event);
        offerSavedChangeRefresh(result.cacheWrite);
        return;
      }
      try {
        await applyCommittedEventSave(result.cacheWrite, result.event);
      } catch (caught) {
        if (!isCurrentView()) { offerSavedChangeRefresh(result.cacheWrite); return; }
        reportError("admin.events.saved-cache", caught, { sectionId, eventId });
        // The successful receipt already explains that the save completed and
        // offers read-only recovery. Do not pair it with a write-failure error.
        return;
      }
      if (!isCurrentView() || !eventWrite.acknowledgeIfCurrent(result.receipt)) return;
      finishEventSave(result.event, result.submittedRevision, result.submittedSnapshot);
      showSuccess(`Event ${result.created ? "created" : "updated"}`);
    } catch (caught) {
      if (!isCurrentView()) return;
      reportError("admin.events.save", caught, { sectionId, editing: Boolean(existingEvent) });
      setError(toAdminUserFacingError(caught, "events").message);
    } finally {
      if (isCurrentView()) setSubmitting(false);
    }
  };

  const finishDeletion = () => {
    // Mutation ownership ends before refresh, so a later deletion can proceed
    // while an older refresh runs. Task navigation keeps this event instance;
    // retire only its old confirmation, never a replacement editor or session.
    deletionInFlight.current = false;
    if (!isCurrentEvent()) return;
    setDeletingEventId(null);
    setDeletingTicketTypeId(null);
    if (!isCurrentView()) {
      setDeleteConfirmationOpen(false);
      setDeleteError(null);
    }
    // Keep deleteTarget for the named confirmation's closing transition.
  };

  const handleDeleteEvent = async (event: EventRow) => {
    setDeletingEventId(event.id);
    setError(null);
    let deletion: ReturnType<typeof captureEventDeleteCacheWrite>;
    try {
      deletion = captureEventDeleteCacheWrite(queryClient, dataConnect, event.id);
      removeSectionEventSummaries(queryClient);
      assertEventDeleteCurrent(deletion);
      await executeDataConnectMutation(
        deleteEventRef(dataConnect, { id: event.id }),
      );
    } catch (err: unknown) {
      if (!isCurrentView()) return;
      reportError("admin.events.delete", err, { sectionId, eventId: event.id });
      setDeleteError(
        String(err).includes("EVENT_HAS_TICKETS")
          ? "This event cannot be deleted because tickets already exist."
          : toAdminUserFacingError(err, "events").message,
      );
      return;
    } finally {
      finishDeletion();
    }

    if (isCurrentView()) {
      setDeleteConfirmationOpen(false);
      if (idsEqual(ticketTypesEventId, event.id)) setTicketTypesEventId(null);
    }
    await refreshSavedChange(`Event "${event.title}" deleted`, async () => {
      await retireDeletedEventDetail(deletion);
      assertEventDeleteCurrent(deletion);
      await refetchEvents();
    });
  };

  const openTicketTypeDialog = (ticketType?: TicketTypeRow) => {
    setEditingTicketType(ticketType ?? null);
    if (routeControlled) changeEditor("ticket", ticketType?.id ?? "new");
    else setLocalTicketTypeDialogOpen(true);
  };
  useEffect(() => {
    if (!ticketTypeDialogOpen) return;
    void fetchUserGroups();
  }, [ticketTypeDialogOpen, fetchUserGroups]);
  useEffect(() => {
    if (
      !ticketTypeDialogOpen ||
      ticketForm.initialized ||
      (routeControlled && ticketSelector !== "new" && !editingTicketType)
    )
      return;
    const fields = editingTicketType
      ? ticketFields(editingTicketType)
      : {
          ...INITIAL_TICKET_FORM,
          ttSortOrder: String(eventDetailData?.event?.ticketTypes?.length ?? 0),
        };
    updateTicketForm({
      ...INITIAL_TICKET_FORM,
      ...fields,
      initialized: true,
      baseline: formSnapshot(fields),
    });
  }, [
    ticketTypeDialogOpen,
    ticketForm.initialized,
    editingTicketType,
    routeControlled,
    ticketSelector,
    eventDetailData,
    updateTicketForm,
  ]);

  const handleTicketTypeSubmit = async () => {
    if (ticketWrite.status !== "idle") return;
    if (!ticketTypesEventId || !ttTitle.trim() || !ttAccessGroup) {
      setError("Title and user group are required");
      return;
    }
    const priceNum = parseFloat(ttPrice);
    if (Number.isNaN(priceNum) || priceNum < 0) {
      setError("Price must be a non-negative number");
      return;
    }
    const sortOrderNum = parseInt(ttSortOrder, 10) || 0;
    setSubmittingTicketType(true);
    setError(null);
    const existingTicket = editingTicketType ?? ticketForm.committedTicket;
    const ticketTypeId = existingTicket?.id ?? ticketForm.createId ?? crypto.randomUUID();
    const submittedRevision = ticketForm.revision;
    const submittedSnapshot = formSnapshot(ticketForm);
    const created = !existingTicket;
    updateTicketForm(previous => ({ ...previous, createId: previous.createId ?? ticketTypeId,
      submission: { revision: submittedRevision, snapshot: submittedSnapshot, ticketTypeId, created } }));
    try {
      const result = await ticketWrite.runOnce(async receipt => {
        const scope = { sectionId, eventId: ticketTypesEventId, ticketTypeId };
        const cacheWrite = captureTicketSaveCacheWrite(queryClient, dataConnect, scope);
        removeSectionEventSummaries(queryClient);
        const fields = {
          userGroupId: ttAccessGroup!.id as UUIDString,
          audience: ttAudience,
          title: ttTitle.trim(),
          description: ttDescription.trim() || null,
          price: priceNum,
          includesDinner: ttIncludesDinner,
          includesSymposium: ttIncludesSymposium,
          sortOrder: sortOrderNum,
        };
        const response = existingTicket
          ? await executeDataConnectMutation(updateTicketTypeRef(dataConnect, { id: ticketTypeId, ...fields }))
          : await executeDataConnectMutation(createTicketTypeRef(dataConnect, { id: ticketTypeId, eventId: ticketTypesEventId, ...fields }));
        const saved = response.data.saved?.ticketType;
        const event = response.data.saved?.event;
        assertCanonicalCommittedTicket(saved, scope);
        assertCanonicalCommittedEvent(event, scope);
        assertCanonicalCommittedTicketResponse(saved, event, scope);
        const written = existingTicket
          ? ("ticketType_update" in response.data ? response.data.ticketType_update : null)
          : ("ticketType_insert" in response.data ? response.data.ticketType_insert : null);
        if (!written || !idsEqual(written.id, saved.id)) {
          throw new Error("The ticket type save could not be confirmed. Check the latest list before continuing.");
        }
        return { receipt, cacheWrite, ticket: saved, event, submittedRevision, submittedSnapshot, created };
      });
      if (!isCurrentView()) {
        await retireCommittedTicketSave(result.cacheWrite, result.ticket, result.event);
        offerSavedChangeRefresh(result.cacheWrite.parent);
        return;
      }
      try {
        await applyCommittedTicketSave(result.cacheWrite, result.ticket, result.event);
      } catch (caught) {
        if (!isCurrentView()) { offerSavedChangeRefresh(result.cacheWrite.parent); return; }
        reportError("admin.tickets.saved-cache", caught, { sectionId, eventId: ticketTypesEventId, ticketTypeId });
        return;
      }
      if (!isCurrentView() || !ticketWrite.acknowledgeIfCurrent(result.receipt)) return;
      finishTicketSave(result.ticket, result.submittedRevision, result.submittedSnapshot);
      showSuccess(`Ticket type ${result.created ? "created" : "updated"}`);
    } catch (err: unknown) {
      if (!isCurrentView()) return;
      reportError("admin.tickets.save", err, {
        eventId: ticketTypesEventId,
        editing: Boolean(existingTicket),
      });
      setError(toAdminUserFacingError(err, "tickets").message);
    } finally {
      if (isCurrentView()) setSubmittingTicketType(false);
    }
  };

  const handleDeleteTicketType = async (id: string) => {
    setDeletingTicketTypeId(id);
    setError(null);
    try {
      removeSectionEventSummaries(queryClient);
      await executeDataConnectMutation(
        deleteTicketTypeRef(dataConnect, { id }),
      );
    } catch (err: unknown) {
      if (!isCurrentView()) return;
      reportError("admin.tickets.delete", err, { ticketTypeId: id });
      setDeleteError(
        String(err).includes("TICKET_TYPE_IN_USE")
          ? "This ticket type cannot be deleted because tickets already exist."
          : toAdminUserFacingError(err, "tickets").message,
      );
      return;
    } finally {
      finishDeletion();
    }

    if (isCurrentView()) setDeleteConfirmationOpen(false);
    await refreshSavedChange("Ticket type deleted", () =>
      Promise.all([refetchEventDetail(), refetchEvents()]),
    );
  };

  const requestDeletion = (target: DeleteTarget) => {
    if (deletionInFlight.current) return;
    const request: DeleteTarget = { ...target };
    deletionFocus.current = {
      request,
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      isCurrent: isCurrentView,
    };
    setDeleteError(null);
    setDeleteTarget(request);
    setDeleteConfirmationOpen(true);
  };

  const restoreDeletionFocus = (request: DeleteTarget | null, root: HTMLDivElement | null) => {
    const captured = deletionFocus.current;
    if (deleteConfirmationOpen || !captured || captured.request !== request) return;
    deletionFocus.current = null;
    const opener = captured.opener;
    if (!captured.isCurrent() || !opener?.isConnected || opener.matches(":disabled")) return;
    const doc = opener.ownerDocument;
    const active = doc.activeElement;
    // A different editor may already own focus, even without a URL change.
    if (active !== doc.body && active !== doc.documentElement && (!active || !root?.contains(active))) return;
    for (let element: HTMLElement | null = opener; element; element = element.parentElement) {
      const style = doc.defaultView?.getComputedStyle(element);
      if (element.hidden || element.hasAttribute("inert") || element.getAttribute("aria-hidden") === "true" ||
        style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse") return;
    }
    opener.focus({ preventScroll: true });
  };

  const cancelDeletion = () => {
    if (deletionInFlight.current) return;
    setDeleteConfirmationOpen(false);
    setDeleteError(null);
  };

  const confirmDeletion = async () => {
    if (!deleteConfirmationOpen || !deleteTarget || deletionInFlight.current)
      return;
    deletionInFlight.current = true;
    setDeleteError(null);
    if (deleteTarget.kind === "event")
      await handleDeleteEvent(deleteTarget.item);
    else await handleDeleteTicketType(deleteTarget.item.id);
  };

  const deleteConfirmation = (
    <ConfirmationDialog
      open={deleteConfirmationOpen}
      // MUI captures this at opening. Restoring to a departed task's hidden
      // Delete button would steal keystrokes from the replacement editor.
      disableRestoreFocus
      onExited={root => restoreDeletionFocus(deleteTarget, root)}
      title={
        deleteTarget?.kind === "event" ? "Delete event?" : "Delete ticket type?"
      }
      pending={deletingEventId !== null || deletingTicketTypeId !== null}
      error={deleteError}
      onCancel={cancelDeletion}
      onConfirm={() => void confirmDeletion()}
    >
      {deleteTarget?.kind === "event"
        ? `Delete the event “${deleteTarget.item.title}”? This will also remove its unused ticket types. Events with tickets cannot be deleted. This cannot be undone.`
        : `Delete the ticket type “${deleteTarget?.item.title ?? ""}”? Ticket types already used for tickets cannot be deleted. This cannot be undone.`}
    </ConfirmationDialog>
  );

  const events: EventRow[] = eventsData?.section?.events ?? [];
  const eventBookings = useMemo<EventBookingAdminRow[]>(
    () => eventBookingsData?.event?.bookings ?? [],
    [eventBookingsData],
  );
  const approvalBookings = useMemo(() => {
    if (approvalStatusFilter === "PENDING")
      return pendingBookingRevisions(eventBookings);
    return eventBookings
      .filter(
        (booking) =>
          approvalStatusFilter === "ALL" ||
          booking.approvalStatus === approvalStatusFilter,
      )
      .sort(
        (left, right) =>
          new Date(right.updatedAt).getTime() -
          new Date(left.updatedAt).getTime(),
      );
  }, [approvalStatusFilter, eventBookings]);
  const ticketOrders = useMemo<TicketOrderAdminRow[]>(
    () => ticketOrdersData?.event?.ticketOrders ?? [],
    [ticketOrdersData],
  );
  const ticketOrdersById = useMemo(
    () =>
      new Map(
        (eventBookingsData?.event?.bookingTicketOrders ?? []).map((order) => [
          order.id,
          order,
        ]),
      ),
    [eventBookingsData],
  );
  const seatingPreferenceUserNamesById = useMemo(
    () =>
      new Map(
        (seatingPreferenceUsersData?.users ?? []).map((user) => [
          user.id,
          `${user.firstName} ${user.lastName}`.trim(),
        ]),
      ),
    [seatingPreferenceUsersData],
  );
  const guestReport = useQuery({
    queryKey: ["organiser-guests", ticketTypesEventId, auth.currentUser?.uid],
    queryFn: () =>
      guestCall<GuestList>("getOrganiserGuestList", {
        eventId: ticketTypesEventId,
      }),
    enabled:
      Boolean(ticketTypesEventId) && (!routeControlled || selectedEventIsKnown) && needsGuests,
    gcTime: 0,
  });
  // Every confirmed attendance write advances the submitted version. Keep
  // stale actions unavailable across tasks and failed reads for this owner.
  const [attendanceChanges, setAttendanceChanges] = useState<{
    owner: typeof isCurrentEvent;
    byTicket: ReadonlyMap<string, { version: number; action: TicketEditRequest["action"] }>;
  }>();
  const confirmed = attendanceChanges?.owner === isCurrentEvent ? attendanceChanges.byTicket : undefined;
  const attendeeTickets = useMemo(
    () => [
      ...activeEventTicketRows(
        eventBookings,
        ticketOrdersById,
        seatingPreferenceUserNamesById,
      ).flatMap(row => {
        const change = confirmed?.get(row.key);
        if (!change || (row.attendanceVersion ?? 0) > change.version) return [row];
        if (change.action === "delete") return [];
        // Keep active attendees in totals and exports. Only the display
        // row loses the optional id that enables Edit and Delete.
        return [{ ...row, ticketId: undefined }];
      }),
      ...organiserGuestTicketRows(guestReport.data?.guests ?? []),
    ],
    [
      eventBookings,
      confirmed,
      seatingPreferenceUserNamesById,
      ticketOrdersById,
      guestReport.data,
    ],
  );
  const removedTickets = useMemo(
    () =>
      activeEventTicketRows(
        eventBookings,
        ticketOrdersById,
        seatingPreferenceUserNamesById,
        "removed",
      ).filter(row => (row.attendanceVersion ?? 0) > (confirmed?.get(row.key)?.version ?? -1)),
    [eventBookings, ticketOrdersById, seatingPreferenceUserNamesById, confirmed],
  );
  const restoreTicket = (row: EventAttendeeTicketRow) => {
    setAddingUserTicket(false);
    openTicketEdit(row, "restore", addingUserTicket ? addUserOpener.current : undefined);
  };
  const bookingPaymentAdjustments: BookingPaymentAdjustmentAdminRow[] =
    paymentAdjustmentsData?.event?.bookings ?? [];

  const handleReviewBooking = async (
    booking: EventBookingAdminRow,
    decision: BookingApprovalStatus.APPROVED | BookingApprovalStatus.REJECTED,
  ) => {
    if (bookingReviewRequest.current || savedReviewDecisions[booking.id] === booking.revisionNumber) return;
    const request = {};
    bookingReviewRequest.current = request;
    setReviewingBookingId(booking.id);
    setError(null);
    try {
      await reviewBookingRevision({
        bookingId: booking.id,
        expectedRevisionNumber: booking.revisionNumber,
        decision,
        moderatorNote: moderatorNoteDraft[booking.id]?.trim() || null,
      });
      setSavedReviewDecisions((previous) => ({ ...previous, [booking.id]: booking.revisionNumber }));
      if (!isCurrentView()) {
        await refreshEventAdministration();
        return;
      }
      setModeratorNoteDraft((prev) => ({ ...prev, [booking.id]: "" }));
      await refreshSavedChange(
        `Booking revision ${decision === BookingApprovalStatus.APPROVED ? "approved" : "returned for changes"}`,
        refreshEventAdministration,
      );
    } catch (err: unknown) {
      if (!isCurrentView()) return;
      reportError("admin.booking-approval.review", err, {
        bookingId: booking.id,
        decision,
      });
      setError(toAdminUserFacingError(err, "booking-approval").message);
    } finally {
      if (bookingReviewRequest.current === request) {
        bookingReviewRequest.current = null;
        if (isCurrentEvent()) setReviewingBookingId((current) => current === booking.id ? null : current);
      }
    }
  };

  if (
    routeControlled &&
    ticketTypesEventId &&
    (loadingEvents ||
      !selectedEventIsKnown ||
      (eventDetailData?.event &&
        !idsEqual(eventDetailData.event.section.id, sectionId)))
  ) {
    return (
      <Box className="page-container">
        <Alert severity={loadingEvents ? "info" : "error"}>
          {loadingEvents
            ? "Loading this section's event…"
            : "Event unavailable in this section. It may have been removed or you may not have access."}
        </Alert>
        <Button
          component={RouterLink}
          to={sectionManagementPath(sectionId, "events")}
        >
          Back to events
        </Button>
      </Box>
    );
  }
  if (
    routeControlled &&
    ticketSelector &&
    ticketSelector !== "new" &&
    !loadingEventDetail &&
    !editingTicketType
  )
    return (
      <Box className="page-container">
        <Alert severity="error">Ticket type unavailable in this event.</Alert>
        <Button onClick={() => changeEditor()}>Back to event</Button>
      </Box>
    );
  const announcing = routeControlled
    ? task === "announcement" || task === "communications"
    : sendingAnnouncement;
  const announcementTarget = readEventAnnouncementTarget(routeLocation.search);
  if (announcing && (!routeControlled || !ticketTypesEventId)) {
    return (
      <DeferredPanel
        loadingLabel="Loading communications"
        errorTitle="Communications unavailable"
        resetKey={`${normalizedResourceId(sectionId)}:communications:${normalizedResourceId(ticketTypesEventId ?? "section")}`}
        onBack={() => {
          if (routeControlled) navigate(sectionManagementPath(sectionId, "events"));
          else setSendingAnnouncement(false);
          setEventAnnouncement(undefined);
        }}
      >
      <EventCommunicationsPanel
        sectionId={sectionId}
        sectionName={sectionName}
        eventAudience={
          ticketTypesEventId
            ? routeControlled
              ? {
                  eventId: ticketTypesEventId,
                  filters: readEventAnnouncementFilters(routeLocation.search),
                }
              : (eventAnnouncement ?? {
                  eventId: ticketTypesEventId,
                  filters: emptyEventAttendeeTicketFilters,
                })
            : undefined
        }
        onBack={() => {
          if (routeControlled)
            navigate(
              ticketTypesEventId
                ? eventManagementPath(
                    sectionId,
                    ticketTypesEventId,
                    "attendees",
                  )
                : sectionManagementPath(sectionId, "events"),
            );
          else setSendingAnnouncement(false);
          setEventAnnouncement(undefined);
        }}
      />
      </DeferredPanel>
    );
  }

  if (ticketTypesEventId) {
    const event = events.find((e) => idsEqual(e.id, ticketTypesEventId));
    const eventForAdmin: EventRow | null = eventDetailData?.event
      ? {
          id: eventDetailData.event.id,
          title: eventDetailData.event.title,
          location: eventDetailData.event.location,
          guestOfHonour: eventDetailData.event.guestOfHonour,
          sponsors: eventDetailData.event.sponsors,
          details: eventDetailData.event.details,
          startDateTime: eventDetailData.event.startDateTime,
          endDateTime: eventDetailData.event.endDateTime,
          bookingStartDateTime: eventDetailData.event.bookingStartDateTime,
          bookingEndDateTime: eventDetailData.event.bookingEndDateTime,
          maxGuestsWithoutModeratorApproval:
            eventDetailData.event.maxGuestsWithoutModeratorApproval,
        }
      : (event ?? null);
    const ticketTypes = eventDetailData?.event?.ticketTypes ?? [];
    return (
      <Box
        className="page-container"
        sx={{ backgroundColor: "background.default" }}
      >
        {refreshWarning}
        {!eventEditorVisible && !ticketTypeDialogOpen && savedChangeNotice}
        <WorkspaceFrame
          enabled={routeControlled}
          event={eventForAdmin}
          sectionId={sectionId}
          sectionName={sectionName}
          selectedTask={task}
          pendingCount={!eventBookingsFailed && eventBookingsData?.event ? pendingBookingRevisions(eventBookings).length : undefined}
        >
        {routeControlled && error && (task !== "details" || eventDetailFailed) && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)} action={
          (eventDetailFailed || (needsBookings && eventBookingsFailed) || (needsPaymentHistory && (ticketOrdersFailed || paymentAdjustmentsFailed))) && <Button disabled={refreshing} onClick={async () => {
            setRefreshing(true);
            try {
              await Promise.all([
                eventDetailFailed ? refetchEventDetail() : Promise.resolve(),
                needsBookings && eventBookingsFailed ? refetchEventBookings() : Promise.resolve(),
                needsPaymentHistory && ticketOrdersFailed ? refetchTicketOrders() : Promise.resolve(),
                needsPaymentHistory && paymentAdjustmentsFailed ? refetchPaymentAdjustments() : Promise.resolve(),
              ]);
              if (isCurrentView()) setError(null);
            } catch (caught) {
              if (isCurrentView()) setError(toAdminUserFacingError(caught, "events").message);
            } finally { if (isCurrentView()) setRefreshing(false); }
          }}>Retry loading</Button>
        }>{error}</Alert>}
        {routeControlled && needsGuests && guestReport.isError && <Alert severity="error" sx={{ mb: 2 }} action={<Button onClick={() => void guestReport.refetch()}>Retry guest list</Button>}>Organiser guest data could not be loaded. Combined ticket and payment totals are unavailable.</Alert>}
        {routeControlled && task === "overview" && (() => {
          const summary = eventBookingsData?.event && !eventBookingsFailed && guestReport.data && !guestReport.isError
            ? getEventWorkspaceSummary(eventBookings, ticketOrdersById, guestReport.data.guests) : undefined;
          return eventForAdmin && <EventOverview event={eventForAdmin} sectionId={sectionId}
            activeTicketCount={summary?.activeTicketCount}
            pendingRevisionCount={!eventBookingsFailed && eventBookingsData?.event ? pendingBookingRevisions(eventBookings).length : undefined}
            outstandingAmountPence={summary && !summary.unknownPaymentTicketCount ? summary.outstandingAmountPence : undefined}
            outstandingTicketCount={summary && !summary.unknownPaymentTicketCount ? summary.outstandingTicketCount : undefined} />;
        })()}
        {routeControlled && task === "details" && !eventDetailFailed && (!eventDetailData?.event || !eventForm.initialized) && (
          loadingEventDetail || (eventDetailData?.event && !eventForm.initialized)
            ? <Box role="status" sx={{ display: "flex", gap: 1, alignItems: "center", py: 3 }}><CircularProgress size={22} /><Typography>Loading event details…</Typography></Box>
            : <Alert severity="error" action={<Button onClick={() => void refetchEventDetail().catch((caught) => {
              if (isCurrentView()) setError(toAdminUserFacingError(caught, "events").message);
            })}>Retry loading</Button>}>Event details are unavailable. Reload them before editing.</Alert>
        )}
        {routeControlled && announcing && announcementTarget === null && <Alert severity="error" action={<Button component={RouterLink} to={eventManagementPath(sectionId, ticketTypesEventId, "communications")}>Open Communications</Button>}>This announcement link has an invalid recipient target. Open Communications again to choose a valid audience.</Alert>}
        {routeControlled && announcing && announcementTarget !== null && <DeferredPanel
          loadingLabel="Loading communications"
          errorTitle="Communications unavailable"
          resetKey={`${normalizedResourceId(sectionId)}:${normalizedResourceId(ticketTypesEventId)}:communications`}
          onBack={() => navigate(eventManagementPath(sectionId, ticketTypesEventId, "overview"))}
        ><EventCommunicationsPanel
          embedded sectionId={sectionId} sectionName={sectionName}
          eventAudience={{ eventId: ticketTypesEventId, eventTitle: eventForAdmin?.title, filters: readEventAnnouncementFilters(routeLocation.search), ...(announcementTarget ? { recipientTarget: announcementTarget } : {}) }}
          onBack={() => navigate(eventManagementPath(sectionId, ticketTypesEventId, "overview"))} /></DeferredPanel>}
        {(!routeControlled || (task !== "details" && task !== "overview" && !announcing && task !== "guests")) && <TicketAdminSurface
          attendeeFocusRef={bindAttendeeFocusTarget}
          selectedTask={routeControlled ? task : undefined}
          taskCollapsed={searchParams.get("collapsed") === "1"}
          taskHref={(selected) => eventManagementPath(sectionId, ticketTypesEventId, selected)}
          organiserGuests={guestReport.data?.guests ?? []}
          seatingPreferenceUserNamesById={seatingPreferenceUserNamesById}
          paymentDataUnavailable={eventBookingsFailed || !eventBookingsData?.event || guestReport.isPending || guestReport.isError || !guestReport.data}
          settledPaymentsUnavailable={ticketOrdersFailed || !ticketOrdersData?.event}
          paymentView={routeControlled ? (searchParams.get("payment") === "all" ? "all" : "required") : undefined}
          onPaymentViewChange={(view) => {
            const next = new URLSearchParams(routeLocation.search);
            next.set("payment", view);
            navigate({ pathname: routeLocation.pathname, search: `?${next}` });
          }}
          onContactUnpaid={() => {
            const filters = { ...emptyEventAttendeeTicketFilters, paymentState: "UNPAID" };
            if (routeControlled) navigate(eventAnnouncementPath(sectionId, ticketTypesEventId, filters, "BOOKERS"));
            else {
              setEventAnnouncement({ eventId: ticketTypesEventId, eventTitle: eventForAdmin?.title, filters, recipientTarget: "BOOKERS" });
              setSendingAnnouncement(true);
            }
          }}
          eventEditorHref={
            routeControlled
              ? eventEditorPath(sectionId, ticketTypesEventId)
              : undefined
          }
          ticketEditorHref={
            routeControlled
              ? (id) => ticketEditorPath(sectionId, ticketTypesEventId, id)
              : undefined
          }
          onAnnounce={(filters) => {
            setEventAnnouncement({
              eventId: ticketTypesEventId,
              eventTitle: eventForAdmin?.title,
              filters,
            });
            if (routeControlled)
              navigate(
                eventAnnouncementPath(sectionId, ticketTypesEventId, filters),
              );
            else setSendingAnnouncement(true);
          }}
          event={eventForAdmin}
          eventTitle={eventForAdmin?.title ?? "Event"}
          error={error}
          onDismissError={() => setError(null)}
          onBack={() => setTicketTypesEventId(null)}
          onEditEvent={openEventDialog}
          onAddTicketType={() => openTicketTypeDialog()}
          loadingEventDetail={loadingEventDetail}
          ticketTypes={ticketTypes}
          deletingTicketTypeId={deletingTicketTypeId}
          onEditTicketType={openTicketTypeDialog}
          onDeleteTicketType={(id) => {
            const ticketType = ticketTypes.find((row) => row.id === id);
            if (ticketType)
              requestDeletion({ kind: "ticketType", item: ticketType });
          }}
          approvalStatusFilter={approvalStatusFilter}
          onApprovalStatusFilterChange={setApprovalStatusFilter}
          approvalBookings={approvalBookings}
          allEventBookings={eventBookings}
          ticketOrdersById={ticketOrdersById}
          attendeeTickets={attendeeTickets}
          removedTickets={removedTickets}
          onManageTicket={(row, action) => openTicketEdit(row, action)}
          onAddUserTicket={() => {
            addUserOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            setAddingUserTicket(true);
          }}
          attendeeGuestsUnavailable={
            guestReport.isPending || guestReport.isError
          }
          moderatorNoteDraft={moderatorNoteDraft}
          savedReviewDecisions={savedReviewDecisions}
          onModeratorNoteChange={(bookingId, value) =>
            setModeratorNoteDraft((prev) => ({ ...prev, [bookingId]: value }))
          }
          reviewingBookingId={reviewingBookingId}
          onReviewBooking={(booking, decision) =>
            void handleReviewBooking(booking, decision)
          }
          loadingEventBookings={loadingEventBookings}
          eventBookings={eventBookings}
          loadingTicketOrders={loadingTicketOrders}
          ticketOrders={ticketOrders}
          loadingPaymentAdjustments={loadingPaymentAdjustments}
          bookingPaymentAdjustments={bookingPaymentAdjustments}
        />}

        {addingUserTicket && (
          <AddUserTicketDialog
            sectionId={sectionId}
            eventId={ticketTypesEventId}
            removedTickets={removedTickets}
            onRestore={restoreTicket}
            onClose={() => setAddingUserTicket(false)}
            onSaved={async () => {
              if (!isCurrentView()) {
                await refreshEventAdministration();
                return;
              }
              setAddingUserTicket(false);
              await refreshSavedChange(
                "Ticket added. The user can pay through their booking once approved.",
                refreshEventAdministration,
              );
            }}
          />
        )}
        {ticketEdit && (
          <TicketAttendanceDialog
            key={ticketEdit.requestId}
            sectionId={sectionId}
            eventId={ticketTypesEventId}
            row={ticketEdit.row}
            action={ticketEdit.action}
            ticketTypes={ticketTypes}
            onClose={() => { retireTicketEdit(ticketEdit); }}
            onRestoreFocus={root => restoreTicketEditFocus(ticketEdit, root)}
            onSaved={async () => {
              // The callable has confirmed this request. Retire only its own
              // dialog before refresh; a new editor must keep its form/focus.
              const owned = retireTicketEdit(ticketEdit);
              if (isCurrentEvent()) {
                if (owned) confirmedAttendanceId.current = ticketEdit.requestId;
                const { key, attendanceVersion = 0 } = ticketEdit.row;
                setAttendanceChanges(previous => {
                  const byTicket = new Map(previous?.owner === isCurrentEvent ? previous.byTicket : undefined);
                  if ((byTicket.get(key)?.version ?? -1) >= attendanceVersion) return previous;
                  byTicket.set(key, { version: attendanceVersion, action: ticketEdit.action });
                  return { owner: isCurrentEvent, byTicket };
                });
              }
              if (!owned || !isCurrentView()) {
                await refreshEventAdministration();
                return;
              }
              await refreshSavedChange(
                ticketEdit.action === "delete"
                  ? "Ticket deleted. Transactions unchanged."
                  : ticketEdit.action === "restore"
                    ? "Ticket restored. Transactions unchanged."
                    : "Ticket saved. Transactions unchanged.",
                refreshEventAdministration,
              );
            }}
          />
        )}
        {(!routeControlled || task === "guests" || openedGuestEventId === ticketTypesEventId) && <Box hidden={routeControlled && task !== "guests"}>
          {routeControlled && <Button component={RouterLink} to={eventManagementPath(sectionId, ticketTypesEventId, "attendees")} sx={{ mb: 1 }}>Back to attendees</Button>}
          <OrganiserGuestsManager
            active={!routeControlled || task === "guests"}
            sectionId={sectionId}
            key={ticketTypesEventId}
            eventId={ticketTypesEventId}
          />
        </Box>}

        <TicketTypeDialogSurface
          open={ticketTypeDialogOpen}
          editingTicketType={editingTicketType ?? ticketForm.committedTicket}
          title={ttTitle}
          description={ttDescription}
          price={ttPrice}
          sortOrder={ttSortOrder}
          audience={ttAudience}
          error={error}
          includesDinner={ttIncludesDinner}
          includesSymposium={ttIncludesSymposium}
          accessGroup={ttAccessGroup}
          userGroups={allUserGroups}
          loadingUserGroups={loadingUserGroups}
          submitting={submittingTicketType || ticketWrite.pending}
          saveDisabled={ticketWrite.status !== "idle"}
          notice={<>{writeNotice("ticket")}{savedChangeNotice}</>}
          onClose={() => {
            if (ticketWrite.status === "idle") discardTicketDraft();
            setTicketTypeDialogOpen(false);
          }}
          onSubmit={handleTicketTypeSubmit}
          onTitleChange={setTtTitle}
          onDescriptionChange={setTtDescription}
          onPriceChange={setTtPrice}
          onSortOrderChange={setTtSortOrder}
          onAudienceChange={setTtAudience}
          onIncludesDinnerChange={setTtIncludesDinner}
          onIncludesSymposiumChange={setTtIncludesSymposium}
          onAccessGroupChange={setTtAccessGroup}
        />

        <EventDialogSurface
          embedded={routeControlled && task === "details"}
          dirty={eventDraftDirty}
          open={eventEditorVisible}
          editingEvent={editingEvent ?? eventForm.committedEvent}
          title={title}
          location={location}
          guestOfHonour={guestOfHonour}
          sponsors={sponsors}
          details={details}
          startDateTime={startDateTime}
          endDateTime={endDateTime}
          bookingStartDateTime={bookingStartDateTime}
          bookingEndDateTime={bookingEndDateTime}
          maxGuestsStr={maxGuestsStr}
          submitting={submitting || eventWrite.pending}
          saveDisabled={eventWrite.status !== "idle"}
          notice={<>{writeNotice("event")}{savedChangeNotice}</>}
          error={error}
          onClose={() => {
            if (eventWrite.status === "idle") discardEventDraft();
            setEventDialogOpen(false);
          }}
          onSubmit={handleEventSubmit}
          onTitleChange={setTitle}
          onLocationChange={setLocation}
          onGuestOfHonourChange={setGuestOfHonour}
          onSponsorsChange={setSponsors}
          onDetailsChange={setDetails}
          onStartDateTimeChange={setStartDateTime}
          onEndDateTimeChange={setEndDateTime}
          onBookingStartDateTimeChange={setBookingStartDateTime}
          onBookingEndDateTimeChange={setBookingEndDateTime}
          onMaxGuestsChange={setMaxGuestsStr}
        />

        </WorkspaceFrame>
        {resetWriteConfirmation}
        {deleteConfirmation}
        <SnackbarAlert snackbar={snackbar} onClose={closeSnackbar} />
      </Box>
    );
  }

  return (
    <Box
      className="page-container"
      sx={{ backgroundColor: "background.default" }}
    >
      {refreshWarning}
      {!eventDialogOpen && savedChangeNotice}
      <EventListSurface
        sectionName={sectionName}
        onBack={onBack}
        error={error}
        onDismissError={() => setError(null)}
        onAddEvent={() => openEventDialog()}
        onSendAnnouncement={() =>
          routeControlled
            ? navigate(sectionManagementPath(sectionId, "announcements"))
            : setSendingAnnouncement(true)
        }
        loadingEvents={loadingEvents}
        errorEvents={errorEvents}
        events={events}
        deletingEventId={deletingEventId}
        onManageEventAdmin={setTicketTypesEventId}
        eventAdminHref={
          routeControlled
            ? (id) => eventManagementPath(sectionId, id)
            : undefined
        }
        addEventHref={routeControlled ? eventEditorPath(sectionId) : undefined}
        onDeleteEvent={(event) =>
          requestDeletion({ kind: "event", item: event })
        }
      />

      <EventDialogSurface
        open={eventDialogOpen}
        editingEvent={editingEvent ?? eventForm.committedEvent}
        title={title}
        location={location}
        guestOfHonour={guestOfHonour}
        sponsors={sponsors}
        details={details}
        startDateTime={startDateTime}
        endDateTime={endDateTime}
        bookingStartDateTime={bookingStartDateTime}
        bookingEndDateTime={bookingEndDateTime}
        maxGuestsStr={maxGuestsStr}
        submitting={submitting || eventWrite.pending}
        saveDisabled={eventWrite.status !== "idle"}
        notice={<>{writeNotice("event")}{savedChangeNotice}</>}
        error={error}
        onClose={() => {
          if (eventWrite.status === "idle") discardEventDraft();
          setEventDialogOpen(false);
        }}
        onSubmit={handleEventSubmit}
        onTitleChange={setTitle}
        onLocationChange={setLocation}
        onGuestOfHonourChange={setGuestOfHonour}
        onSponsorsChange={setSponsors}
        onDetailsChange={setDetails}
        onStartDateTimeChange={setStartDateTime}
        onEndDateTimeChange={setEndDateTime}
        onBookingStartDateTimeChange={setBookingStartDateTime}
        onBookingEndDateTimeChange={setBookingEndDateTime}
        onMaxGuestsChange={setMaxGuestsStr}
      />

      {resetWriteConfirmation}
      {deleteConfirmation}
      <SnackbarAlert snackbar={snackbar} onClose={closeSnackbar} />
    </Box>
  );
}

function WorkspaceFrame({ enabled, event, sectionId, sectionName, selectedTask, pendingCount, children }: {
  enabled: boolean; event: EventRow | null; sectionId: string; sectionName: string;
  selectedTask: EventManagementTask; pendingCount?: number; children: ReactNode;
}) {
  return enabled && event
    ? <EventWorkspaceShell event={event} sectionId={sectionId} sectionName={sectionName} selectedTask={selectedTask} pendingCount={pendingCount}>{children}</EventWorkspaceShell>
    : <>{children}</>;
}
