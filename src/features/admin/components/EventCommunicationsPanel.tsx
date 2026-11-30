import { useEffect, useState, type ComponentProps } from "react";
import { DeferredPanelLoading } from "../../../shared/components/DeferredPanel";
import { loadSectionAnnouncementsPanel } from "./sectionAdminPanels";

type AnnouncementModule = Awaited<ReturnType<typeof loadSectionAnnouncementsPanel>>;
type ImportState =
  | { status: "loading" }
  | { status: "ready"; module: AnnouncementModule }
  | { status: "failed"; error: unknown };

// Cache public code only. Completion never captures an account, event or audience.
let cached: ImportState = { status: "loading" };
let pending: Promise<ImportState> | undefined;

function loadComposer() {
  return pending ??= loadSectionAnnouncementsPanel().then(
    (module): ImportState => (cached = { status: "ready", module }),
    (error: unknown): ImportState => (cached = { status: "failed", error }),
  );
}

/** Keep import completion on a normal state update, avoiding a Suspense retry delay. */
export default function EventCommunicationsPanel(props: ComponentProps<AnnouncementModule["default"]>) {
  const [state, setState] = useState<ImportState>(() => cached);
  useEffect(() => {
    if (state.status !== "loading") return;
    let active = true;
    void loadComposer().then(result => { if (active) setState(result); });
    return () => { active = false; };
  }, [state.status]);

  if (state.status === "failed") throw state.error;
  if (state.status === "loading") return <DeferredPanelLoading loadingLabel="Loading communications" />;
  const Composer = state.module.default;
  return <Composer {...props} />;
}
