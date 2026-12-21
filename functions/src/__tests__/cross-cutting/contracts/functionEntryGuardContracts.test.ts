import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

function readSource(fileName: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "src", fileName), "utf8");
}

function assertOnCallGuard(source: string, functionName: string, guardCall: string, maxDistance = 400): void {
  const exportIdx = source.indexOf(`export const ${functionName} = onCall`);
  expect(exportIdx).toBeGreaterThanOrEqual(0);
  const guardIdx = source.indexOf(guardCall, exportIdx);
  expect(guardIdx).toBeGreaterThan(exportIdx);
  expect(guardIdx - exportIdx).toBeLessThan(maxDistance);
}

type TimedDirectoryName = "getSectionForUser" | "getSectionMembersMerged";

function entryContract(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error(`Timed directory entry contract: ${detail}`);
}

function identifier(node: ts.Node | undefined, name: string): boolean {
  return !!node && ts.isIdentifier(node) && node.text === name;
}

function stringLiteral(node: ts.Node | undefined, value: string): boolean {
  return !!node && ts.isStringLiteral(node) && node.text === value;
}

function namedCall(node: ts.Node | undefined, name: string): node is ts.CallExpression {
  return !!node && ts.isCallExpression(node) && !node.questionDotToken && identifier(node.expression, name);
}

function requestUid(node: ts.Node | undefined): boolean {
  if (!node || !ts.isPropertyAccessExpression(node) || node.questionDotToken || node.name.text !== "uid" || !ts.isNonNullExpression(node.expression)) return false;
  const auth = node.expression.expression;
  return ts.isPropertyAccessExpression(auth) && !auth.questionDotToken && auth.name.text === "auth" && identifier(auth.expression, "request");
}

function assertTimedGuard(statement: ts.Statement | undefined, stage: string, guard: string, args: ((node: ts.Node) => boolean)[]): void {
  entryContract(statement && ts.isExpressionStatement(statement) && ts.isAwaitExpression(statement.expression), `${stage} must be awaited at entry`);
  const call = statement.expression.expression;
  entryContract(namedCall(call, "directoryStage") && call.arguments.length === 3 && identifier(call.arguments[0], "timing") && stringLiteral(call.arguments[1], stage), `${stage} wrapper`);
  const action = call.arguments[2];
  entryContract(ts.isArrowFunction(action) && action.parameters.length === 0 && !action.modifiers?.length && namedCall(action.body, guard), `${stage} direct guard callback`);
  const guardedCall = action.body;
  entryContract(guardedCall.arguments.length === args.length && args.every((matches, index) => matches(guardedCall.arguments[index])), `${stage} exact guard arguments`);
}

function assertTimingMethod(statement: ts.Statement | undefined, method: string, args: ((node: ts.Node) => boolean)[], optional: boolean): void {
  entryContract(statement && ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression), `${method} timing statement`);
  const call = statement.expression, member = call.expression;
  entryContract(!call.questionDotToken && ts.isPropertyAccessExpression(member) && identifier(member.expression, "timing") && member.name.text === method && Boolean(member.questionDotToken) === optional,
    `${method} timing receiver`);
  entryContract(call.arguments.length === args.length && args.every((matches, index) => matches(call.arguments[index])), `${method} timing arguments`);
}

