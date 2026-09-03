import prisma from "../db.server";

const missingAltText = [{ altText: null }, { altText: "" }];

/**
 * Atomically reserves a missing-alt image for automation. This keeps the
 * product-create webhook and a manual catalog sync from generating the same
 * image at the same time.
 */
export async function claimProductImageForAutomation(shop: string, imageId: string) {
  const result = await prisma.productImage.updateMany({
    where: {
      id: imageId,
      shop,
      status: { not: "processing" },
      OR: missingAltText,
    },
    data: { status: "processing" },
  });

  return result.count === 1;
}

/** Never let a slower failed attempt overwrite an already completed result. */
export async function markProductImageFailedIfIncomplete(shop: string, imageId: string) {
  await prisma.productImage.updateMany({
    where: {
      id: imageId,
      shop,
      status: { not: "completed" },
      OR: missingAltText,
    },
    data: { status: "failed" },
  });
}

export async function claimOtherImageForAutomation(shop: string, imageId: string) {
  const result = await prisma.otherImage.updateMany({
    where: {
      id: imageId,
      shop,
      status: { not: "processing" },
      OR: missingAltText,
    },
    data: { status: "processing" },
  });

  return result.count === 1;
}

export async function markOtherImageFailedIfIncomplete(shop: string, imageId: string) {
  await prisma.otherImage.updateMany({
    where: {
      id: imageId,
      shop,
      status: { not: "completed" },
      OR: missingAltText,
    },
    data: { status: "failed" },
  });
}
