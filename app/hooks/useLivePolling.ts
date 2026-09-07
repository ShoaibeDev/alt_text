import { useEffect } from "react";
import { useRevalidator } from "react-router";

/**
 * Re-runs the route loaders on an interval while `active` is true, so pages
 * showing in-flight background work (processing images, running jobs) stay
 * fresh without a manual reload. Skips ticks while the tab is hidden or a
 * revalidation is already in flight.
 */
export function useLivePolling(active: boolean, intervalMs = 5000) {
  const revalidator = useRevalidator();

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible" && revalidator.state === "idle") {
        revalidator.revalidate();
      }
    }, intervalMs);
    return () => clearInterval(id);
    // revalidator is a stable object from React Router; state changes don't need to restart the interval.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, intervalMs]);
}