/** Exact entry ordering, rather than a text-distance allowance into an extracted core. */
function assertTimedDirectoryEntry(source: string, functionName: TimedDirectoryName): void {
  const parsed = ts.createSourceFile("sections.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const exports = parsed.statements.filter((statement): statement is ts.VariableStatement => ts.isVariableStatement(statement) &&
    statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) === true &&
    statement.declarationList.declarations.some(declaration => identifier(declaration.name, functionName)));
  entryContract(exports.length === 1 && (exports[0].declarationList.flags & ts.NodeFlags.Const) !== 0 && exports[0].declarationList.declarations.length === 1, "one exported const callable");
  const declaration = exports[0].declarationList.declarations[0];
  entryContract(namedCall(declaration.initializer, "onCall") && declaration.initializer.arguments.length === 2, "real onCall initializer");
  const callback = declaration.initializer.arguments[1];
  entryContract(ts.isArrowFunction(callback) && callback.modifiers?.length === 1 && callback.modifiers[0].kind === ts.SyntaxKind.AsyncKeyword &&
    callback.parameters.length === 1 && identifier(callback.parameters[0].name, "request") && ts.isBlock(callback.body), "async request callback");
  const [recorder, guarded] = callback.body.statements;
  entryContract(callback.body.statements.length === 2 && ts.isVariableStatement(recorder) && (recorder.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
    recorder.declarationList.declarations.length === 1 && identifier(recorder.declarationList.declarations[0].name, "timing"), "only recorder before protected try");
  const initializer = recorder.declarationList.declarations[0].initializer;
  const bundle = functionName === "getSectionForUser";
  const recorderCall = bundle && initializer && ts.isConditionalExpression(initializer) ? initializer.whenTrue : initializer;
  entryContract(namedCall(recorderCall, "createDirectoryTiming") && recorderCall.arguments.length === 1 &&
    stringLiteral(recorderCall.arguments[0], bundle ? "section-content" : "members-refresh"), "fixed recorder initializer");
  if (bundle) {
    entryContract(initializer && ts.isConditionalExpression(initializer) && ts.isBinaryExpression(initializer.condition) &&
      initializer.condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && stringLiteral(initializer.condition.right, "SECTION") &&
      identifier(initializer.whenFalse, "undefined"), "SECTION-only recorder selection");
    const content = initializer.condition.left;
    entryContract(ts.isPropertyAccessExpression(content) && Boolean(content.questionDotToken) && content.name.text === "content" &&
      ts.isPropertyAccessExpression(content.expression) && !content.expression.questionDotToken && content.expression.name.text === "data" && identifier(content.expression.expression, "request"),
    "recorder reads only request content");
  }
  entryContract(guarded && ts.isTryStatement(guarded) && guarded.tryBlock.statements.length === (bundle ? 2 : 3), "guarded body has no earlier business work");
  assertTimedGuard(guarded.tryBlock.statements[0], "authorization", "requireEnabled", [node => identifier(node, "request")]);
  if (!bundle) assertTimedGuard(guarded.tryBlock.statements[1], "rateLimit", "enforceRateLimit", [node => stringLiteral(node, "getSectionMembersMerged"), requestUid]);
  const returned = guarded.tryBlock.statements[bundle ? 1 : 2];
  entryContract(ts.isReturnStatement(returned) && returned.expression && ts.isAwaitExpression(returned.expression), "core must be returned and awaited after guards");
  const core = returned.expression.expression;
  entryContract(namedCall(core, bundle ? "getSectionForUserCore" : "getSectionMembersMergedCore") && core.arguments.length === 2 &&
    identifier(core.arguments[0], "request") && identifier(core.arguments[1], "timing"), "exact protected core and arguments");
  const caught = guarded.catchClause;
  entryContract(caught?.variableDeclaration && identifier(caught.variableDeclaration.name, "error") && caught.block.statements.length === 2, "catch only classifies and rethrows");
  assertTimingMethod(caught.block.statements[0], "outcome", [node => stringLiteral(node, "error"), node => identifier(node, "error")], bundle);
  const rethrow = caught.block.statements[1];
  entryContract(ts.isThrowStatement(rethrow) && identifier(rethrow.expression, "error"), "preserve original guard/core error");
  entryContract(guarded.finallyBlock?.statements.length === 1, "finally only finishes timing");
  assertTimingMethod(guarded.finallyBlock.statements[0], "finish", [], bundle);
}

