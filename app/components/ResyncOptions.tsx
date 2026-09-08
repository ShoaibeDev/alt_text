import { CheckCircleIcon, ImagesIcon, PencilIcon } from "./icons";

export type ResyncStatus = "active" | "draft" | "all";

// Inline SVGs rather than <s-icon>: Polaris renders its icons in shadow DOM
// where our `color` never lands, so the selected chip's icon stayed dark on
// the purple fill. These inherit currentColor.
const RESYNC_OPTIONS = [
  { value: "active", Icon: CheckCircleIcon, title: "Active products", detail: "Images from products currently live in your store" },
  { value: "draft", Icon: PencilIcon, title: "Draft products", detail: "Images from unpublished draft products" },
  { value: "all", Icon: ImagesIcon, title: "All products", detail: "Every product image, regardless of status" },
] as const;

export function ResyncOptions({ value, onChange }: {
  value: ResyncStatus;
  onChange: (value: ResyncStatus) => void;
}) {
  return (
    <>
      <p className="app-resync-intro">Pull the latest product images from Shopify. Choose which products to include:</p>
      <div className="app-resync-options" role="radiogroup" aria-label="Product status to resync">
        {RESYNC_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            className={`app-resync-option${value === option.value ? " app-resync-option--selected" : ""}`}
            onClick={() => onChange(option.value)}
          >
            <span className="app-resync-option__icon" aria-hidden="true"><option.Icon /></span>
            <span className="app-resync-option__body">
              <strong>{option.title}</strong>
              <span>{option.detail}</span>
            </span>
            <span className="app-resync-option__radio" aria-hidden="true" />
          </button>
        ))}
      </div>
    </>
  );
}
