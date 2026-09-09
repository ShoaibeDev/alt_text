import { useEffect, useRef } from "react";

type CelebrationOverlayProps = {
  /** Announced to screen readers only, e.g. "23 images updated". */
  message: string;
  onDone: () => void;
};

/**
 * Full-screen celebration played once after a generation run finishes. It sits
 * above the whole app layout rather than inside the dialog, and dismisses
 * itself when the animation ends.
 */
export function CelebrationOverlay({ message, onDone }: CelebrationOverlayProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const doneRef = useRef(onDone);

  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    let animation: { destroy: () => void } | null = null;
    let cancelled = false;
    // A ~4s fallback keeps the overlay from sticking if the player never loads.
    const fallback = window.setTimeout(() => doneRef.current(), 4500);

    void (async () => {
      try {
        const lottie = (await import("lottie-web")).default;
        if (cancelled || !host.current) return;
        const instance = lottie.loadAnimation({
          container: host.current,
          renderer: "svg",
          loop: false,
          autoplay: true,
          path: "/celebration.json",
          // "meet" keeps the comp at its designed proportions; stretching it to
          // cover the viewport magnified every confetti piece.
          rendererSettings: { preserveAspectRatio: "xMidYMid meet" },
        });
        instance.addEventListener("complete", () => doneRef.current());
        animation = instance;
      } catch {
        doneRef.current();
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(fallback);
      animation?.destroy();
    };
  }, []);

  return (
    <div className="app-celebration" role="status" aria-live="polite">
      {/* Tapping anywhere dismisses early; a real button keeps it keyboard-reachable. */}
      <button
        type="button"
        className="app-celebration__dismiss"
        aria-label="Dismiss"
        onClick={() => doneRef.current()}
      />
      <div className="app-celebration__anim" ref={host} aria-hidden="true" />
      <span className="app-celebration__sr">{message}</span>
    </div>
  );
}