function timedEntryFixture(functionName: TimedDirectoryName): string {
  const bundle = functionName === "getSectionForUser", optional = bundle ? "?." : ".";
  return `export const ${functionName} = onCall({ region: FUNCTIONS_REGION }, async (request) => {
    const timing = ${bundle ? "request.data?.content === 'SECTION' ? createDirectoryTiming('section-content') : undefined" : "createDirectoryTiming('members-refresh')"};
    try {
      await directoryStage(timing, 'authorization', () => requireEnabled(request));
      ${bundle ? "" : "await directoryStage(timing, 'rateLimit', () => enforceRateLimit('getSectionMembersMerged', request.auth!.uid));"}
      return await ${functionName}Core(request, timing);
    } catch (error: unknown) { timing${optional}outcome('error', error); throw error; }
    finally { timing${optional}finish(); }
  });`;
}

describe("timed directory entry AST controls", () => {
  it.each(["getSectionForUser", "getSectionMembersMerged"] as const)("accepts the exact %s guard shape independently of formatting", functionName => {
    expect(() => assertTimedDirectoryEntry(timedEntryFixture(functionName), functionName)).not.toThrow();
  });
  it.each([
    ["removed authorization", (source: string) => source.replace("await directoryStage(timing, 'authorization', () => requireEnabled(request));", "")],
    ["unawaited authorization", (source: string) => source.replace("await directoryStage(timing, 'authorization'", "directoryStage(timing, 'authorization'")],
    ["wrong auth request", (source: string) => source.replace("requireEnabled(request)", "requireEnabled(otherRequest)")],
    ["removed rate limit", (source: string) => source.replace("await directoryStage(timing, 'rateLimit', () => enforceRateLimit('getSectionMembersMerged', request.auth!.uid));", "")],
    ["wrong rate bucket", (source: string) => source.replace("enforceRateLimit('getSectionMembersMerged'", "enforceRateLimit('other'")],
    ["wrong rate user", (source: string) => source.replace("request.auth!.uid", "otherRequest.auth!.uid")],
    ["core before authorization", (source: string) => source.replace("return await getSectionMembersMergedCore(request, timing);", "")
      .replace("try {", "try { return await getSectionMembersMergedCore(request, timing);")],
    ["core before rate limit", (source: string) => source.replace("return await getSectionMembersMergedCore(request, timing);", "")
      .replace("await directoryStage(timing, 'rateLimit'", "return await getSectionMembersMergedCore(request, timing); await directoryStage(timing, 'rateLimit'")],
    ["unawaited core", (source: string) => source.replace("return await getSectionMembersMergedCore", "return getSectionMembersMergedCore")],
    ["guard bypass in catch", (source: string) => source.replace("throw error;", "return await getSectionMembersMergedCore(request, timing);")],
    ["business work before try", (source: string) => source.replace("try {", "await getSectionMembersMergedCore(request, timing); try {")],
  ] as const)("rejects %s", (_name, mutate) => {
    expect(() => assertTimedDirectoryEntry(mutate(timedEntryFixture("getSectionMembersMerged")), "getSectionMembersMerged")).toThrow("Timed directory entry contract:");
  });
});

