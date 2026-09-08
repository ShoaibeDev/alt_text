/** Rough per-image wall time: an AI call plus the Shopify save, or a local template build. */
const SECONDS_PER_IMAGE = { ai: 5, template: 1 } as const;

/** Merchant-facing estimate for a batch, e.g. "about 2 minutes". */
export function estimateDurationLabel(imageCount: number, mode: "ai" | "template"): string {
  const totalSeconds = Math.max(1, imageCount) * SECONDS_PER_IMAGE[mode];
  if (totalSeconds < 60) return "less than a minute";
  const minutes = Math.round(totalSeconds / 60);
  if (minutes < 60) return `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return `about ${hours} hour${hours === 1 ? "" : "s"}`;
}
