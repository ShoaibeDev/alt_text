import prisma from "../db.server";
import { TEMPLATE_BODY_MAX, TEMPLATE_NAME_MAX } from "./template-fields";

/** Seeded once per shop so the Templates page is never empty on first visit.
 *  Each one is a genuinely different style, not a rearrangement of the same fields. */
const STARTER_TEMPLATES = [
  { name: "Product name", body: "{{title}}" },
  { name: "Brand first", body: "{{vendor}} {{title}}" },
  { name: "Product by brand", body: "{{title}} by {{vendor}}" },
  { name: "Photo description", body: "Photo of {{title}}" },
  { name: "SEO detailed", body: "{{title}} — {{vendor}} product photo" },
  { name: "Variant aware", body: "{{title}} {{variant}} — {{vendor}}" },
  { name: "Variant and view", body: "{{title}} {{variant}} {{position}}" },
];

/** The first seed set: three near-identical title/vendor/handle variants. */
const LEGACY_STARTER_NAMES = ["Title + Vendor", "Title only", "Title, Vendor and Handle"];

export async function listTemplates(shop: string) {
  const existing = await prisma.altTextTemplate.findMany({
    where: { shop },
    // Stable order: selecting a template must not move it in the list.
    orderBy: { createdAt: "asc" },
  });

  // A shop still holding only the untouched legacy seed gets the new set instead.
  const onlyLegacySeed = existing.length === LEGACY_STARTER_NAMES.length
    && existing.every((template) => LEGACY_STARTER_NAMES.includes(template.name));
  if (existing.length > 0 && !onlyLegacySeed) return existing;

  if (onlyLegacySeed) {
    await prisma.altTextTemplate.deleteMany({ where: { shop, name: { in: LEGACY_STARTER_NAMES } } });
  }
  await prisma.altTextTemplate.createMany({
    data: STARTER_TEMPLATES.map((template, index) => ({ shop, ...template, isDefault: index === 0 })),
    skipDuplicates: true,
  });
  return prisma.altTextTemplate.findMany({ where: { shop }, orderBy: { createdAt: "asc" } });
}

type SaveResult = { ok: true } | { ok: false; error: string };

export async function saveTemplate(
  shop: string,
  input: { id?: string; name: string; body: string },
): Promise<SaveResult> {
  const name = input.name.trim().slice(0, TEMPLATE_NAME_MAX);
  const body = input.body.trim().slice(0, TEMPLATE_BODY_MAX);
  if (!name) return { ok: false, error: "Give the template a name." };
  if (!body) return { ok: false, error: "The template cannot be empty." };

  const duplicate = await prisma.altTextTemplate.findFirst({
    where: { shop, name, ...(input.id ? { NOT: { id: input.id } } : {}) },
    select: { id: true },
  });
  if (duplicate) return { ok: false, error: "A template with that name already exists." };

  if (input.id) {
    const updated = await prisma.altTextTemplate.updateMany({
      where: { id: input.id, shop },
      data: { name, body },
    });
    if (updated.count === 0) return { ok: false, error: "That template no longer exists." };
  } else {
    await prisma.altTextTemplate.create({ data: { shop, name, body } });
  }
  return { ok: true };
}

export async function deleteTemplate(shop: string, id: string): Promise<SaveResult> {
  const deleted = await prisma.altTextTemplate.deleteMany({ where: { id, shop } });
  if (deleted.count === 0) return { ok: false, error: "That template no longer exists." };

  // Deleting the selected one promotes the oldest remaining template.
  const stillHasDefault = await prisma.altTextTemplate.findFirst({ where: { shop, isDefault: true }, select: { id: true } });
  if (!stillHasDefault) {
    const fallback = await prisma.altTextTemplate.findFirst({ where: { shop }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (fallback) await prisma.altTextTemplate.update({ where: { id: fallback.id }, data: { isDefault: true } });
  }
  return { ok: true };
}

/** Exactly one template can be selected per shop. */
export async function setDefaultTemplate(shop: string, id: string): Promise<SaveResult> {
  const target = await prisma.altTextTemplate.findFirst({ where: { id, shop }, select: { id: true } });
  if (!target) return { ok: false, error: "That template no longer exists." };

  await prisma.$transaction([
    prisma.altTextTemplate.updateMany({ where: { shop, isDefault: true }, data: { isDefault: false } }),
    prisma.altTextTemplate.update({ where: { id }, data: { isDefault: true } }),
  ]);
  return { ok: true };
}