describe("function entry guard contracts", () => {
  it("enforces expected auth guards on callable entry points", () => {
    const admin = readSource("admin.ts");
    assertOnCallGuard(admin, "grantAdmin", "requireAdmin(request);");
    assertOnCallGuard(admin, "revokeAdmin", "requireAdmin(request);");
    assertOnCallGuard(admin, "listAdminUsers", "requireAdmin(request);");

    const deliveryAdmin = readSource("govNotifyDeliveryAdmin.ts");
    assertOnCallGuard(
      deliveryAdmin,
      "getGovNotifyDeliveryAdminConfiguration",
      "requireAdmin(request);",
    );
    assertOnCallGuard(deliveryAdmin, "updateGovNotifyDeliveryMode", "requireAdmin(request);");

    const users = readSource("users.ts");
    const newMembers = readSource("newMembersReport.ts");
    assertOnCallGuard(newMembers, "getNewMemberReportOptions", "requireAdmin(request);");
    assertOnCallGuard(newMembers, "getNewMembersReport", "requireAdmin(request);");
    assertOnCallGuard(users, "updateDisplayName", "requireAuth(request);");
    assertOnCallGuard(users, "updateUserDisplayName", "requireAdmin(request);");
    assertOnCallGuard(users, "searchUsers", "requireAdmin(request);");
    assertOnCallGuard(users, "listUsersWithoutDataConnectProfile", "requireAdmin(request);");
    assertOnCallGuard(users, "listUsersPendingApproval", "requireAdmin(request);");
    assertOnCallGuard(users, "syncPendingUserClaims", "requireAuth(request);");

    const selfDeletion = readSource("selfAccountDeletion.ts");
    assertOnCallGuard(selfDeletion, "deleteMyAccount", "requireEnabled(request);");
    assertOnCallGuard(selfDeletion, "deleteMyAccount", "enforceRateLimit(\"deleteMyAccount\"", 300);

    const membership = readSource("membershipStatus.ts");
    assertOnCallGuard(membership, "updateMembershipStatus", "requireEnabled(request);");
    assertOnCallGuard(membership, "resignMembership", "requireEnabled(request);");

    const sections = readSource("sections.ts");
    assertTimedDirectoryEntry(sections, "getSectionMembersMerged");
    assertOnCallGuard(sections, "getSectionMemberNamesByIds", "requireEnabled(request);");
    expect(sections).toContain("await requireSectionModerator(sectionId, actor.uid, actor.isAdmin)");
    assertTimedDirectoryEntry(sections, "getSectionForUser");
    assertOnCallGuard(sections, "getSectionEventsForUser", "requireEnabled(request);");
    assertOnCallGuard(sections, "getEventForUser", "requireEnabled(request);");

    const bookings = readSource("bookings.ts");
    assertOnCallGuard(bookings, "submitEventBooking", "requireEnabled(request);");

    const paymentCheckout = readSource("paymentCheckoutCallables.ts");
    assertOnCallGuard(paymentCheckout, "createTicketCheckoutSession", "requireEnabled(request);");
    assertOnCallGuard(paymentCheckout, "createEventBookingCheckoutSession", "requireEnabled(request);");

    const paymentArtifacts = readSource("paymentStripeArtifacts.ts");
    assertOnCallGuard(paymentArtifacts, "getMyTicketOrderStripeArtifactsBatch", "requireEnabled(request);");

    const paymentReconciliation = readSource("paymentReconciliationCallable.ts");
    assertOnCallGuard(paymentReconciliation, "reconcileMyCheckoutSessionOrders", "requireEnabled(request);");
  });

  it("requires section-moderator authorization on every announcement callable", () => {
    const announcements = readSource("announcements.ts");
    for (const fn of [
      "getAnnouncementTemplates",
      "previewAnnouncementTemplate",
      "sendSectionAnnouncement",
      "retryAnnouncementPreparation",
      "getAnnouncementSendHistory",
      "getAnnouncementSendRecipients",
    ]) {
      assertOnCallGuard(announcements, fn, "requireEnabled(request);");
      assertOnCallGuard(announcements, fn, "requireSectionModerator(", 700);
    }
  });

  it("keeps section-file callables behind enabled-user and section authorization", () => {
    const sectionFiles = readSource("sectionFiles.ts");
    expect(sectionFiles).toContain("requireEnabled(request);");
    for (const fn of [
      "requestSectionFileUpload",
      "finalizeSectionFileUpload",
      "listSectionFiles",
      "requestSectionFileDownload",
      "updateSectionFileMetadata",
      "requestSectionFileReplacement",
      "finalizeSectionFileReplacement",
      "cancelSectionFileReplacement",
      "deleteSectionFile",
    ]) {
      assertOnCallGuard(sectionFiles, fn, `requestContext(request, "${fn}"`, 450);
    }
    expect(sectionFiles).toContain("requireSectionAccess(");
    expect(sectionFiles).toContain("requireSectionModerator(");
  });

  it("keeps only intentional pre-approval entry points authentication-only", () => {
    const users = readSource("users.ts");
    for (const fn of ["updateDisplayName", "syncPendingUserClaims"]) {
      assertOnCallGuard(users, fn, "requireAuth(request);");
    }

    const guardedSources = [
      readSource("sections.ts"),
      readSource("announcements.ts"),
      readSource("membershipStatus.ts"),
    ].join("\n");
    expect(guardedSources).not.toContain("requireAuth(request);");
  });

  it("limits the auth-only current-session exception to own metadata and a rate limit", () => {
    const source = readSource("authorizationStatus.ts");
    assertOnCallGuard(source, "getMyAuthorizationStatus", "requireAuth(request);");
    assertOnCallGuard(source, "getMyAuthorizationStatus", "enforceRateLimit(\"getMyAuthorizationStatus\"");
    expect(source).not.toContain("request.data");
    expect(source).not.toContain("initializeUserSecurityState");
    expect(source).not.toContain("transitionUserSecurity(");
  });

  it("keeps password reset public, neutral, and rate limited", () => {
    const authEmailActions = readSource("authEmailActions.ts");
    assertOnCallGuard(
      authEmailActions,
      "requestPasswordReset",
      "enforceRateLimit(\"requestPasswordReset\"",
      700,
    );
    const passwordResetEntry = authEmailActions.slice(
      authEmailActions.indexOf("export const requestPasswordReset"),
      authEmailActions.indexOf("export const requestEmailVerification"),
    );
    expect(passwordResetEntry).not.toContain("requireAuth(request);");
    expect(authEmailActions).toContain("return neutralResponse();");
    expect(authEmailActions).not.toContain("logger.warn(email");
  });

  it("allows signed-in onboarding users to request rate-limited verification", () => {
    const authEmailActions = readSource("authEmailActions.ts");
    assertOnCallGuard(
      authEmailActions,
      "requestEmailVerification",
      "requireAuth(request);",
      900,
    );
    assertOnCallGuard(
      authEmailActions,
      "requestEmailVerification",
      "enforceRateLimit(\"requestEmailVerification\"",
      900,
    );
  });

  it("protects email change and reconciliation with the expected boundaries", () => {
    const authEmailActions = readSource("authEmailActions.ts");
    assertOnCallGuard(authEmailActions, "requestEmailChange", "requireEnabled(request);", 1_500);
    assertOnCallGuard(
      authEmailActions,
      "requestEmailChange",
      "requireRecentAuthentication(request.auth!.token.auth_time);",
      1_700,
    );
    assertOnCallGuard(
      authEmailActions,
      "requestEmailChange",
      "enforceRateLimit(\"requestEmailChange\"",
      1_700,
    );
    assertOnCallGuard(authEmailActions, "reconcileMyEmail", "requireAuth(request);", 900);
    assertOnCallGuard(
      authEmailActions,
      "reconcileMyEmail",
      "enforceRateLimit(\"reconcileMyEmail\"",
      900,
    );
  });

  it("applies centralized rate limits to the high-risk callables named in #344 and #369", () => {
    const admin = readSource("admin.ts");
    for (const fn of ["grantAdmin", "revokeAdmin", "listAdminUsers"]) {
      assertOnCallGuard(admin, fn, `enforceRateLimit("${fn}"`, 300);
    }

    const users = readSource("users.ts");
    for (const fn of [
      "updateDisplayName",
      "updateUserDisplayName",
      "searchUsers",
      "listUsersWithoutDataConnectProfile",
      "listUsersPendingApproval",
      "syncPendingUserClaims",
    ]) {
      assertOnCallGuard(users, fn, `enforceRateLimit("${fn}"`, 300);
    }

    const bookings = readSource("bookings.ts");
    assertOnCallGuard(
      bookings,
      "submitEventBooking",
      "enforceRateLimit(\"submitEventBookingReplayLookup\"",
      1_700,
    );
    assertOnCallGuard(
      bookings,
      "submitEventBooking",
      "enforceRateLimit(\"submitEventBooking\"",
      1_700,
    );
    const replayLimitIdx = bookings.indexOf("enforceRateLimit(\"submitEventBookingReplayLookup\"");
    const weightedLimitIdx = bookings.indexOf("enforceRateLimit(\"submitEventBooking\"");
    expect(replayLimitIdx).toBeLessThan(weightedLimitIdx);

    const bookingApprovals = readSource("bookingApprovals.ts");
    assertOnCallGuard(bookingApprovals, "reviewBookingRevision", "requireEnabled(request);", 300);
    expect(bookingApprovals).toContain("await requireSectionModerator(target.event.section.id, reviewerId, actor.isAdmin)");
    assertOnCallGuard(
      bookingApprovals,
      "reviewBookingRevision",
      "enforceRateLimit(\"reviewBookingRevision\"",
      300
    );

    const membership = readSource("membershipStatus.ts");
    assertOnCallGuard(
      membership,
      "updateMembershipStatus",
      "enforceRateLimit(\"updateMembershipStatus\"",
      250
    );
    assertOnCallGuard(
      membership,
      "resignMembership",
      "enforceRateLimit(\"resignMembership\"",
      250
    );

    const sections = readSource("sections.ts");
    assertTimedDirectoryEntry(sections, "getSectionMembersMerged");

    const checkout = readSource("paymentCheckoutCallables.ts");
    for (const fn of ["createTicketCheckoutSession", "createEventBookingCheckoutSession"]) {
      assertOnCallGuard(checkout, fn, `enforceRateLimit("${fn}"`, 300);
    }

    const reconciliation = readSource("paymentReconciliationCallable.ts");
    assertOnCallGuard(
      reconciliation,
      "reconcileMyCheckoutSessionOrders",
      "enforceRateLimit(\"reconcileMyCheckoutSessionOrders\"",
      300
    );

    const artifacts = readSource("paymentStripeArtifacts.ts");
    assertOnCallGuard(
      artifacts,
      "getMyTicketOrderStripeArtifactsBatch",
      "enforceRateLimit(\"getMyTicketOrderStripeArtifactsBatch\"",
      300
    );

    const templateSync = readSource("emailTemplateSync.ts");
    assertOnCallGuard(templateSync, "getTemplateSyncStatus", "enforceRateLimit(\"getTemplateSyncStatus\"", 300);

    const announcements = readSource("announcements.ts");
    for (const fn of [
      "getAnnouncementTemplates",
      "previewAnnouncementTemplate",
      "sendSectionAnnouncement",
      "retryAnnouncementPreparation",
      "getAnnouncementSendRecipients",
    ]) {
      assertOnCallGuard(announcements, fn, `enforceRateLimit("${fn}"`, 350);
    }

    const sectionFiles = readSource("sectionFiles.ts");
    for (const fn of [
      "requestSectionFileUpload",
      "finalizeSectionFileUpload",
      "listSectionFiles",
      "requestSectionFileDownload",
      "updateSectionFileMetadata",
      "requestSectionFileReplacement",
      "finalizeSectionFileReplacement",
      "cancelSectionFileReplacement",
      "deleteSectionFile",
    ]) {
      assertOnCallGuard(sectionFiles, fn, `requestContext(request, "${fn}"`, 450);
    }
  });

  it("keeps Stripe webhook signature verification in place", () => {
    const webhook = readSource("paymentWebhook.ts");
    expect(webhook).toContain("stripe-signature");
    expect(webhook).toContain("constructEvent(req.rawBody, signature,");
    expect(webhook).toContain("getPaymentWebhookEventByStripeEventId");
    expect(webhook).toContain("createPaymentWebhookEvent");

    const reconciliation = readSource("paymentReconciliationService.ts");
    expect(reconciliation).toContain("emitPaymentLifecycleNotification");
  });
});
