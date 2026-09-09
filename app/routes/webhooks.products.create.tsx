import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getAppSettings, resolveAiConfig } from "../lib/settings.server";
import { hasCredits, deductCredit, getBillingAccount, canUseCustomAi } from "../lib/billing.server";
import { generateAltText, generateTemplateAltText } from "../lib/alt-text-generator.server";
import { updateProductImageAltText } from "../lib/image-mutations.server";
import { createJob, completeJob } from "../lib/job-history.server";
import { claimProductImageForAutomation, markProductImageFailedIfIncomplete } from "../lib/product-image-status.server";
import type { AltTextTone } from "../lib/tone-options";
import type { AltTextLanguage } from "../lib/language-options";

type WebhookProductPayload = {
  id: number;
  title: string;
  handle: string;
  status: string;
  vendor?: string | null;
};

const PRODUCT_MEDIA_QUERY = `#graphql
  query ProductMediaForWebhook($id: ID!) {
    product(id: $id) {
      id
      title
      handle
      status
      vendor
      media(first: 100) {
        nodes {
          ... on MediaImage {
            id
            alt
            image { url }
          }
        }
      }
    }
  }
`;

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, payload, session, topic, shop } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);

  if (!session || !admin) return new Response();
  const settings = await getAppSettings(shop);
  if (!settings.autoSyncProducts) return new Response();

  const webhookProduct = payload as WebhookProductPayload;
  const productGid = `gid://shopify/Product/${webhookProduct.id}`;
  const mediaResponse = await admin.graphql(PRODUCT_MEDIA_QUERY, {
    variables: { id: productGid },
  });
  const mediaJson = await mediaResponse.json();
  const product = mediaJson.data?.product as {
    id: string;
    title: string;
    handle: string;
    status: string;
    vendor?: string | null;
    media?: { nodes?: { id?: string; alt?: string | null; image?: { url: string } | null }[] };
  } | null;
  if (!product) return new Response();

  const images = product.media?.nodes ?? [];
  if (images.length === 0) return new Response();

  const createdRows = [];
  for (const image of images) {
    if (!image.id || !image.image?.url) continue;
    const row = await prisma.productImage.upsert({
      where: { shop_shopifyImageId: { shop, shopifyImageId: image.id } },
      create: {
        shop,
        shopifyImageId: image.id,
        shopifyProductId: productGid,
        productTitle: product.title,
        productHandle: product.handle,
        productStatus: product.status,
        productVendor: product.vendor ?? null,
        imageUrl: image.image.url,
        altText: image.alt ?? null,
        status: image.alt ? "completed" : "not_generated",
      },
      update: {
        productTitle: product.title,
        productHandle: product.handle,
        productStatus: product.status,
        productVendor: product.vendor ?? null,
        imageUrl: image.image.url,
        // A retried webhook can contain an earlier empty alt value. Preserve a
        // result that another automation request has already completed.
        ...(image.alt ? { altText: image.alt, status: "completed" } : {}),
      },
    });
    createdRows.push(row);
  }

  const aiConfig = resolveAiConfig(settings);
  const billing = await getBillingAccount(shop);
  if (!settings.autoGenerateOnSync) return new Response();

  const canGenerateWithAi = canUseCustomAi(billing.planTier) && Boolean(aiConfig.apiKey);

  const candidateRows = createdRows.filter((row) => !row.altText).slice(0, settings.maxAutoImages);
  const rowsToGenerate = [];
  for (const row of candidateRows) {
    if (await claimProductImageForAutomation(shop, row.id)) rowsToGenerate.push(row);
  }
  if (rowsToGenerate.length === 0) return new Response();

  const job = await createJob(shop, "ai_generate", rowsToGenerate.length);
  let succeeded = 0;
  let failed = 0;
  let creditsUsed = 0;

  for (const row of rowsToGenerate) {
    const useAiForImage = canGenerateWithAi && await hasCredits(shop);
    const result = useAiForImage
      ? await generateAltText({
          imageUrl: row.imageUrl,
          productTitle: row.productTitle,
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
        })
      : generateTemplateAltText({
          productTitle: row.productTitle,
          productHandle: row.productHandle,
          productVendor: row.productVendor,
          variantLabel: row.variantLabel,
          position: row.position,
          targetKeywords: settings.targetKeywords,
        });

    if (!result) {
      failed += 1;
      await markProductImageFailedIfIncomplete(shop, row.id);
      continue;
    }

    const mutation = await updateProductImageAltText(admin, row.shopifyProductId, row.shopifyImageId, result.altText);
    if (!mutation.succeeded) {
      failed += 1;
      await markProductImageFailedIfIncomplete(shop, row.id);
      continue;
    }
    if (useAiForImage) {
      await deductCredit(shop);
      creditsUsed += 1;
    }
    await prisma.productImage.update({
      where: { id: row.id },
      data: { altText: result.altText, status: "completed" },
    });
    succeeded += 1;
  }

  await completeJob(job.id, { imagesSucceeded: succeeded, imagesFailed: failed, creditsUsed });
  return new Response();
};
