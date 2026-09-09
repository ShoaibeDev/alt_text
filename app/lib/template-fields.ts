/** Shared by the Templates UI and the server helpers — safe to import on the client. */

export const TEMPLATE_TOKENS = [
  { token: "{{title}}", label: "Product Title", detail: "Product title, or the file name for other images" },
  { token: "{{handle}}", label: "Product Handle", detail: "URL handle of the product" },
  { token: "{{vendor}}", label: "Product Vendor", detail: "Brand or vendor name" },
] as const;

export const TEMPLATE_NAME_MAX = 60;
export const TEMPLATE_BODY_MAX = 500;
