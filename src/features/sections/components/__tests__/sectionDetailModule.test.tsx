import { lazy, Suspense } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../../../../shared/components/ErrorBoundary";
import { installModuleLoadRecovery } from "../../../../shared/appShell/moduleLoadRecovery";

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.doUnmock("../SectionDetail");
  vi.restoreAllMocks();
});

it("does not import or mount section code until intent and shares the pending import with lazy rendering", async () => {
  const mounted = vi.fn();
  const imported = vi.fn();
  let release!: () => void;
  const heldImport = new Promise<void>((resolve) => { release = resolve; });
  vi.doMock("../SectionDetail", async () => {
    imported();
    await heldImport;
    return { default: () => { mounted(); return <div>Section opened</div>; } };
  });
  const { loadSectionDetail } = await import("../sectionDetailModule");
  const SectionDetail = lazy(loadSectionDetail);
  expect(imported).not.toHaveBeenCalled();

  const intent = loadSectionDetail();
  expect(loadSectionDetail()).toBe(intent);
  await vi.waitFor(() => expect(imported).toHaveBeenCalledOnce());
  expect(mounted).not.toHaveBeenCalled();

  render(<Suspense fallback={<div>Opening section</div>}><SectionDetail sectionId="section-1" onBack={() => {}} /></Suspense>);
  expect(screen.getByText("Opening section")).toBeInTheDocument();
  await act(async () => { release(); await intent; });
  expect(screen.getByText("Section opened")).toBeInTheDocument();
  expect(imported).toHaveBeenCalledOnce();
  expect(loadSectionDetail()).toBe(intent);
});

it("retains an intent import failure for the lazy route and offers explicit reload without retrying", async () => {
  const imported = vi.fn(() => { throw new Error("Failed to fetch dynamically imported module"); });
  vi.doMock("../SectionDetail", imported);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { loadSectionDetail } = await import("../sectionDetailModule");
  const intent = loadSectionDetail();
  const failure = await intent.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  // Vite emits this before a browser import rejects. Vitest wraps mock-factory
  // errors, so retain that same identity through the production event handler.
  const removeRecovery = installModuleLoadRecovery();
  window.dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: failure }));
  removeRecovery();
  expect(loadSectionDetail()).toBe(intent);
  const SectionDetail = lazy(loadSectionDetail);

  render(
    <ErrorBoundary>
      <Suspense fallback={<div>Opening section</div>}><SectionDetail sectionId="section-1" onBack={() => {}} /></Suspense>
    </ErrorBoundary>,
  );
  expect(await screen.findByRole("heading", { name: "This page couldn’t load" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  expect(imported).toHaveBeenCalledOnce();
  expect(loadSectionDetail()).toBe(intent);
});
