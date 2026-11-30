import { useCallback, useEffect, useRef, type FocusEvent, type PointerEvent } from "react";
import { loadSectionDetail } from "../../features/sections/components/sectionDetailModule";

// A short dwell ignores incidental pointer travel across navigation or cards.
const hoverIntentDelayMs = 100;

export function useSectionNavigationIntent() {
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelHover = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  }, []);
  const preload = useCallback(() => {
    cancelHover();
    // Intent must never navigate or surface an error before the route is opened.
    // The same rejected promise reaches React.lazy if navigation follows.
    void loadSectionDetail().catch(() => {});
  }, [cancelHover]);
  const onPointerEnter = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    cancelHover();
    hoverTimer.current = setTimeout(preload, hoverIntentDelayMs);
  }, [cancelHover, preload]);
  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    if (event.currentTarget.matches(":focus-visible")) preload();
  }, [preload]);
  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    cancelHover();
    // A touch may become a scroll. Leave the code load to activation instead
    // of downloading it for an abandoned gesture.
    if (event.pointerType === "touch") return;
    if (event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      preload();
    }
  }, [cancelHover, preload]);

  useEffect(() => cancelHover, [cancelHover]);

  return {
    onPointerEnter,
    onPointerLeave: cancelHover,
    onPointerCancel: cancelHover,
    onFocus,
    onBlur: cancelHover,
    onPointerDown,
  };
}
