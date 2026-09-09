type GenerationAnimationProps = {
  /** How many images this run covers. */
  count: number;
  /** Merchant-facing time estimate, e.g. "about 2 minutes". */
  estimate?: string;
};

/**
 * Stands in for a generic spinner while alt text is being written: a shimmering
 * image tile with lines "typing" out beside it, so the wait reads as work
 * happening on the merchant's images.
 */
export function GenerationAnimation({ count, estimate }: GenerationAnimationProps) {
  return (
    <div className="app-gen-anim">
      <div className="app-gen-anim__stage" aria-hidden="true">
        <div className="app-gen-anim__photo">
          <span className="app-gen-anim__mountain" />
          <span className="app-gen-anim__sun" />
          <span className="app-gen-anim__sweep" />
        </div>
        <span className="app-gen-anim__spark">✦</span>
        <div className="app-gen-anim__lines">
          <span className="app-gen-anim__line app-gen-anim__line--1" />
          <span className="app-gen-anim__line app-gen-anim__line--2" />
          <span className="app-gen-anim__line app-gen-anim__line--3" />
        </div>
      </div>

      <div className="app-gen-anim__text" role="status" aria-live="polite">
        <p className="app-gen-anim__title">Writing alt text…</p>
        <p className="app-gen-anim__copy">
          {count === 1
            ? "Describing your image and saving it to Shopify."
            : `Describing ${count} images and saving them to Shopify${estimate ? ` — estimated ${estimate}` : ""}.`}
        </p>
      </div>
    </div>
  );
}
