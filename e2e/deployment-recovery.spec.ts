import { expect, test, type BrowserContext, type Locator, type Page, type Route } from "@playwright/test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import { buildDeployments, type BuiltDeployment } from "./support/deploymentBuilds";
import { startDeploymentServer, type DeploymentServer } from "./support/deploymentServer";
import { fixture, installSyntheticTransport, type SyntheticTransportLedger } from "./performance/startup/fixture.mjs";

let actualApp: BuiltDeployment;
let localFixture: BuiltDeployment;
let cachedFixture: BuiltDeployment;
const fixtureStyles = { A: "", B: "" };
const servers = new Set<DeploymentServer>();
const recoveryHeading = (page: Page) => page.getByRole("heading", { name: "This page couldn’t load", exact: true });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  actualApp = await buildDeployments("app");
  localFixture = await buildDeployments("fixture");
  cachedFixture = await buildDeployments("fixture");
  // The inert fixture otherwise emits no CSS. These temporary build outputs
  // exercise both immutable resource types without changing its source or the
  // unchanged deployment-recovery builds above.
  for (const build of ["A", "B"] as const) {
    const css = `:root { --deployment-cache-build: ${build}; }\n`;
    const hash = createHash("sha256").update(css).digest("hex").slice(0, 8);
    const stylesheet = `/assets/cache-probe-${hash}.css`;
    fixtureStyles[build] = stylesheet;
    await writeFile(path.join(cachedFixture.directories[build], stylesheet.slice(1)), css);
    const index = path.join(cachedFixture.directories[build], "index.html");
    const html = await readFile(index, "utf8");
    await writeFile(index, html.replace("</head>", `<link rel="stylesheet" href="${stylesheet}" /></head>`));
  }
});
test.afterAll(async () => {
  await actualApp?.remove();
  await localFixture?.remove();
  await cachedFixture?.remove();
});
test.afterEach(async () => {
  for (const server of servers) await server.close();
  servers.clear();
});
test.beforeEach(async ({ context }) => {
  await context.route("**/*", route => {
    const host = new URL(route.request().url()).hostname;
    return ["localhost", "127.0.0.1", "[::1]"].includes(host) ? route.continue() : route.abort();
  });
  await context.routeWebSocket("**/*", socket => {
    if (["localhost", "127.0.0.1", "[::1]"].includes(new URL(socket.url()).hostname)) socket.connectToServer();
    else socket.close({ code: 1008, reason: "Only local fixture traffic is allowed" });
  });
});

async function serverFor(build: BuiltDeployment, cacheAssets = false) {
  const server = await startDeploymentServer(build.directories, { cacheAssets });
  servers.add(server);
  return server;
}
async function dismissCookies(page: Page) {
  const banner = page.getByRole("region", { name: "Cookies and browser storage", exact: true });
  if (await banner.isVisible()) await banner.getByRole("button", { name: "Decline preference cookies", exact: true }).click();
}
async function assertManualRecovery(page: Page) {
  await expect(recoveryHeading(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload page", exact: true })).toBeVisible();
  await expect(page.locator("body")).toContainText("Unsaved changes may be lost; check any recent save before trying it again.");
}
async function blockStorage(context: BrowserContext) {
  await context.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: undefined });
    for (const key of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, key, { configurable: true, get() { throw new DOMException("Local test storage blocked", "SecurityError"); } });
    }
  });
}

async function actualTaskAsset() {
  const files = (await readdir(path.join(actualApp.directories.A, "assets")))
    .filter(name => /^mui-task-.+\.js$/.test(name));
  expect(files).toHaveLength(1);
  return `/assets/${files[0]}`;
}

async function actualSectionAsset() {
  const files = (await readdir(path.join(actualApp.directories.A, "assets")))
    .filter(name => /^SectionDetail-.+\.js$/.test(name));
  expect(files).toHaveLength(1);
  return `/assets/${files[0]}`;
}
async function actualCommunicationsAsset() {
  const files = (await readdir(path.join(actualApp.directories.A, "assets")))
    .filter(name => /^SendAnnouncementPage-.+\.js$/.test(name));
  expect(files).toHaveLength(1);
  return `/assets/${files[0]}`;
}
async function actualDescriptionAsset() {
  const files = (await readdir(path.join(actualApp.directories.A, "assets")))
    .filter(name => /^EventDetailsContent-.+\.js$/.test(name));
  expect(files).toHaveLength(1);
  return `/assets/${files[0]}`;
}

const eventTaskPath = (task: "details" | "communications") =>
  `/sections/${fixture.sectionId}/manage/events/${fixture.eventId}?task=${task}`;
const communicationsReads = (ledger: SyntheticTransportLedger) => privateReadOperations(ledger)
  .filter(operation => ["getAnnouncementTemplates", "getAnnouncementDeliveryConfiguration", "getAnnouncementSendHistory"].includes(operation ?? ""));

async function openSyntheticAdminEvent(context: BrowserContext, page: Page, server: DeploymentServer) {
  const ledger: SyntheticTransportLedger = { synthetic: [], blocked: [] };
  await installSyntheticTransport(context, server.url, ledger, { journey: "admin", deployment: "recovery" });
  // Keep the shared startup fixture unchanged. This local adapter admits only
  // these read-only callable responses; all other requests still pass through
  // its explicit allowlist and nonlocal-traffic rejection.
  const origin = "https://europe-west2-demo-sodc-deployment-recovery.cloudfunctions.net";
  const reads: Record<string, unknown> = {
    getAnnouncementTemplates: { templates: [{ id: "55555555-5555-4555-8555-555555555555", name: "BULK: Synthetic event notice", updatedAt: "2026-01-01T12:00:00.000Z", requiredPersonalisation: [] }] },
    getAnnouncementDeliveryConfiguration: { siteDeliveryMode: "SIMULATION", replyToOptions: [], defaultReplyToAddressId: null, replyToFallbackSource: "service_default" },
    getAnnouncementSendHistory: { sends: [] },
  };
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const operation = url.pathname.slice(1);
    if (url.origin !== origin || !Object.hasOwn(reads, operation)) { await route.fallback(); return; }
    if (request.method() !== "POST" || JSON.stringify(request.postDataJSON()) !== JSON.stringify({ data: { sectionId: fixture.sectionId } })) {
      ledger.blocked.push({ method: request.method(), origin: url.origin, path: url.pathname, operation, reason: "unexpected-communications-read" });
      await route.abort("blockedbyclient"); return;
    }
    ledger.synthetic.push({ method: request.method(), origin: url.origin, path: url.pathname, operation });
    await route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }, body: JSON.stringify({ data: reads[operation] }) });
  });
  await page.goto(server.url + eventTaskPath("details"));
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(fixture.eventTitle);
  await expect(page.getByRole("tab", { name: "Event details", exact: true })).toHaveAttribute("aria-selected", "true");
  return ledger;
}

