import { useEffect, useState, type ComponentProps } from "react";
import { DeferredPanelLoading } from "../../../shared/components/DeferredPanel";
import { loadEventDetailsContent } from "./memberEventPanels";

type DetailsModule = Awaited<ReturnType<typeof loadEventDetailsContent>>;
type ImportState =
  | { status: "loading" }
  | { status: "ready"; module: DetailsModule }
  | { status: "failed"; error: unknown };

// Share the deferred code import with route preloading. Cache no event props or
// rendered content; each mounted panel uses its current authorized details.
let cached: ImportState = { status: "loading" };
let pending: Promise<ImportState> | undefined;

function loadDetails() {
  return pending ??= loadEventDetailsContent().then(
    (module): ImportState => (cached = { status: "ready", module }),
    (error: unknown): ImportState => (cached = { status: "failed", error }),
  );
}

/** Reveal import completion with a state update rather than a Suspense retry. */
export default function EventDetailsPanel(props: ComponentProps<DetailsModule["default"]>) {
  const [state, setState] = useState<ImportState>(() => cached);
  useEffect(() => {
    if (state.status !== "loading") return;
    let active = true;
    void loadDetails().then(result => { if (active) setState(result); });
    return () => { active = false; };
  }, [state.status]);

  if (state.status === "failed") throw state.error;
  if (state.status === "loading") return <DeferredPanelLoading loadingLabel="Loading event details" />;
  const Details = state.module.default;
  return <Details {...props} />;
}
