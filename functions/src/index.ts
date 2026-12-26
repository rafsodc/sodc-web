import * as admin from "firebase-admin";

// Export all functions
export * from "./admin";
export { deleteAccount } from "./accountDeletion";
export { deleteMyAccount } from "./selfAccountDeletion";
export * from "./users";
export { getNewMemberReportOptions, getNewMembersReport } from "./newMembersReport";
export * from "./membershipStatus";
import {
  getSectionForUser as sectionForUserCallable,
  getSectionMembersMerged as sectionMembersMergedCallable,
} from "./sections";
import { withDirectoryResponseCompression } from "./directoryResponseCompression";

// Keep callable handlers and SDK metadata intact; compress only their HTTP replies.
export const getSectionForUser = withDirectoryResponseCompression(sectionForUserCallable);
export const getSectionMembersMerged = withDirectoryResponseCompression(sectionMembersMergedCallable);
export * from "./sections";
export * from "./eventAttendees";
export * from "./bookings";
export { getManagedBookingContext } from "./organiserBookings";
export * from "./bookingApprovals";
export * from "./payments";
export * from "./stagedExpiry";
export * from "./userGroups";
export * from "./emailTemplateSync";
export * from "./announcements";
export * from "./unsubscribe";
export * from "./notifyCallback";
export * from "./notificationRecovery";
export * from "./sectionFiles";
export * from "./sectionFileReconciliation";
export * from "./govNotifyDeliveryAdmin";
export * from "./notifyReplyToAdmin";
export * from "./authEmailActions";
export { updateUserEmail } from "./adminUserEmail";

// Initialize Firebase Admin
if (!admin.apps.length) {
  admin.initializeApp();
}

export * from "./potentialLost";

export { getOrganiserGuestList, manageOrganiserGuest, getOrganiserGuestTicket, updateOrganiserGuestDietary, createOrganiserGuestCheckout } from "./organiserGuests";

export { manageTicketAttendance, getManagedEventTickets } from "./ticketAttendance";

export * from "./securityReconciliation";

export * from "./authorizationStatus";
