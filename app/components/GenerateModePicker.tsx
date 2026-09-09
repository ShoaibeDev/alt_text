/* eslint-disable @typescript-eslint/no-unused-vars --
   canGenerateAi/outOfCredits are only read by the commented-out AI option below.
   Keep them so re-enabling AI generation is a one-block change. */

type GenerateModePickerProps = {
  mode: "ai" | "template";
  onModeChange: (mode: "ai" | "template") => void;
  selectedCount: number;
  canGenerateAi: boolean;
  outOfCredits: boolean;
  template: string;
  onTemplateChange: (template: string) => void;
  kind: "product" | "file";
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
}: GenerateModePickerProps) {
  const tokens = kind === "product"
    ? [
        { label: "Product Title", value: "{{title}}" },
        { label: "Product Handle", value: "{{handle}}" },
        { label: "Product Vendor", value: "{{vendor}}" },
      ]
    : [{ label: "File Name", value: "{{title}}" }];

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
        </div>
      ) : null}
    </>
  );
}
