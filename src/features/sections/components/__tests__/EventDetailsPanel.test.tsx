import type { ComponentProps, ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "../../../../test-utils";
import DeferredPanel from "../../../../shared/components/DeferredPanel";

const moduleLoader = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("../memberEventPanels", () => ({ loadEventDetailsContent: moduleLoader.load }));

type DescriptionModule = typeof import("../EventDetailsContent");
let Panel: ComponentType<ComponentProps<DescriptionModule["default"]>>;
let resolveModule: (module: DescriptionModule) => void;
let rejectModule: (error: Error) => void;

function EventOwner({ eventId, details }: { eventId: string; details: string }) {
  return <>
    <h1>{eventId}</h1>
    <DeferredPanel loadingLabel="Loading event details" errorTitle="Event description unavailable" resetKey={eventId}>
      <Panel key={eventId} details={details} />
    </DeferredPanel>
  </>;
}

async function finishImport() {
  const module = await import("../EventDetailsContent");
  await act(async () => { resolveModule(module); });
}

beforeEach(async () => {
  // A fresh module is a fresh document's public-code cache, not an account cache.
  vi.resetModules();
  moduleLoader.load.mockReset();
  moduleLoader.load.mockReturnValue(new Promise<DescriptionModule>((resolve, reject) => {
    resolveModule = resolve;
    rejectModule = reject;
  }));
  Panel = (await import("../EventDetailsPanel")).default;
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("event description code loading", () => {
  it("keeps the event visible while code loads, then renders the real Markdown component", async () => {
    render(<EventOwner eventId="First event" details={"## Published heading\n\n**Published description**"} />);
    expect(screen.getByRole("heading", { level: 1, name: "First event" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Loading event details" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Event details" })).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();

    await finishImport();

    expect(screen.getByRole("heading", { name: "Event details" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Published heading" })).toBeInTheDocument();
    expect(screen.getByText("Published description").tagName).toBe("STRONG");
    expect(screen.queryByRole("progressbar", { name: "Loading event details" })).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
  });

  it("uses the current description when props change before the import completes", async () => {
    const view = render(<EventOwner eventId="First event" details="Older description" />);
    view.rerender(<EventOwner eventId="First event" details="**Corrected description**" />);
    expect(screen.getByRole("progressbar", { name: "Loading event details" })).toBeInTheDocument();

    await finishImport();

    expect(screen.getByText("Corrected description")).toBeInTheDocument();
    expect(screen.queryByText("Older description")).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
  });

  it("shares pending public code with a replacement event without carrying over its details", async () => {
    const view = render(<EventOwner eventId="First event" details="First event private-to-its-view description" />);
    view.rerender(<EventOwner eventId="Replacement event" details="Replacement event description" />);
    expect(screen.getByRole("heading", { level: 1, name: "Replacement event" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "First event" })).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Loading event details" })).toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();

    await finishImport();

    expect(screen.getByText("Replacement event description")).toBeInTheDocument();
    expect(screen.queryByText("First event private-to-its-view description")).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
  });

  it("does not mount content after its owner leaves and uses current props on a later warm mount", async () => {
    const view = render(<EventOwner eventId="Departed event" details="Departed description" />);
    expect(screen.getByRole("progressbar", { name: "Loading event details" })).toBeInTheDocument();
    view.unmount();

    await finishImport();

    expect(screen.queryByRole("heading", { name: "Event details" })).not.toBeInTheDocument();
    expect(screen.queryByText("Departed description")).not.toBeInTheDocument();
    render(<EventOwner eventId="Later event" details="Later owner's current description" />);
    // The settled module is usable on this render; another loading frame is unnecessary.
    expect(screen.getByText("Later owner's current description")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "Loading event details" })).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
  });

  it("reuses a loaded module across owners and continues passing updated details", async () => {
    const first = render(<EventOwner eventId="First event" details="First description" />);
    await finishImport();
    expect(screen.getByText("First description")).toBeInTheDocument();
    first.unmount();

    const next = render(<EventOwner eventId="Next event" details="Next description" />);
    expect(screen.getByText("Next description")).toBeInTheDocument();
    expect(screen.queryByText("First description")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "Loading event details" })).not.toBeInTheDocument();
    next.rerender(<EventOwner eventId="Next event" details="Next description, revised" />);
    expect(screen.getByText("Next description, revised")).toBeInTheDocument();
    expect(screen.queryByText("Next description", { exact: true })).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
  });

  it("lets the parent show explicit reload recovery and retains a failed module without retrying it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const first = render(<EventOwner eventId="First event" details="Unavailable description" />);
    await act(async () => {
      rejectModule(new Error("Failed to fetch dynamically imported module: /assets/event-details.js"));
    });

    expect(await screen.findByRole("heading", { name: "This page couldn’t load" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "First event" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "Loading event details" })).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
    first.unmount();

    render(<EventOwner eventId="Replacement event" details="Replacement description" />);
    expect(screen.getByRole("heading", { name: "This page couldn’t load" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Replacement event" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeEnabled();
    expect(screen.queryByText("Replacement description")).not.toBeInTheDocument();
    expect(moduleLoader.load).toHaveBeenCalledOnce();
  });
});
