import prisma from "../db.server";
import type { authenticate } from "../shopify.server";
import { generateAltText, generateTemplateAltText } from "./alt-text-generator.server";
import { deductCredit, hasCredits } from "./billing.server";
import { updateFileAltText, updateProductImageAltText } from "./image-mutations.server";
import type { AltTextLanguage } from "./language-options";
import { getAppSettings, resolveAiConfig } from "./settings.server";
import type { AltTextTone } from "./tone-options";

type AdminClient = Awaited<ReturnType<typeof authenticate.admin>>["admin"];

export type SingleGenerationResult = {
  single: true;
  succeeded: boolean;
  altText?: string;
  error?: string;
};

function failure(error: string): SingleGenerationResult {
  return { single: true, succeeded: false, error };
}

/**
 * Generates alt text for exactly one image synchronously, inside the request.
 * The BullMQ queue and GenerationJob records are reserved for bulk batches.
 */
export async function generateSingleAltText(input: {
  admin: AdminClient;
  shop: string;
  imageType: "product" | "other";
  imageId: string;
  mode: "ai" | "template";
  template?: string;
}): Promise<SingleGenerationResult> {
  const { admin, shop, imageType, imageId, mode, template } = input;

  let imageUrl: string;
  let title: string | null;
  let handle: string | null = null;
  let vendor: string | null = null;
  let shopifyProductId = "";
  let shopifyFileId: string;
  let status: string;
  let variantLabel: string | null = null;
  let position: number | null = null;

  if (imageType === "product") {
    const image = await prisma.productImage.findFirst({ where: { id: imageId, shop } });
    if (!image) return failure("The selected image no longer exists.");
    ({ imageUrl, status } = image);
    title = image.productTitle;
    handle = image.productHandle;
    vendor = image.productVendor;
    shopifyProductId = image.shopifyProductId;
    shopifyFileId = image.shopifyImageId;
    variantLabel = image.variantLabel;
    position = image.position;
  } else {
    const image = await prisma.otherImage.findFirst({ where: { id: imageId, shop } });
    if (!image) return failure("The selected image no longer exists.");
    ({ imageUrl, status } = image);
    title = image.fileName;
    shopifyFileId = image.shopifyFileId;
  }

  if (status === "processing") return failure("This image is already being processed.");

  const settings = await getAppSettings(shop);
  let altText: string;

  if (mode === "template") {
    altText = generateTemplateAltText({
      productTitle: title,
      productHandle: handle,
      productVendor: vendor,
      variantLabel,
      position,
      targetKeywords: settings.targetKeywords,
      template,
    }).altText;
  } else {
    const aiConfig = resolveAiConfig(settings);
    if (!aiConfig.apiKey) return failure("Add your AI key in Settings before generating.");
    if (!(await hasCredits(shop))) return failure("You don't have enough generation credits.");

    const generated = await generateAltText({
      imageUrl,
      productTitle: title,
      tone: settings.tone as AltTextTone,
      language: settings.defaultLanguage as AltTextLanguage,
      brandDescription: settings.brandDescription,
      includeBrandName: settings.includeBrandName,
      targetKeywords: settings.targetKeywords,
      forbiddenWords: settings.forbiddenWords,
      altTextLength: settings.altTextLength,
      brandNameUsage: settings.brandNameUsage,
      mentionColors: settings.mentionColors,
      mentionMaterials: settings.mentionMaterials,
      includeVisibleText: settings.includeVisibleText,
      avoidGenericPhrases: settings.avoidGenericPhrases,
      contentCategory: settings.contentCategory,
      ...aiConfig,
    });
    if (!generated?.altText) return failure("AI generation failed. Check your provider key and try again.");
    altText = generated.altText;
  }

  const mutation = imageType === "product"
    ? await updateProductImageAltText(admin, shopifyProductId, shopifyFileId, altText)
    : await updateFileAltText(admin, shopifyFileId, altText);
  if (!mutation.succeeded) {
    return failure(mutation.userErrors[0]?.message ?? "Shopify could not save the alt text.");
  }

  if (mode === "ai") await deductCredit(shop);

  if (imageType === "product") {
    await prisma.productImage.update({ where: { id: imageId }, data: { altText, status: "completed" } });
  } else {
    await prisma.otherImage.update({ where: { id: imageId }, data: { altText, status: "completed" } });
  }

  return { single: true, succeeded: true, altText };
}
