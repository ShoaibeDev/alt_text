import { useEffect, useState } from "react";

export type PreviewFields = {
  title?: string | null;
  handle?: string | null;
  vendor?: string | null;
  variantLabel?: string | null;
  position?: number | null;
  imageUrl?: string | null;
};

/**
 * Mirrors generateTemplateAltText's substitution so the merchant sees exactly
 * what the worker will write, without a round trip.
 */
export function renderTemplate(template: string, fields: PreviewFields): string {
  const filled = template
    .slice(0, 500)
    .replaceAll("{{title}}", fields.title?.trim() || "")
    .replaceAll("{{handle}}", fields.handle?.trim() || "")
    .replaceAll("{{vendor}}", fields.vendor?.trim() || "")
    .replaceAll("{{variant}}", fields.variantLabel?.trim() || "")
    .replaceAll("{{position}}", fields.position && fields.position > 1 ? `view ${fields.position}` : "")
    .replace(/\s+/g, " ")
    .replace(/(?:\s*—\s*){2,}/g, " — ")
    .replace(/^\s*—\s*|\s*—\s*$/g, "")
    .trim();
  return filled || "Product photo";
}

const TYPING_SPEED_MS = 28;

export function TemplatePreview({ template, fields }: { template: string; fields: PreviewFields }) {
  const text = renderTemplate(template, fields);
  const [shown, setShown] = useState(text);

  // Retype whenever the resolved text changes (new template, new selection).
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text);
      return;
    }
    setShown("");
    let index = 0;
    const timer = window.setInterval(() => {
      index += 1;
      setShown(text.slice(0, index));
      if (index >= text.length) window.clearInterval(timer);
    }, TYPING_SPEED_MS);
    return () => window.clearInterval(timer);
  }, [text]);

  const typing = shown.length < text.length;

  return (
    <div className="app-template-preview">
      <span className="app-template-preview__label">Preview for “{fields.title?.trim() || "your product"}”</span>
      <div className="app-template-preview__box">
        {fields.imageUrl ? (
          <img className="app-template-preview__thumb" src={fields.imageUrl} alt="" width={32} height={32} />
        ) : null}
        <p className="app-template-preview__text">
          {shown}
          <span className={`app-template-preview__caret${typing ? " app-template-preview__caret--typing" : ""}`} aria-hidden="true" />
        </p>
      </div>
    </div>
  );
}