async function expectCommunicationsReady(page: Page) {
  await expect(page.getByRole("heading", { name: "Communications", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Template", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Section send history", exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
}

test("test server cleanup closes an unfinished loopback HTTP connection", async () => {
  const server = await startDeploymentServer(localFixture.directories);
  const endpoint = { host: "127.0.0.1", port: Number(new URL(server.url).port) };
  const socket = createConnection(endpoint);
  let closing: Promise<void> | undefined;
  try {
    await once(socket, "connect");
    const response = new Promise<string>((resolve, reject) => {
      let received = "";
      // Bound only this read. An idle socket timeout could close the unfinished
      // request later and accidentally make graceful-only cleanup pass.
      const timer = setTimeout(() => reject(new Error("Test server did not send an HTTP status line")), 2_000);
      const fail = (error: Error) => { clearTimeout(timer); reject(error); };
      const onData = (bytes: Buffer) => {
        received += bytes.toString();
        const end = received.indexOf("\r\n");
        if (end === -1) return;
        socket.off("data", onData);
        clearTimeout(timer);
        resolve(received.slice(0, end));
      };
      socket.on("data", onData);
      socket.once("error", fail);
      socket.once("end", () => fail(new Error("Test server ended before its HTTP status line")));
      socket.once("close", () => fail(new Error("Test server closed before its HTTP status line")));
    });
    // The response proves the server accepted this connection. The deliberately
    // unsent body keeps the HTTP request unfinished even after that response.
    socket.write("GET /__away HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1\r\n\r\n");
    expect(await response).toBe("HTTP/1.1 200 OK");
    expect(server.requests).toEqual([{ method: "GET", pathname: "/__away", build: "A", status: 200 }]);
    let closed = false;
    closing = server.close().then(() => { closed = true; });
    await expect.poll(() => closed, { timeout: 2_000, message: "Server cleanup must not wait for the browser to finish a request" }).toBe(true);
    await expect.poll(() => socket.destroyed, { timeout: 2_000 }).toBe(true);
    const probe = createConnection(endpoint);
    try {
      const outcome = new Promise<string>(resolve => {
        const timer = setTimeout(() => finish("timeout"), 2_000);
        function finish(value: string) { clearTimeout(timer); resolve(value); }
        probe.once("connect", () => finish("connected"));
        probe.once("error", (error: NodeJS.ErrnoException) => finish(error.code ?? "unknown-error"));
      });
      expect(await outcome).toBe("ECONNREFUSED");
    } finally { probe.destroy(); }
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally {
    socket.destroy();
    await (closing ?? server.close());
  }
});

test("actual event Communications loads only on first use and keeps drafts across task navigation", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const composer = await actualCommunicationsAsset();
  const ledger = await openSyntheticAdminEvent(context, page, server);
  expect(server.requests.filter(request => request.pathname === composer)).toHaveLength(0);
  expect(communicationsReads(ledger)).toEqual([]);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Unsaved event title");

  await page.getByRole("tab", { name: "Communications", exact: true }).click();
  await expectCommunicationsReady(page);
  expect(server.requests.filter(request => request.pathname === composer).map(request => request.status)).toEqual([200]);
  expect(communicationsReads(ledger).sort()).toEqual(["getAnnouncementDeliveryConfiguration", "getAnnouncementSendHistory", "getAnnouncementTemplates"]);
  await page.getByRole("textbox", { name: "Attendee name", exact: true }).fill("Draft audience name");
  await page.getByRole("tab", { name: "Event details", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("Unsaved event title");
  await page.getByRole("tab", { name: "Communications", exact: true }).click();
  await expectCommunicationsReady(page);
  await expect(page.getByRole("textbox", { name: "Attendee name", exact: true })).toHaveValue("Draft audience name");
  expect(server.requests.filter(request => request.pathname === composer)).toHaveLength(1);
  expect(ledger.blocked).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("an already-loaded actual Communications module uses each event's current audience and isolated draft across A to B to A", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const composer = await actualCommunicationsAsset();
  const ledger = await openSyntheticAdminEvent(context, page, server);
  const secondEventId = "66666666-6666-4666-8666-666666666666";
  const baseEvent = {
    section: { id: fixture.sectionId }, location: "Synthetic venue", guestOfHonour: null, sponsors: null,
    details: "Invented local cached-module regression fixture.",
    startDateTime: "2030-06-01T12:00:00.000Z", endDateTime: "2030-06-01T18:00:00.000Z",
    bookingStartDateTime: "2020-01-01T00:00:00.000Z", bookingEndDateTime: "2030-05-31T23:00:00.000Z",
    maxGuestsWithoutModeratorApproval: 2, updatedAt: "2026-01-01T12:00:00.000Z", ticketTypes: [],
  };
  const events = [
    { ...baseEvent, id: fixture.eventId, title: fixture.eventTitle },
    { ...baseEvent, id: secondEventId, title: "Synthetic second communications event" },
  ];
  const previews: Array<{ sectionId: string; eventAudience: { eventId: string; filters: Record<string, string>; recipientTarget?: "BOOKERS" } }> = [];
  const functionsOrigin = "https://europe-west2-demo-sodc-deployment-recovery.cloudfunctions.net";
  const queryUrl = "https://firebasedataconnect.googleapis.com/v1/projects/demo-sodc-deployment-recovery/locations/europe-west2/services/sodc-web-service/connectors/api:executeQuery";
  // This adapter extends only this test's invented data. The real SDK and
  // QueryClient still execute every read; no callable or component is mocked.
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.username || url.password || url.port) { await route.fallback(); return; }
    let operation: string | undefined;
    let result: unknown;
    const reply = async () => {
      ledger.synthetic.push({ method: request.method(), origin: url.origin, path: url.pathname, operation: operation! });
      await route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }, body: JSON.stringify({ data: result }) });
    };
    const refuse = async () => {
      ledger.blocked.push({ method: request.method(), origin: url.origin, path: url.pathname, operation: operation!, reason: "unexpected-two-event-read" });
      await route.abort("blockedbyclient");
    };
    if (url.origin + url.pathname === queryUrl && request.method() === "POST") {
      const body = request.postDataJSON();
      operation = body.operationName;
      if (url.searchParams.getAll("key").length > 1 || [...url.searchParams].some(([key, value]) => key !== "key" || value !== "demo-deployment-recovery")) { await refuse(); return; }
      if (operation === "GetEventsForSection") {
        if (JSON.stringify(body.variables) !== JSON.stringify({ sectionId: fixture.sectionId })) { await refuse(); return; }
        result = { section: { id: fixture.sectionId, events } };
      } else if (operation === "GetEventById" || operation === "ListEventBookingsForAdmin") {
        const key = operation === "GetEventById" ? "id" : "eventId";
        const event = events.find(item => item.id === body.variables?.[key]);
        if (!event || Object.keys(body.variables).length !== 1) { await refuse(); return; }
        result = { event: operation === "GetEventById" ? event : { id: event.id, bookings: [] } };
      } else { await route.fallback(); return; }
      await reply(); return;
    }
    if (url.origin === functionsOrigin && request.method() === "POST") {
      operation = url.pathname.slice(1);
      const data = request.postDataJSON().data;
      if (operation === "getOrganiserGuestList") {
        const event = events.find(item => item.id === data?.eventId);
        if (!event || Object.keys(data).length !== 1) { await refuse(); return; }
        result = { event: { id: event.id, title: event.title, bookingEndDateTime: event.bookingEndDateTime }, ticketTypes: [], guests: [] };
      } else if (operation === "previewEventAnnouncementAudience") {
        const audience = data?.eventAudience;
        const event = events.find(item => item.id === audience?.eventId);
        const filterKeys = ["attendeeName", "rank", "membershipStatus", "audience", "ticketType", "includesDinner", "includesSymposium", "accommodationRequested", "approvalStatus", "paymentState"];
        if (data?.sectionId !== fixture.sectionId || Object.keys(data).length !== 2 || !event ||
          !audience.filters || Object.keys(audience.filters).sort().join() !== [...filterKeys].sort().join() ||
          Object.values(audience.filters).some(value => typeof value !== "string") ||
          (audience.recipientTarget !== undefined && audience.recipientTarget !== "BOOKERS") ||
          Object.keys(audience).some(key => !["eventId", "filters", "recipientTarget"].includes(key))) { await refuse(); return; }
        previews.push(data);
        result = { eventTitle: event.title, fingerprint: `synthetic-${event.id}`, matchedTicketCount: 1,
          ...(audience.recipientTarget ? { recipientTarget: audience.recipientTarget } : {}),
          recipients: [{ name: `${event.id === fixture.eventId ? "First" : "Second"} event preview recipient`, email: "preview@example.invalid" }], skipped: [] };
      } else { await route.fallback(); return; }
      await reply(); return;
    }
    await route.fallback();
  });

  let documentLoads = 0;
  page.on("load", () => { documentLoads++; });
  const firstPath = eventTaskPath("communications") + "&recipientTarget=BOOKERS&audience.paymentState=UNPAID";
  await page.goto(server.url + firstPath);
  await expectCommunicationsReady(page);
  await expect(page.getByRole("heading", { name: "Booking owners", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Payment(?:\s|$)/ })).toHaveText("Unpaid");
  await page.getByRole("textbox", { name: "Attendee name", exact: true }).fill("Only the first event draft");
  await page.getByRole("button", { name: "Preview recipients", exact: true }).click();
  await expect(page.getByText("First event preview recipient — preview@example.invalid", { exact: true })).toBeVisible();
  expect(previews).toHaveLength(1);
  expect(previews[0]).toMatchObject({ sectionId: fixture.sectionId, eventAudience: { eventId: fixture.eventId, recipientTarget: "BOOKERS", filters: { attendeeName: "Only the first event draft", paymentState: "UNPAID" } } });

  // Follow real app links, then traverse their same-document browser history.
  // Reloading between events would discard the module cache and miss this bug.
  await page.getByRole("navigation", { name: "Event breadcrumbs", exact: true }).getByRole("link", { name: "Events", exact: true }).click();
  await page.getByRole("row").filter({ hasText: events[1].title }).getByRole("link", { name: "Event admin", exact: true }).click();
  await expect(page.getByRole("heading", { name: events[1].title, exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Communications", exact: true }).click();
  await expectCommunicationsReady(page);
  await expect(page.getByRole("heading", { name: "Event attendees", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Booking owners", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Attendee name", exact: true })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: /^Payment(?:\s|$)/ }).locator("..").locator("input")).toHaveValue("");
  await expect(page.getByText("First event preview recipient — preview@example.invalid", { exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Attendee name", exact: true }).fill("Only the second event draft");
  await page.getByRole("button", { name: "Preview recipients", exact: true }).click();
  await expect(page.getByText("Second event preview recipient — preview@example.invalid", { exact: true })).toBeVisible();
  expect(previews).toHaveLength(2);
  expect(previews[1]).toMatchObject({ sectionId: fixture.sectionId, eventAudience: { eventId: secondEventId, filters: { attendeeName: "Only the second event draft", paymentState: "" } } });
  expect(previews[1].eventAudience).not.toHaveProperty("recipientTarget");

  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(server.url + firstPath);
  await expectCommunicationsReady(page);
  await expect(page.getByRole("heading", { name: "Booking owners", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Attendee name", exact: true })).toHaveValue("Only the first event draft");
  await expect(page.getByRole("combobox", { name: /^Payment(?:\s|$)/ })).toHaveText("Unpaid");
  await expect(page.getByText("Second event preview recipient — preview@example.invalid", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Preview recipients", exact: true }).click();
  await expect(page.getByText("First event preview recipient — preview@example.invalid", { exact: true })).toBeVisible();
  expect(previews).toHaveLength(3);
  expect(previews[2]).toEqual(previews[0]);
  expect(documentLoads).toBe(1);
  expect(server.requests.filter(request => request.pathname === composer).map(request => request.status)).toEqual([200]);
  expect(ledger.blocked).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("a held actual Communications import leaves event navigation usable and does not mount after departure", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const composer = await actualCommunicationsAsset();
  const held = await holdSectionAsset(page, server, composer);
  try {
    const ledger = await openSyntheticAdminEvent(context, page, server);
    await page.getByRole("tab", { name: "Communications", exact: true }).click();
    await expect.poll(held.requests).toBe(1);
    await expect(page.getByRole("progressbar", { name: "Loading communications", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: fixture.eventTitle, exact: true })).toBeVisible();
    expect(communicationsReads(ledger)).toEqual([]);
    await page.getByRole("tab", { name: "Event details", exact: true }).click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Draft while code loads");
    held.release();
    await expect.poll(() => server.requests.filter(request => request.pathname === composer && request.status === 200).length).toBe(1);
    await afterTwoFrames(page);
    await expect(page.getByRole("heading", { name: "Communications", exact: true })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("Draft while code loads");
    expect(communicationsReads(ledger)).toEqual([]);
    await page.getByRole("tab", { name: "Communications", exact: true }).click();
    await expectCommunicationsReady(page);
    expect(held.requests()).toBe(1);
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally { held.release(); }
});

test("a missing actual Communications chunk keeps the workspace usable until manual Reload without writes", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const composer = await actualCommunicationsAsset();
  server.failAsset(composer);
  const ledger = await openSyntheticAdminEvent(context, page, server);
  let loads = 1;
  page.on("load", () => { loads++; });
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Draft survives failed panel");
  await page.getByRole("tab", { name: "Communications", exact: true }).click();
  await assertManualRecovery(page);
  await expect(page.getByRole("heading", { name: fixture.eventTitle, exact: true })).toBeVisible();
  expect(communicationsReads(ledger)).toEqual([]);
  await page.getByRole("tab", { name: "Event details", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("Draft survives failed panel");
  server.failAsset(null);
  await page.getByRole("tab", { name: "Communications", exact: true }).click();
  await assertManualRecovery(page);
  await afterTwoFrames(page);
  expect(server.requests.filter(request => request.pathname === composer).map(request => request.status)).toEqual([404]);
  expect(communicationsReads(ledger)).toEqual([]);
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expectCommunicationsReady(page);
  expect(loads).toBe(2);
  expect(server.requests.filter(request => request.pathname === composer).map(request => request.status)).toEqual([404, 200]);
  expect(ledger.blocked).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("retiring the actual administrator session while Communications code is held starts no composer reads", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const composer = await actualCommunicationsAsset();
  const held = await holdSectionAsset(page, server, composer);
  let importOutcome = "pending";
  let restartRoute: Route | undefined;
  const retiringSnapshots: string[] = [];
  page.on("console", message => {
    if (message.text().startsWith("SODC_COMMS_RETIREMENT:")) retiringSnapshots.push(message.text().slice("SODC_COMMS_RETIREMENT:".length));
  });
  page.on("requestfinished", request => { if (new URL(request.url()).pathname === composer) importOutcome = "completed"; });
  page.on("requestfailed", request => { if (new URL(request.url()).pathname === composer) importOutcome = "cancelled"; });
  await page.route(server.url + "/account", async route => {
    if (route.request().isNavigationRequest()) restartRoute = route;
    else await route.continue();
  });
  try {
    const ledger = await openSyntheticAdminEvent(context, page, server);
    const before = privateReadOperations(ledger);
    await page.evaluate(({ sectionName, eventTitle }) => {
      let retiring = false;
      new MutationObserver(() => {
        const text = document.body.innerText;
        if (text.includes("Account session ending")) retiring = true;
        if (retiring) console.log(`SODC_COMMS_RETIREMENT:${text.includes(sectionName) || text.includes(eventTitle) || text.includes("Draft announcement") ? "private" : "clear"}`);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, fixture);
    await page.getByRole("tab", { name: "Communications", exact: true }).click();
    await expect.poll(held.requests).toBe(1);
    await expect(page.getByRole("progressbar", { name: "Loading communications", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click({ noWaitAfter: true });
    await expect.poll(() => Boolean(restartRoute)).toBe(true);
    await expect.poll(() => retiringSnapshots).toContain("clear");
    held.release();
    await expect.poll(() => importOutcome).not.toBe("pending");
    expect(communicationsReads(ledger)).toEqual([]);
    expect(privateReadOperations(ledger)).toEqual(before);
    expect(retiringSnapshots).not.toContain("private");
    test.info().annotations.push({ type: "retired-composer-import", description: importOutcome === "completed"
      ? "The held composer chunk completed in the retiring document without mounting or making private reads."
      : "Replacement cancelled the held composer request; no completed-late claim is made." });
    await restartRoute!.fulfill({ contentType: "text/html", body: "<!doctype html><title>Local signed out</title><h1>Local administrator session ended</h1>" });
    restartRoute = undefined;
    await expect(page.getByRole("heading", { name: "Local administrator session ended", exact: true })).toBeVisible();
    expect(communicationsReads(ledger)).toEqual([]);
    expect(privateReadOperations(ledger)).toEqual(before);
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally {
    held.release();
    await restartRoute?.abort();
  }
});

const sectionLink = (page: Page) => page.locator(`a[href="/sections/${fixture.sectionId}"]`).last();
const privateReadOperations = (ledger: SyntheticTransportLedger) => ledger.synthetic
  .filter(entry => entry.origin === "https://firebasedataconnect.googleapis.com" || entry.origin.endsWith(".cloudfunctions.net"))
  .map(entry => entry.operation);
const afterTwoFrames = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function holdSectionAsset(page: Page, server: DeploymentServer, asset: string) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route(server.url + asset, async route => {
    requests++;
    await held;
    await route.continue();
  });
  return { release, requests: () => requests };
}

async function startSectionIntent(page: Page, link: Locator, intent: "hover" | "focus" | "pointer-down") {
  if (intent === "hover") await link.hover();
  else if (intent === "focus") {
    // Browser focus and Enter exercise the keyboard path, including the
    // production :focus-visible guard; no synthetic React event is invoked.
    await link.focus();
    await expect(link).toBeFocused();
    expect(await link.evaluate(element => element.matches(":focus-visible"))).toBe(true);
  } else {
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    // Cancel hover immediately so this path cannot pass merely because its
    // dwell timer eventually fires while the button is held.
    await page.mouse.move(0, 0);
  }
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`actual app keeps sign-in controls in the shared core in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const server = await serverFor(actualApp);
    const task = await actualTaskAsset();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.url);
    await expect(page.getByRole("heading", { name: "Royal Air Force | SODC", exact: true })).toBeVisible();
    await dismissCookies(page);
    expect(server.requests.filter(request => request.pathname === task)).toHaveLength(0);

    await page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click();
    const email = page.getByRole("textbox", { name: "Email", exact: true });
    await expect(email).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    await email.fill("local-reader@example.test");
    await expect(email).toBeFocused();
    expect(server.requests.filter(request => request.pathname === task)).toHaveLength(0);
    const outline = page.locator(".MuiOutlinedInput-notchedOutline").first();
    await expect(outline).toHaveCSS("border-style", "solid");
    expect((await email.boundingBox())!.width).toBeGreaterThan(100);
    const initialBackground = await page.locator("body").evaluate(element => getComputedStyle(element).backgroundColor);
    await page.getByRole("button", { name: /^Appearance:/ }).click();
    await page.getByRole("menuitem", { name: colorScheme === "light" ? /Dark/ : /Light/ }).click();
    await expect.poll(() => page.locator("body").evaluate(element => getComputedStyle(element).backgroundColor))
      .not.toBe(initialBackground);
    await expect(email).toHaveValue("local-reader@example.test");
    expect(server.requests.filter(request => request.pathname === task)).toHaveLength(0);
    expect(errors).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  });
}

async function openSyntheticMemberHome(context: BrowserContext, page: Page, server: DeploymentServer) {
  const ledger: SyntheticTransportLedger = { synthetic: [], blocked: [] };
  // The production A/B builds use only this fixed inert configuration. The
  // adapter never forwards reads to Firebase and refuses every mutation.
  await installSyntheticTransport(context, server.url, ledger, { journey: "member", deployment: "recovery" });
  await page.goto(server.url);
  await expect(page.getByRole("heading", { name: /^Welcome, Synthetic/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your sections", exact: true })).toBeVisible();
  await expect(page.locator(`a[href="/sections/${fixture.sectionId}"]`).last()).toBeVisible();
  await expect(page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first()).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  return ledger;
}

for (const intent of ["hover", "focus", "pointer-down"] as const) {
  test(`actual section ${intent} intent shares one pending import with navigation and does no private prefetch`, async ({ context, page }) => {
    const server = await serverFor(actualApp);
    const sectionAsset = await actualSectionAsset();
    const held = await holdSectionAsset(page, server, sectionAsset);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      const ledger = await openSyntheticMemberHome(context, page, server);
      const before = privateReadOperations(ledger);
      await afterTwoFrames(page);
      expect(held.requests()).toBe(0);
      expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
      const link = sectionLink(page);
      await startSectionIntent(page, link, intent);
      await expect.poll(held.requests).toBe(1);
      await expect(page).toHaveURL(server.url + "/");
      expect(privateReadOperations(ledger)).toEqual(before);
      await expect(recoveryHeading(page)).toHaveCount(0);

      if (intent === "focus") await link.press("Enter");
      else if (intent === "pointer-down") {
        await page.mouse.up();
        await link.click();
      }
      else await link.click();
      await expect(page).toHaveURL(`${server.url}/sections/${fixture.sectionId}`);
      await afterTwoFrames(page);
      expect(held.requests()).toBe(1);
      expect(privateReadOperations(ledger)).toEqual(before);
      held.release();
      await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toBeVisible();
      await expect(page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first()).toBeVisible();
      expect(held.requests()).toBe(1);
      expect(server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status)).toEqual([200]);
      expect(privateReadOperations(ledger)).toContain("getSectionForUser");
      expect(ledger.blocked).toEqual([]);
      expect(errors).toEqual([]);
      expect(server.acceptedBusinessWrites).toBe(0);
    } finally { held.release(); }
  });
}

test("actual completed abandoned section intent imports code without navigation or private reads", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const sectionAsset = await actualSectionAsset();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const ledger = await openSyntheticMemberHome(context, page, server);
  const before = privateReadOperations(ledger);
  expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
  const loaded = page.waitForResponse(response => new URL(response.url()).pathname === sectionAsset);
  await sectionLink(page).hover();
  expect((await loaded).status()).toBe(200);
  await page.mouse.move(0, 0);
  // networkidle includes completion of the imported module's dependency graph.
  await page.waitForLoadState("networkidle");
  await afterTwoFrames(page);
  await expect(page).toHaveURL(server.url + "/");
  await expect(page.getByRole("heading", { name: /^Welcome, Synthetic/ })).toBeVisible();
  expect(privateReadOperations(ledger)).toEqual(before);
  expect(server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status)).toEqual([200]);
  await expect(recoveryHeading(page)).toHaveCount(0);
  expect(ledger.blocked).toEqual([]);
  expect(errors).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test.describe("section navigation without hover", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("actual abandoned touch scroll on a Home section card downloads no code and does no navigation or private reads", async ({ context, page }) => {
    // The single-section fixture fits the taller mobile viewport. A compact
    // phone viewport gives the unchanged production Home real scroll overflow.
    const viewport = { width: 390, height: 600 };
    await page.setViewportSize(viewport);
    const server = await serverFor(actualApp);
    const sectionAsset = await actualSectionAsset();
    const errors: string[] = [];
    const observations: string[] = [];
    const marker = "SODC_SECTION_TOUCH_SCROLL:";
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.text().startsWith(marker)) observations.push(message.text().slice(marker.length));
    });
    const ledger = await openSyntheticMemberHome(context, page, server);
    await page.waitForLoadState("networkidle");
    const before = privateReadOperations(ledger);
    const requestsBefore = server.requests.filter(request => request.pathname.startsWith("/assets/"))
      .map(({ pathname, status }) => ({ pathname, status }));
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeGreaterThan(20);
    expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
    await page.evaluate(({ marker, sectionId, sectionName }) => {
      const card = [...document.querySelectorAll(`main a[href="/sections/${sectionId}"]`)].at(-1)!;
      card.addEventListener("pointerdown", event => {
        const pointer = event as PointerEvent;
        if (pointer.isTrusted && pointer.isPrimary && pointer.pointerType === "touch") console.log(marker + "touch-start");
      });
      card.addEventListener("pointercancel", event => {
        if (event.isTrusted) console.log(marker + "pointer-cancel");
      });
      document.addEventListener("click", event => {
        if (event.isTrusted) console.log(marker + "click");
      }, true);
      new MutationObserver(() => {
        if ([...document.querySelectorAll(".page-header")].some(element => element.textContent?.includes(sectionName))) {
          console.log(marker + "section-mounted");
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, { marker, sectionId: fixture.sectionId, sectionName: fixture.sectionName });
    const cdp = await context.newCDPSession(page);
    const scrolls: Array<{ before: number; after: number }> = [];
    const assetSnapshots: Array<Array<{ pathname: string; encodedBodySize: number }>> = [];
    const requestSnapshots: Array<Array<{ pathname: string; status: number }>> = [];
    const measurementStart = await page.evaluate(() => performance.now());
    try {
      for (let swipe = 0; swipe < 2; swipe++) {
        // Reset only the starting position. Each measured movement comes from
        // trusted browser touch input beginning on the real production card.
        await page.evaluate(() => window.scrollTo(0, 0));
        const link = sectionLink(page);
        await link.scrollIntoViewIfNeeded();
        await afterTwoFrames(page);
        const box = await link.boundingBox();
        expect(box).not.toBeNull();
        const x = box!.x + box!.width / 2;
        const y = box!.y + box!.height / 2;
        expect(y).toBeGreaterThan(200);
        expect(y).toBeLessThan(viewport.height);
        const beforeScroll = await page.evaluate(() => window.scrollY);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
        for (const distance of [8, 24, 60, 100, 150, 200]) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - distance, id: 1 }] });
          await afterTwoFrames(page);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(beforeScroll + 20);
        scrolls.push({ before: beforeScroll, after: await page.evaluate(() => window.scrollY) });
        await page.waitForLoadState("networkidle");
        await afterTwoFrames(page);
        await expect.poll(() => observations.filter(value => value === "touch-start").length).toBe(swipe + 1);
        expect(observations.filter(value => value === "pointer-cancel")).toHaveLength(swipe + 1);
        expect(observations).not.toContain("click");
        expect(observations).not.toContain("section-mounted");
        await expect(page).toHaveURL(server.url + "/");
        await expect(page.getByRole("heading", { name: /^Welcome, Synthetic/ })).toBeVisible();
        await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toHaveCount(0);
        expect(privateReadOperations(ledger)).toEqual(before);
        expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
        expect(ledger.blocked).toEqual([]);
        expect(errors).toEqual([]);
        expect(server.acceptedBusinessWrites).toBe(0);
        assetSnapshots.push(await page.evaluate(measurementStart => performance.getEntriesByType("resource")
          .map(entry => entry as PerformanceResourceTiming)
          .filter(entry => entry.startTime >= measurementStart && new URL(entry.name).pathname.startsWith("/assets/"))
          .map(entry => ({ pathname: new URL(entry.name).pathname, encodedBodySize: entry.encodedBodySize })), measurementStart));
        requestSnapshots.push(server.requests.filter(request => request.pathname.startsWith("/assets/"))
          .map(({ pathname, status }) => ({ pathname, status })));
        // Both the server request ledger and ResourceTiming must remain empty
        // beyond the settled page baseline, including deferred dependencies.
        expect(requestSnapshots[swipe]).toEqual(requestsBefore);
        expect(assetSnapshots[swipe]).toEqual([]);
        if (swipe === 1) {
          expect(requestSnapshots[1]).toEqual(requestSnapshots[0]);
          expect(assetSnapshots[1]).toEqual(assetSnapshots[0]);
        }
      }
      const assets = assetSnapshots[0];
      expect(assets).toEqual([]);
      await test.info().attach("abandoned-touch-scroll-assets", { contentType: "application/json", body: JSON.stringify({
        scope: "Zero new asset requests or response bodies during two abandoned touch scrolls after the page settled. No latency or field-transfer claim.",
        viewport, scrolls, observations, assets, encodedBodyBytesAfterEachSwipe: assetSnapshots.map(snapshot => snapshot.reduce((sum, asset) => sum + asset.encodedBodySize, 0)),
      }, null, 2) });
    } finally { await cdp.detach(); }
  });
  test("a cancelled trusted touch on a Sections-list card downloads no code, and a later tap still opens it once", async ({ context, page }) => {
    const server = await serverFor(actualApp);
    const sectionAsset = await actualSectionAsset();
    const errors: string[] = [];
    const observations: string[] = [];
    const marker = "SODC_SECTION_LIST_TOUCH:";
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.text().startsWith(marker)) observations.push(message.text().slice(marker.length));
    });
    const ledger = await openSyntheticMemberHome(context, page, server);
    await page.getByRole("link", { name: "Browse all sections", exact: true }).click();
    await expect(page).toHaveURL(server.url + "/sections");
    await expect(page.getByRole("heading", { name: "Sections", exact: true })).toBeVisible();
    const link = page.getByRole("main").locator(`a[href="/sections/${fixture.sectionId}"]:has(.MuiCardContent-root)`);
    await expect(link).toBeVisible();
    await page.waitForLoadState("networkidle");
    const before = privateReadOperations(ledger);
    const requestsBefore = server.requests.filter(request => request.pathname.startsWith("/assets/"))
      .map(({ pathname, status }) => ({ pathname, status }));
    expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
    await page.evaluate(({ marker, sectionId }) => {
      const card = [...document.querySelectorAll(`main a[href="/sections/${sectionId}"]`)].at(-1)!;
      for (const type of ["pointerdown", "pointercancel", "click"]) {
        card.addEventListener(type, event => {
          if (!event.isTrusted) return;
          if (type === "pointerdown") {
            const pointer = event as PointerEvent;
            if (!pointer.isPrimary || pointer.pointerType !== "touch") return;
          }
          console.log(marker + type);
        });
      }
    }, { marker, sectionId: fixture.sectionId });
    await link.scrollIntoViewIfNeeded();
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    const measurementStart = await page.evaluate(() => performance.now());
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box!.x + box!.width / 2, y: box!.y + box!.height / 2, id: 1 }] });
      await expect.poll(() => observations).toEqual(["pointerdown"]);
      // Guard against a touch-started dwell timer if touch-down ever stops
      // cancelling it. The normal touch-down path already clears this timer.
      await page.waitForTimeout(150);
      expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await expect.poll(() => observations).toEqual(["pointerdown", "pointercancel"]);
      await page.waitForLoadState("networkidle");
      await afterTwoFrames(page);
      await expect(page).toHaveURL(server.url + "/sections");
      await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toHaveCount(0);
      expect(privateReadOperations(ledger)).toEqual(before);
      expect(server.requests.filter(request => request.pathname.startsWith("/assets/"))
        .map(({ pathname, status }) => ({ pathname, status }))).toEqual(requestsBefore);
      const assets = await page.evaluate(measurementStart => performance.getEntriesByType("resource")
        .map(entry => entry as PerformanceResourceTiming)
        .filter(entry => entry.startTime >= measurementStart && new URL(entry.name).pathname.startsWith("/assets/"))
        .map(entry => ({ pathname: new URL(entry.name).pathname, encodedBodySize: entry.encodedBodySize })), measurementStart);
      expect(assets).toEqual([]);
      expect(observations).toEqual(["pointerdown", "pointercancel"]);
      expect(ledger.blocked).toEqual([]);
      expect(errors).toEqual([]);
      expect(server.acceptedBusinessWrites).toBe(0);

      await link.tap();
      await expect(page).toHaveURL(`${server.url}/sections/${fixture.sectionId}`);
      await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toBeVisible();
      expect(server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status)).toEqual([200]);
      expect(privateReadOperations(ledger)).toContain("getSectionForUser");
      expect(ledger.blocked).toEqual([]);
      expect(errors).toEqual([]);
      expect(server.acceptedBusinessWrites).toBe(0);
    } finally { await cdp.detach(); }
  });
  test("actual immediate touch navigation loads the section once", async ({ context, page }) => {
    const server = await serverFor(actualApp);
    const sectionAsset = await actualSectionAsset();
    const ledger = await openSyntheticMemberHome(context, page, server);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    expect(server.requests.filter(request => request.pathname === sectionAsset)).toHaveLength(0);
    await sectionLink(page).tap();
    await expect(page).toHaveURL(`${server.url}/sections/${fixture.sectionId}`);
    await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toBeVisible();
    await expect(page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first()).toBeVisible();
    expect(server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status)).toEqual([200]);
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  });
});

test("a failed section intent stays silent until navigation requires explicit module reload", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const sectionAsset = await actualSectionAsset();
  let loads = 0;
  const errors: string[] = [];
  page.on("load", () => { loads++; });
  page.on("pageerror", error => errors.push(error.message));
  const ledger = await openSyntheticMemberHome(context, page, server);
  const before = privateReadOperations(ledger);
  server.failAsset(sectionAsset);
  const failed = page.waitForResponse(response => new URL(response.url()).pathname === sectionAsset);
  await sectionLink(page).hover();
  expect((await failed).status()).toBe(404);
  await page.waitForLoadState("networkidle");
  await afterTwoFrames(page);
  await expect(page).toHaveURL(server.url + "/");
  await expect(recoveryHeading(page)).toHaveCount(0);
  expect(privateReadOperations(ledger)).toEqual(before);
  expect(errors).toEqual([]);
  expect(loads).toBe(1);
  // Chromium may fetch the failed URL once for Vite's dependency preload and
  // once for import(). Capture that bounded initial failure before navigation.
  const failures = server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status);
  expect(failures.length).toBeGreaterThanOrEqual(1);
  expect(failures.length).toBeLessThanOrEqual(2);
  expect(failures).toEqual(Array(failures.length).fill(404));

  // Making the URL available again must not turn click into an implicit retry.
  server.failAsset(null);
  await sectionLink(page).click();
  await assertManualRecovery(page);
  expect(new URL(page.url()).pathname).toBe(`/sections/${fixture.sectionId}`);
  expect(server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status)).toEqual(failures);
  expect(privateReadOperations(ledger)).toEqual(before);
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toBeVisible();
  expect(server.requests.filter(request => request.pathname === sectionAsset).map(request => request.status)).toEqual([...failures, 200]);
  expect(loads).toBe(2);
  expect(ledger.blocked).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("retiring the actual member session while the section import is held starts no private section work", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const sectionAsset = await actualSectionAsset();
  const held = await holdSectionAsset(page, server, sectionAsset);
  let importOutcome = "pending";
  const retiringSnapshots: string[] = [];
  page.on("console", message => {
    if (message.text().startsWith("SODC_SECTION_RETIREMENT:")) retiringSnapshots.push(message.text().slice("SODC_SECTION_RETIREMENT:".length));
  });
  page.on("requestfinished", request => {
    if (new URL(request.url()).pathname === sectionAsset) importOutcome = "completed";
  });
  page.on("requestfailed", request => {
    if (new URL(request.url()).pathname === sectionAsset) importOutcome = "cancelled";
  });
  let restartRoute: Route | undefined;
  // Keep the retiring document observable instead of letting a fresh document's
  // intentionally re-seeded synthetic account hide an old-document regression.
  await page.route(server.url + "/account", async route => {
    if (route.request().isNavigationRequest()) restartRoute = route;
    else await route.continue();
  });
  try {
    const ledger = await openSyntheticMemberHome(context, page, server);
    const before = privateReadOperations(ledger);
    // Observe the old DOM before retirement. Playwright evaluation and locator
    // calls can wait for a pending document navigation, so this native observer
    // reports only clear/private markers throughout that otherwise hidden gap.
    await page.evaluate(({ sectionName, eventTitle }) => {
      let retiring = false;
      new MutationObserver(() => {
        const text = document.body.innerText;
        if (text.includes("Account session ending")) retiring = true;
        if (retiring) console.log(`SODC_SECTION_RETIREMENT:${text.includes(sectionName) || text.includes(eventTitle) ? "private" : "clear"}`);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, fixture);
    await sectionLink(page).hover();
    await expect.poll(held.requests).toBe(1);
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click({ noWaitAfter: true });
    await expect.poll(() => Boolean(restartRoute)).toBe(true);
    await expect.poll(() => retiringSnapshots).toContain("clear");
    expect(retiringSnapshots).not.toContain("private");
    held.release();
    await expect.poll(() => importOutcome).not.toBe("pending");
    expect(privateReadOperations(ledger)).toEqual(before);
    expect(retiringSnapshots).not.toContain("private");
    test.info().annotations.push({ type: "retired-import", description: importOutcome === "completed"
      ? "The held chunk request completed while replacement was pending; no section work was observed."
      : "The document replacement cancelled the held import; no completed-late claim is made." });
    await restartRoute!.fulfill({ contentType: "text/html", body: "<!doctype html><title>Local signed out</title><h1>Local session ended</h1>" });
    restartRoute = undefined;
    await expect(page.getByRole("heading", { name: "Local session ended", exact: true })).toBeVisible();
    expect(retiringSnapshots).not.toContain("private");
    expect(privateReadOperations(ledger)).toEqual(before);
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally {
    held.release();
    await restartRoute?.abort();
  }
});

test("actual first About renders preloaded Markdown without a Suspense retry floor and reuses only its code", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const description = await actualDescriptionAsset();
  const ledger = await openSyntheticMemberHome(context, page, server);
  expect(server.requests.filter(request => request.pathname === description)).toHaveLength(0);
  await sectionLink(page).click();
  const eventLink = page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first();
  await expect(eventLink).toBeVisible();
  expect(server.requests.filter(request => request.pathname === description)).toHaveLength(0);

  let releaseRead!: () => void;
  const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
  let heldReads = 0;
  const localAssets = new Set<string>();
  page.on("request", request => {
    if (request.url().startsWith(server.url + "/assets/")) localAssets.add(request.url());
  });
  page.on("requestfinished", request => { localAssets.delete(request.url()); });
  page.on("requestfailed", request => { localAssets.delete(request.url()); });
  // Hold only the exact invented event reads. This lets the real import and
  // dependency evaluation finish before the metadata makes About render.
  await context.route("https://europe-west2-demo-sodc-deployment-recovery.cloudfunctions.net/*", async route => {
    const request = route.request();
    const operation = new URL(request.url()).pathname.slice(1);
    const data = request.method() === "POST" ? request.postDataJSON()?.data : null;
    if ((operation === "getEventForUser" && data?.eventId === fixture.eventId) ||
      (operation === "getSectionForUser" && data?.sectionId === fixture.sectionId && data?.content === "EVENT" && data?.eventId === fixture.eventId)) {
      heldReads++;
      await readGate;
    }
    await route.fallback();
  });
  type Readiness = { heroAt: number | null; descriptionAt: number | null };
  await page.evaluate(({ title, eventPath }) => {
    const observation: Readiness = { heroAt: null, descriptionAt: null };
    (window as typeof window & { descriptionReadiness: Readiness }).descriptionReadiness = observation;
    const inspect = () => {
      if (location.pathname !== eventPath) return;
      const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")];
      if (![...document.querySelectorAll("h2")].some(element => element.textContent === title)) return;
      observation.heroAt ??= performance.now();
      if (headings.some(element => element.textContent === "Event details") &&
        headings.some(element => element.textContent === "Synthetic programme") &&
        document.querySelector("main")?.textContent?.includes("Closing remarks")) {
        observation.descriptionAt ??= performance.now();
      }
    };
    new MutationObserver(inspect).observe(document.body, { subtree: true, childList: true, characterData: true });
  }, { title: fixture.eventTitle, eventPath: `/sections/${fixture.sectionId}/events/${fixture.eventId}` });
  try {
    await eventLink.click();
    await expect.poll(() => heldReads).toBeGreaterThan(0);
    await expect.poll(() => server.requests.filter(request => request.pathname === description && request.status === 200).length).toBe(1);
    await expect.poll(() => localAssets.size).toBe(0);
    await afterTwoFrames(page);
    releaseRead();
    await expect(page.getByRole("heading", { name: "Synthetic programme", exact: true })).toBeVisible();
    await expect(page.getByText("Closing remarks", { exact: true })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Loading event details", exact: true })).toHaveCount(0);
    const observation = await page.evaluate(() => (window as typeof window & { descriptionReadiness: Readiness }).descriptionReadiness);
    expect(observation.heroAt).not.toBeNull();
    expect(observation.descriptionAt).not.toBeNull();
    const gap = observation.descriptionAt! - observation.heroAt!;
    // An unthrottled, local rendering regression bound, not a live-page SLA.
    // The old fulfilled-promise React.lazy path still waits about 300 ms here.
    expect(gap).toBeLessThan(200);
    test.info().annotations.push({ type: "preloaded-description-gap-ms", description: gap.toFixed(1) });
    await page.getByRole("tab", { name: "Book", exact: true }).click();
    await expect(page.getByText("Synthetic member ticket", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "About", exact: true }).click();
    await expect(page.getByText("Closing remarks", { exact: true })).toBeVisible();
    expect(server.requests.filter(request => request.pathname === description).map(request => request.status)).toEqual([200]);
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally { releaseRead(); }
});

test("a held actual description import leaves navigation usable and does not reveal content after departure", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const description = await actualDescriptionAsset();
  const held = await holdSectionAsset(page, server, description);
  try {
    const ledger = await openSyntheticMemberHome(context, page, server);
    await page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first().click();
    await expect.poll(held.requests).toBe(1);
    await expect(page.getByRole("tabpanel", { name: "About", exact: true }).getByRole("heading", { name: fixture.eventTitle, exact: true })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Loading event details", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Book", exact: true }).click();
    await expect(page.getByText("Synthetic member ticket", { exact: true })).toBeVisible();
    const reads = privateReadOperations(ledger);
    held.release();
    await expect.poll(() => server.requests.filter(request => request.pathname === description && request.status === 200).length).toBe(1);
    await afterTwoFrames(page);
    await expect(page.getByRole("heading", { name: "Event details", exact: true })).toHaveCount(0);
    await expect(page.getByText("Closing remarks", { exact: true })).toHaveCount(0);
    expect(privateReadOperations(ledger)).toEqual(reads);
    await page.getByRole("tab", { name: "About", exact: true }).click();
    await expect(page.getByText("Closing remarks", { exact: true })).toBeVisible();
    expect(held.requests()).toBe(1);
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally { held.release(); }
});

test("a missing actual description chunk keeps event navigation usable and requires explicit Reload", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const description = await actualDescriptionAsset();
  server.failAsset(description);
  const ledger = await openSyntheticMemberHome(context, page, server);
  let loads = 1;
  page.on("load", () => { loads++; });
  await page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first().click();
  await assertManualRecovery(page);
  await expect(page.getByRole("tabpanel", { name: "About", exact: true }).getByRole("heading", { name: fixture.eventTitle, exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Book", exact: true }).click();
  await expect(page.getByText("Synthetic member ticket", { exact: true })).toBeVisible();
  const failures = server.requests.filter(request => request.pathname === description).map(request => request.status);
  expect(failures.length).toBeGreaterThanOrEqual(1);
  expect(failures.length).toBeLessThanOrEqual(2);
  expect(failures).toEqual(Array(failures.length).fill(404));
  server.failAsset(null);
  await page.getByRole("tab", { name: "About", exact: true }).click();
  await assertManualRecovery(page);
  await afterTwoFrames(page);
  expect(server.requests.filter(request => request.pathname === description).map(request => request.status)).toEqual(failures);
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.getByText("Closing remarks", { exact: true })).toBeVisible();
  expect(loads).toBe(2);
  expect(server.requests.filter(request => request.pathname === description).map(request => request.status)).toEqual([...failures, 200]);
  expect(ledger.blocked).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("retiring the actual member session while description code is held never reveals the retired description", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const description = await actualDescriptionAsset();
  const held = await holdSectionAsset(page, server, description);
  let importOutcome = "pending";
  const retiringSnapshots: string[] = [];
  const marker = "SODC_DESCRIPTION_RETIREMENT:";
  page.on("console", message => {
    if (message.text().startsWith(marker)) retiringSnapshots.push(message.text().slice(marker.length));
  });
  page.on("requestfinished", request => {
    if (new URL(request.url()).pathname === description) importOutcome = "completed";
  });
  page.on("requestfailed", request => {
    if (new URL(request.url()).pathname === description) importOutcome = "cancelled";
  });
  let restartRoute: Route | undefined;
  await page.route(server.url + "/account", async route => {
    if (route.request().isNavigationRequest()) restartRoute = route;
    else await route.continue();
  });
  try {
    const ledger = await openSyntheticMemberHome(context, page, server);
    await page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first().click();
    await expect.poll(held.requests).toBe(1);
    await expect(page.getByRole("progressbar", { name: "Loading event details", exact: true })).toBeVisible();
    const before = privateReadOperations(ledger);
    await page.evaluate(({ marker, title }) => {
      let retiring = false;
      new MutationObserver(() => {
        const text = document.body.innerText;
        if (text.includes("Account session ending")) retiring = true;
        if (retiring) console.log(marker + (text.includes(title) || text.includes("Closing remarks") ? "private" : "clear"));
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, { marker, title: fixture.eventTitle });
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click({ noWaitAfter: true });
    await expect.poll(() => Boolean(restartRoute)).toBe(true);
    await expect.poll(() => retiringSnapshots).toContain("clear");
    expect(retiringSnapshots).not.toContain("private");
    held.release();
    await expect.poll(() => importOutcome).not.toBe("pending");
    expect(privateReadOperations(ledger)).toEqual(before);
    expect(retiringSnapshots).not.toContain("private");
    test.info().annotations.push({ type: "retired-description-import", description: importOutcome === "completed"
      ? "Description code completed in the retiring document without revealing the retired content."
      : "Document replacement cancelled the held import; no completed-late claim is made." });
    await restartRoute!.fulfill({ contentType: "text/html", body: "<!doctype html><title>Local signed out</title><h1>Local member session ended</h1>" });
    restartRoute = undefined;
    await expect(page.getByRole("heading", { name: "Local member session ended", exact: true })).toBeVisible();
    expect(privateReadOperations(ledger)).toEqual(before);
    expect(retiringSnapshots).not.toContain("private");
    expect(ledger.blocked).toEqual([]);
    expect(server.acceptedBusinessWrites).toBe(0);
  } finally {
    held.release();
    await restartRoute?.abort();
  }
});

test("actual member first use loads styled deferred event controls once", async ({ context, page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  const server = await serverFor(actualApp);
  const task = await actualTaskAsset();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const ledger = await openSyntheticMemberHome(context, page, server);
  expect(server.requests.filter(request => request.pathname === task)).toHaveLength(0);

  await page.locator(`a[href="/sections/${fixture.sectionId}"]`).last().click();
  await expect(page).toHaveURL(`${server.url}/sections/${fixture.sectionId}`);
  await expect(page.locator(".page-header").getByText(fixture.sectionName, { exact: true })).toBeVisible();
  const eventLink = page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first();
  await expect(eventLink).toBeVisible();
  expect(server.requests.filter(request => request.pathname === task).map(request => request.status)).toEqual([200]);
  await eventLink.click();
  const tabs = page.getByRole("tablist", { name: "Event information", exact: true });
  const about = tabs.getByRole("tab", { name: "About", exact: true });
  const book = tabs.getByRole("tab", { name: "Book", exact: true });
  await expect(about).toHaveAttribute("aria-selected", "true");
  await expect(about).toHaveCSS("text-transform", "uppercase");
  expect((await about.boundingBox())!.height).toBeGreaterThan(30);
  await expect(tabs).toHaveCSS("display", "flex");

  const initialBackground = await page.locator("body").evaluate(element => getComputedStyle(element).backgroundColor);
  await page.getByRole("button", { name: /^Appearance:/ }).click();
  await page.getByRole("menuitem", { name: /Dark/ }).click();
  await expect.poll(() => page.locator("body").evaluate(element => getComputedStyle(element).backgroundColor))
    .not.toBe(initialBackground);
  await expect(about).toHaveCSS("text-transform", "uppercase");
  await about.focus();
  await about.press("ArrowRight");
  await expect(book).toBeFocused();
  await book.press("Enter");
  await expect(book).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("radio").first()).toBeVisible();
  await expect(page.getByText("Synthetic member ticket", { exact: true })).toBeVisible();
  expect(server.requests.filter(request => request.pathname === task).map(request => request.status)).toEqual([200]);
  expect(ledger.blocked).toEqual([]);
  expect(errors).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("a missing actual deferred event-control chunk requires explicit reload", async ({ context, page }) => {
  const server = await serverFor(actualApp);
  const task = await actualTaskAsset();
  let loads = 0;
  page.on("load", () => { loads++; });
  const ledger = await openSyntheticMemberHome(context, page, server);
  expect(server.requests.filter(request => request.pathname === task)).toHaveLength(0);
  server.failAsset(task);
  await page.locator(`a[href="/sections/${fixture.sectionId}"]`).last().click();
  await assertManualRecovery(page);
  expect(new URL(page.url()).pathname).toBe(`/sections/${fixture.sectionId}`);
  expect(loads).toBe(1);
  // The dependency preload and the section's import can each request the
  // failed asset. Keep both browser patterns bounded without requiring either.
  const failures = server.requests.filter(request => request.pathname === task).map(request => request.status);
  expect(failures.length).toBeGreaterThanOrEqual(1);
  expect(failures.length).toBeLessThanOrEqual(2);
  expect(failures).toEqual(Array(failures.length).fill(404));
  server.failAsset(null);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page).toHaveURL(`${server.url}/sections/${fixture.sectionId}`);
  await expect(page.locator(`a[href="/sections/${fixture.sectionId}/events/${fixture.eventId}"]`).first()).toBeVisible();
  expect(loads).toBe(2);
  expect(server.requests.filter(request => request.pathname === task).map(request => request.status)).toEqual([...failures, 200]);
  expect(ledger.blocked).toEqual([]);
  expect(server.acceptedBusinessWrites).toBe(0);
});

for (const responseMode of ["404", "html200"] as const) {
  test(`actual app A→B: obsolete lazy asset ${responseMode}, explicit reload and history`, async ({ page }) => {
    const server = await serverFor(actualApp);
    server.missingAssets(responseMode);
    let loads = 0;
    page.on("load", () => { loads++; });
    await page.goto(server.url + "/account");
    await expect(page.getByRole("main").getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await dismissCookies(page);
    expect(server.requests.some(request => request.pathname === actualApp.featureAssets.A)).toBe(false);
    expect(server.requests.some(request => request.pathname === actualApp.entries.A)).toBe(true);
    server.publish("B");
    await page.getByRole("link", { name: "Forgot password?", exact: true }).click();
    await assertManualRecovery(page);
    expect(new URL(page.url()).pathname).toBe("/account/reset-password");
    expect(loads).toBe(1);
    expect(server.requests.filter(request => request.pathname === actualApp.featureAssets.A).map(request => request.status)).toEqual([responseMode === "404" ? 404 : 200]);
    await page.getByRole("button", { name: "Reload page", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Reset your password — build B", exact: true })).toBeVisible();
    expect(loads).toBe(2);
    expect(server.requests.some(request => request.pathname === actualApp.entries.B && request.status === 200)).toBe(true);
    expect(server.requests.some(request => request.pathname === actualApp.featureAssets.B && request.status === 200)).toBe(true);
    // Actual history may restore A or use the current document. Both remain bounded and recoverable.
    await page.goBack();
    await expect(page.getByRole("main").getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await page.goForward();
    await expect.poll(async () => (await recoveryHeading(page).isVisible()) || (await page.getByRole("heading", { name: "Reset your password — build B", exact: true }).isVisible())).toBe(true);
    if (await recoveryHeading(page).isVisible()) {
      test.info().annotations.push({ type: "history", description: "History returned obsolete document A; explicit reload recovered B again." });
      await page.getByRole("button", { name: "Reload page", exact: true }).click();
    } else test.info().annotations.push({ type: "history", description: "History used current document B; no additional recovery was needed." });
    await expect(page.getByRole("heading", { name: "Reset your password — build B", exact: true })).toBeVisible();
    expect(server.acceptedBusinessWrites).toBe(0);
  });
}

test("blocked persistence still supports manual A→B recovery and preserves path/query/fragment", async ({ page, context }) => {
  await blockStorage(context);
  const server = await serverFor(localFixture);
  let loads = 0;
  page.on("load", () => { loads++; });
  await page.goto(server.url + "/fixture?account=alpha");
  await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
  server.publish("B");
  await page.getByRole("link", { name: "Open lazy feature", exact: true }).click();
  await assertManualRecovery(page);
  const destination = new URL(page.url());
  expect(destination.pathname + destination.search + destination.hash).toBe("/fixture/feature?account=alpha&from=upgrade#review");
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lazy feature build B", exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe(destination.pathname + destination.search + destination.hash);
  expect(loads).toBe(2);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("an unavailable chunk in the same build stays bounded until an explicit reload succeeds", async ({ page }) => {
  const server = await serverFor(localFixture);
  let loads = 0;
  page.on("load", () => { loads++; });
  await page.goto(server.url + "/fixture?account=alpha");
  await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
  server.failAsset(localFixture.featureAssets.A);
  await page.getByRole("link", { name: "Open lazy feature", exact: true }).click();
  await assertManualRecovery(page);
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await assertManualRecovery(page);
  expect(loads).toBe(2);
  expect(server.requests.filter(request => request.pathname === localFixture.featureAssets.A && request.status === 404)).toHaveLength(2);
  server.failAsset(null);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lazy feature build A", exact: true })).toBeVisible();
  expect(loads).toBe(3);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("an offline lazy import presents recovery without a reload loop or side effect", async ({ page, context }) => {
  const server = await serverFor(localFixture);
  let loads = 0;
  page.on("load", () => { loads++; });
  await page.goto(server.url + "/fixture?account=alpha");
  await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
  server.publish("B");
  await context.setOffline(true);
  await page.getByRole("link", { name: "Open lazy feature", exact: true }).click();
  await assertManualRecovery(page);
  expect(loads).toBe(1);
  await context.setOffline(false);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lazy feature build B", exact: true })).toBeVisible();
  expect(loads).toBe(2);
  expect(server.acceptedBusinessWrites).toBe(0);
});

test("uncertain local save, private draft and account switch never replay a business write during upgrade", async ({ page }) => {
  const server = await serverFor(localFixture);
  let loads = 0;
  page.on("load", () => { loads++; });
  await page.goto(server.url + "/fixture/draft?account=alpha");
  await page.getByRole("textbox", { name: "Local draft", exact: true }).fill("ALPHA PRIVATE UNSAVED DRAFT");
  await page.getByRole("button", { name: "Save locally", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Save result unknown");
  expect(server.acceptedBusinessWrites).toBe(1);
  server.publish("B");
  await page.getByRole("link", { name: "Open lazy feature", exact: true }).click();
  await assertManualRecovery(page);
  expect(server.acceptedBusinessWrites).toBe(1);
  const dialogPromise = page.waitForEvent("dialog");
  const reloadClick = page.getByRole("button", { name: "Reload page", exact: true }).click();
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await reloadClick;
  await assertManualRecovery(page);
  await expect(page.locator("body")).toContainText("Current account: Alpha");
  await expect(page.locator("body")).toContainText("Session active");
  expect(loads).toBe(1);
  expect(server.acceptedBusinessWrites).toBe(1);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Local draft", exact: true })).toHaveValue("ALPHA PRIVATE UNSAVED DRAFT");
  await expect(page.getByRole("status")).toContainText("Save result unknown");
  // An uncertain journal entry survives editor remount and does not issue another POST.
  await page.getByRole("button", { name: "Save locally", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Save result unknown");
  expect(server.acceptedBusinessWrites).toBe(1);
  await page.goForward();
  await assertManualRecovery(page);
  await page.getByRole("button", { name: "Switch to Beta", exact: true }).click();
  await expect(page.locator("body")).toContainText("Current account: Beta");
  await expect(page.locator("body")).not.toContainText("ALPHA PRIVATE UNSAVED DRAFT");
  await expect(page.locator("body")).not.toContainText("Current account: Alpha");
  await assertManualRecovery(page);
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lazy feature build B", exact: true })).toBeVisible();
  await expect(page.locator("body")).toContainText("Current account: Beta");
  await page.getByRole("link", { name: "Draft", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Local draft", exact: true })).toHaveValue("");
  expect(server.acceptedBusinessWrites).toBe(1);
  expect(server.requests.filter(request => request.method === "POST")).toHaveLength(1);
});

test("a genuinely browser-cached A document still offers manual recovery after B removes its lazy asset", async ({ browser }) => {
  const server = await serverFor(localFixture);
  // Routing disables HTTP cache. This separate context deliberately has no routes;
  // the fixture HTML's restrictive CSP permits only itself, and no Auth SDK runs.
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    await context.addInitScript(() => {
      window.addEventListener("pageshow", event => {
        if (event.persisted) console.log(`SODC_DEPLOYMENT_CACHE_RESTORE:${document.body.textContent?.includes("Shell build A") ? "A" : "other"}`);
      });
    });
    const page = await context.newPage();
    const restored: string[] = [];
    const remoteRequests: string[] = [];
    page.on("console", message => {
      if (message.text().startsWith("SODC_DEPLOYMENT_CACHE_RESTORE:")) restored.push(message.text().slice("SODC_DEPLOYMENT_CACHE_RESTORE:".length));
    });
    page.on("request", request => {
      if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url()).hostname)) remoteRequests.push(new URL(request.url()).origin);
    });
    await page.goto(server.url + "/fixture?account=alpha");
    await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
    expect(server.requests.some(request => request.pathname === localFixture.featureAssets.A)).toBe(false);
    await page.goto(server.url + "/__away");
    await expect(page.getByText("Local away page", { exact: true })).toBeVisible();
    server.publish("B");
    await page.goBack({ waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
    await expect.poll(() => restored).toContain("A");
    await expect(page.locator("body")).toContainText("Shell build A");
    await page.getByRole("link", { name: "Open lazy feature", exact: true }).click();
    await assertManualRecovery(page);
    expect(server.requests.some(request => request.pathname === localFixture.featureAssets.A && request.status === 404)).toBe(true);
    await page.getByRole("button", { name: "Reload page", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Lazy feature build B", exact: true })).toBeVisible();
    expect(server.acceptedBusinessWrites).toBe(0);
    expect(remoteRequests).toEqual([]);
  } finally { await context.close(); }
});

test("immutable emitted JS and CSS survive full navigation while HTML, deep links and the manifest revalidate", async ({ browser }) => {
  const server = await serverFor(cachedFixture, true);
  // Playwright request routing disables the HTTP cache. This context has no
  // interception, no Auth SDK and the fixture's self-only meta CSP.
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const remoteRequests: string[] = [];
    page.on("request", request => {
      if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url()).hostname)) remoteRequests.push(new URL(request.url()).origin);
    });
    const entryResponse = page.waitForResponse(response => new URL(response.url()).pathname === cachedFixture.entries.A);
    const styleResponse = page.waitForResponse(response => new URL(response.url()).pathname === fixtureStyles.A);
    const first = await page.goto(server.url + "/fixture?account=alpha&visit=first");
    await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
    expect(await (await entryResponse).headerValue("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await (await styleResponse).headerValue("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await first?.headerValue("cache-control")).toBe("no-cache");
    expect(await first?.headerValue("x-content-type-options")).toBe("nosniff");
    expect(await first?.headerValue("x-frame-options")).toBe("DENY");
    expect(await first?.headerValue("content-security-policy")).toContain("object-src 'none'");
    const loadedAssets = server.requests.filter(request => request.pathname.startsWith("/assets/") && request.status === 200).map(request => request.pathname);
    expect(loadedAssets).toContain(cachedFixture.entries.A);
    expect(loadedAssets).toContain(fixtureStyles.A);
    const before = server.requests.length;
    const second = await page.goto(server.url + "/fixture/draft?account=alpha&visit=second");
    await expect(page.getByRole("textbox", { name: "Local draft", exact: true })).toHaveValue("");
    expect(await second?.headerValue("cache-control")).toBe("no-cache");
    expect(server.requests.slice(before).filter(request => loadedAssets.includes(request.pathname))).toEqual([]);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--deployment-cache-build").trim())).toBe("A");
    const manifest = await page.evaluate(async () => {
      const response = await fetch("/deployment-manifest.json");
      return { status: response.status, cache: response.headers.get("cache-control"), hardening: response.headers.get("x-content-type-options"), value: await response.json() };
    });
    expect(manifest.status).toBe(200);
    expect(manifest.cache).toBe("no-cache");
    expect(manifest.hardening).toBe("nosniff");
    expect(manifest.value.schemaVersion).toBe("sodc-deployment-manifest/v1");
    expect(server.requests.filter(request => request.pathname.startsWith("/fixture")).map(request => request.status)).toEqual([200, 200]);
    expect(server.acceptedBusinessWrites).toBe(0);
    expect(remoteRequests).toEqual([]);
  } finally { await context.close(); }
});

test("exact build asset rules allow upgrade recovery and rollback after an obsolete lazy asset returned 404", async ({ browser }) => {
  const server = await serverFor(cachedFixture, true);
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const remoteRequests: string[] = [];
    page.on("request", request => {
      if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url()).hostname)) remoteRequests.push(new URL(request.url()).origin);
    });
    await page.goto(server.url + "/fixture?account=alpha&phase=A");
    await expect(page.getByRole("heading", { name: "Local fixture home", exact: true })).toBeVisible();
    expect(server.requests.some(request => request.pathname === cachedFixture.featureAssets.A)).toBe(false);
    server.publish("B");
    const obsoleteResponse = page.waitForResponse(response => new URL(response.url()).pathname === cachedFixture.featureAssets.A);
    await page.getByRole("link", { name: "Open lazy feature", exact: true }).click();
    await assertManualRecovery(page);
    const missing = await obsoleteResponse;
    expect(missing.status()).toBe(404);
    expect(await missing.headerValue("cache-control")).toBe("no-cache");
    expect(await missing.headerValue("content-type")).not.toContain("text/html");
    await page.getByRole("button", { name: "Reload page", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Lazy feature build B", exact: true })).toBeVisible();
    expect(server.requests.some(request => request.pathname === cachedFixture.entries.B && request.status === 200)).toBe(true);
    expect(server.requests.some(request => request.pathname === cachedFixture.featureAssets.B && request.status === 200)).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--deployment-cache-build").trim())).toBe("B");
    server.publish("A");
    await page.goto(server.url + "/fixture/feature?account=alpha&phase=rollback");
    await expect(page.getByRole("heading", { name: "Lazy feature build A", exact: true })).toBeVisible();
    expect(server.requests.filter(request => request.pathname === cachedFixture.featureAssets.A).map(request => request.status)).toEqual([404, 200]);
    // The old missing URL revalidates; A's already-present assets can be reused.
    expect(server.requests.filter(request => request.pathname === cachedFixture.entries.A && request.status === 200)).toHaveLength(1);
    expect(server.requests.filter(request => request.pathname === fixtureStyles.A && request.status === 200)).toHaveLength(1);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--deployment-cache-build").trim())).toBe("A");
    expect(server.acceptedBusinessWrites).toBe(0);
    expect(remoteRequests).toEqual([]);
  } finally { await context.close(); }
});
