/* eslint-disable @typescript-eslint/no-unused-vars --
   canGenerateAi/outOfCredits are only read by the commented-out AI option below.
   Keep them so re-enabling AI generation is a one-block change. */

import { useState } from "react";
import { Link } from "react-router";
import { TemplatePreview, type PreviewFields } from "./TemplatePreview";

type GenerateModePickerProps = {
  mode: "ai" | "template";
  onModeChange: (mode: "ai" | "template") => void;
  selectedCount: number;
  canGenerateAi: boolean;
  outOfCredits: boolean;
  template: string;
  onTemplateChange: (template: string) => void;
  kind: "product" | "file";
  /** Saved templates the merchant manages on /app/templates. */
  savedTemplates: { id: string; name: string; body: string; isDefault: boolean }[];
  /** One selected image, used to preview the template's real output. */
  previewFields?: PreviewFields | null;
};

export function GenerateModePicker({
  mode,
  onModeChange,
  selectedCount,
  canGenerateAi,
  outOfCredits,
  template,
  onTemplateChange,
  kind,
  savedTemplates,
  previewFields,
}: GenerateModePickerProps) {
  // Picking a saved template is the default; the field builder is opt-in so the
  // dialog isn't cluttered with edit controls nobody asked for.
  const [editing, setEditing] = useState(false);
  const showBuilder = editing || savedTemplates.length === 0;

  const tokens = kind === "product"
    ? [
        { label: "Product Title", value: "{{title}}" },
        { label: "Product Handle", value: "{{handle}}" },
        { label: "Product Vendor", value: "{{vendor}}" },
      ]
    : [{ label: "File Name", value: "{{title}}" }];

  const activeTemplate = savedTemplates.find((saved) => saved.body === template);
  // Only a handful fit the dialog; the rest live on the Templates page.
  const VISIBLE_TEMPLATES = 4;
  // The chip order is fixed: the template marked default on the Templates page
  // first, then the top of the saved list. Clicking a chip only changes which
  // one is highlighted — the row never reshuffles.
  const defaultTemplate = savedTemplates.find((saved) => saved.isDefault);
  const pinned = defaultTemplate ? [defaultTemplate] : [];
  const rest = savedTemplates
    .filter((saved) => saved.id !== defaultTemplate?.id)
    .slice(0, VISIBLE_TEMPLATES - pinned.length);
  const visibleTemplates = [...pinned, ...rest];

  return (
    <>
      <div className="app-generate-summary">
        <div className="app-generate-summary__icon" aria-hidden="true">▧</div>
        <div className="app-generate-summary__content">
          <div className="app-generate-summary__label">{selectedCount} image{selectedCount === 1 ? "" : "s"} selected</div>
          <div className="app-generate-summary__detail">
            {mode === "ai" ? `Will use ~${selectedCount} credit${selectedCount === 1 ? "" : "s"}` : "Free — templates don’t use credits"}
          </div>
        </div>
        <span className={`app-generate-summary__badge app-generate-summary__badge--${mode}`}>{mode === "ai" ? "AI" : "Template"}</span>
      </div>

      <div className="app-generate-modes">
        {/* AI generation — hidden while the app runs the manual (template) flow.
        <button
          type="button"
          className={`app-generate-mode${mode === "ai" ? " app-generate-mode--selected" : ""}`}
          onClick={() => onModeChange("ai")}
          disabled={!canGenerateAi}
        >
          <span className="app-generate-mode__recommended">Recommended</span>
          <span className="app-generate-mode__top"><span className="app-generate-mode__icon">✦</span><strong>AI generation</strong><span className="app-generate-mode__check">{mode === "ai" ? "✓" : ""}</span></span>
          <span className="app-generate-mode__detail">{!canGenerateAi ? "Add your AI key in Settings to enable AI generation" : outOfCredits ? "No credits available" : "Best quality — uses vision AI to describe each image"}</span>
        </button>
        */}
        <button
          type="button"
          className={`app-generate-mode${mode === "template" ? " app-generate-mode--selected" : ""}`}
          onClick={() => onModeChange("template")}
        >
          <span className="app-generate-mode__top"><span className="app-generate-mode__icon">⌘</span><strong>Template</strong><span className="app-generate-mode__check">{mode === "template" ? "✓" : ""}</span></span>
          <span className="app-generate-mode__detail">Combine {kind === "product" ? "product" : "file"} fields into consistent alt text</span>
        </button>
      </div>

      {mode === "template" ? (
        <div className="app-template-builder">
          {showBuilder ? (
            <>
              <p>Build a template using {kind === "product" ? "product" : "file"} fields. The same template applies to all selected images.</p>
              <div className="app-template-builder__tokens">
                {tokens.map((token) => (
                  <button key={token.value} type="button" onClick={() => onTemplateChange(`${template}${template ? " " : ""}${token.value}`)}>+ {token.label}</button>
                ))}
              </div>
              <label className="app-template-builder__label" htmlFor={`${kind}-alt-template`}>Template</label>
              <textarea
                id={`${kind}-alt-template`}
                value={template}
                onChange={(event) => onTemplateChange(event.currentTarget.value)}
                placeholder={kind === "product" ? "e.g. {{title}} — {{vendor}}" : "e.g. {{title}}"}
              />
              {savedTemplates.length > 0 ? (
                <button type="button" className="app-template-link" onClick={() => setEditing(false)}>← Back to saved templates</button>
              ) : null}
            </>
          ) : (
            <>
              <p>Choose a template. The same pattern applies to all selected images.</p>
              <div className="app-template-picker__row">
                <div className="app-template-picker__list">
                  {visibleTemplates.map((saved) => (
                    <button
                      key={saved.id}
                      type="button"
                      title={saved.body}
                      className={`app-template-picker__chip${saved.body === template ? " app-template-picker__chip--active" : ""}`}
                      onClick={() => onTemplateChange(saved.body)}
                    >
                      {saved.name}
                    </button>
                  ))}
                </div>
                <Link className="app-template-link app-template-link--inline" to="/app/templates">Browse more templates →</Link>
              </div>
              <div className="app-template-selected">
                <div className="app-template-selected__body">
                  <span className="app-template-selected__label">{activeTemplate ? activeTemplate.name : "Custom"}</span>
                  <code>{template || "—"}</code>
                </div>
              </div>
            </>
          )}

          {previewFields && template.trim() ? (
            <TemplatePreview template={template} fields={previewFields} />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
