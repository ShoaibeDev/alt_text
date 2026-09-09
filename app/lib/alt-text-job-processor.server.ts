import { UnrecoverableError, type Job } from "bullmq";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { generateAltText, generateTemplateAltText } from "./alt-text-generator.server";
import { deductCredit, getBillingAccount, hasCredits, canUseCustomAi } from "./billing.server";
import { updateFileAltText, updateProductImageAltText } from "./image-mutations.server";
import type { AltTextLanguage } from "./language-options";
import type { AltTextQueueJobData } from "./queue.server";
import { getAppSettings, resolveAiConfig } from "./settings.server";
import type { AltTextTone } from "./tone-options";

export type AltTextQueueJobResult = {
  taskId: string;
  imageId: string;
  altText: string;
  creditsUsed: number;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown background processing error.";
}

async function finishGenerationJob(generationJobId: string) {
  const generationJob = await prisma.generationJob.findUnique({
    where: { id: generationJobId },
    select: { imagesTotal: true, imagesSucceeded: true, imagesFailed: true },
  });
  if (!generationJob) return;

  if (generationJob.imagesSucceeded + generationJob.imagesFailed >= generationJob.imagesTotal) {
    await prisma.generationJob.update({
      where: { id: generationJobId },
      data: {
        status: generationJob.imagesSucceeded === 0 && generationJob.imagesFailed > 0 ? "failed" : "completed",
        completedAt: new Date(),
      },
    });
  }
}

async function markTaskFailed(
  data: AltTextQueueJobData,
  message: string,
  isFinalAttempt: boolean,
) {
  if (!isFinalAttempt) {
    await prisma.generationTask.updateMany({
      where: { id: data.taskId, status: { notIn: ["completed", "cancelled"] } },
      data: { status: "queued", errorCode: "PROCESSING_FAILED", errorMessage: message },
    });
    return;
  }

  await prisma.$transaction(async (tx) => {
    const task = await tx.generationTask.updateMany({
      where: {
        id: data.taskId,
        completedAt: null,
        status: { notIn: ["completed", "cancelled"] },
      },
      data: {
        status: "failed",
        errorCode: "PROCESSING_FAILED",
        errorMessage: message,
        completedAt: new Date(),
      },
    });

    if (task.count === 0) return;

    if (data.imageType === "product") {
      await tx.productImage.updateMany({
        where: { id: data.imageId, shop: data.shop, status: { not: "completed" } },
        data: { status: "failed" },
      });
    } else {
      await tx.otherImage.updateMany({
        where: { id: data.imageId, shop: data.shop, status: { not: "completed" } },
        data: { status: "failed" },
      });
    }

    await tx.generationJob.update({
      where: { id: data.generationJobId },
      data: { imagesFailed: { increment: 1 } },
    });
  });

  await finishGenerationJob(data.generationJobId);
}

export async function processAltTextJob(
  job: Job<AltTextQueueJobData, AltTextQueueJobResult>,
): Promise<AltTextQueueJobResult> {
  const data = job.data;
  const totalAttempts = typeof job.opts.attempts === "number" ? job.opts.attempts : 1;
  let forceFinalFailure = false;

  try {
    const task = await prisma.generationTask.findUnique({ where: { id: data.taskId } });
    if (!task) {
      forceFinalFailure = true;
      throw new UnrecoverableError(`Generation task ${data.taskId} does not exist.`);
    }

    const matchesQueueMessage = task.generationJobId === data.generationJobId
      && task.shop === data.shop
      && task.imageId === data.imageId
      && task.imageType === data.imageType;
    if (!matchesQueueMessage) {
      forceFinalFailure = true;
      throw new UnrecoverableError("Queued job data does not match its database task.");
    }

    if (task.status === "completed" && task.generatedAltText) {
      return {
        taskId: task.id,
        imageId: task.imageId,
        altText: task.generatedAltText,
        creditsUsed: task.creditsUsed,
      };
    }
    if (task.status === "cancelled") {
      forceFinalFailure = true;
      throw new UnrecoverableError("Generation task was cancelled.");
    }

    await prisma.generationTask.update({
      where: { id: task.id },
      data: {
        status: "processing",
        attempts: { increment: 1 },
        startedAt: task.startedAt ?? new Date(),
        errorCode: null,
        errorMessage: null,
      },
    });

    let imageUrl: string;
    let productTitle: string | null;
    let productHandle: string | null = null;
    let productVendor: string | null = null;
    let variantLabel: string | null = null;
    let position: number | null = null;
    let shopifyProductId: string | null = null;
    let shopifyFileId: string;

    if (data.imageType === "product") {
      const image = await prisma.productImage.findFirst({ where: { id: data.imageId, shop: data.shop } });
      if (!image) {
        forceFinalFailure = true;
        throw new UnrecoverableError("The product image no longer exists for this shop.");
      }
      imageUrl = image.imageUrl;
      productTitle = image.productTitle;
      productHandle = image.productHandle;
      productVendor = image.productVendor;
      variantLabel = image.variantLabel;
      position = image.position;
      shopifyProductId = image.shopifyProductId;
      shopifyFileId = image.shopifyImageId;
    } else {
      const image = await prisma.otherImage.findFirst({ where: { id: data.imageId, shop: data.shop } });
      if (!image) {
        forceFinalFailure = true;
        throw new UnrecoverableError("The Shopify file no longer exists for this shop.");
      }
      imageUrl = image.imageUrl;
      productTitle = image.fileName;
      shopifyFileId = image.shopifyFileId;
    }

    const settings = await getAppSettings(data.shop);
    let generated: { altText: string } | null;

    if (task.generationMode === "template") {
      generated = generateTemplateAltText({
        productTitle,
        productHandle,
        productVendor,
        variantLabel,
        position,
        targetKeywords: settings.targetKeywords,
        template: task.generationTemplate,
      });
    } else {
      const billing = await getBillingAccount(data.shop);
      const aiConfig = resolveAiConfig(settings);
      if (!canUseCustomAi(billing.planTier)) {
        forceFinalFailure = true;
        throw new UnrecoverableError("AI generation requires a Growth or Scale plan.");
      }
      if (!aiConfig.apiKey) {
        forceFinalFailure = true;
        throw new UnrecoverableError("No API key is configured for the active AI provider.");
      }
      if (!(await hasCredits(data.shop))) {
        forceFinalFailure = true;
        throw new UnrecoverableError("The store does not have enough generation credits.");
      }

      generated = await generateAltText({
        imageUrl,
        productTitle,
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
    }

    if (!generated?.altText) throw new Error("The AI provider did not return alt text.");

    const { admin } = await unauthenticated.admin(data.shop);
    const mutation = data.imageType === "product"
      ? await updateProductImageAltText(admin, shopifyProductId ?? "", shopifyFileId, generated.altText)
      : await updateFileAltText(admin, shopifyFileId, generated.altText);
    if (!mutation.succeeded) {
      throw new Error(mutation.userErrors[0]?.message ?? "Shopify could not save the generated alt text.");
    }

    const creditsUsed = task.generationMode === "ai" ? 1 : 0;
    if (creditsUsed > 0) {
      const creditResult = await deductCredit(data.shop);
      if (!creditResult.ok) throw new Error("The store ran out of credits before this task completed.");
    }

    await prisma.$transaction(async (tx) => {
      const completedTask = await tx.generationTask.updateMany({
        where: { id: task.id, status: { not: "completed" } },
        data: {
          status: "completed",
          generatedAltText: generated.altText,
          creditsUsed,
          completedAt: new Date(),
          errorCode: null,
          errorMessage: null,
        },
      });
      if (completedTask.count === 0) return;

      if (data.imageType === "product") {
        await tx.productImage.update({
          where: { id: data.imageId },
          data: { altText: generated.altText, status: "completed" },
        });
      } else {
        await tx.otherImage.update({
          where: { id: data.imageId },
          data: { altText: generated.altText, status: "completed" },
        });
      }

      await tx.generationJob.update({
        where: { id: data.generationJobId },
        data: {
          imagesSucceeded: { increment: 1 },
          creditsUsed: { increment: creditsUsed },
        },
      });
    });

    await finishGenerationJob(data.generationJobId);
    return { taskId: task.id, imageId: task.imageId, altText: generated.altText, creditsUsed };
  } catch (error) {
    const isFinalAttempt = forceFinalFailure || job.attemptsMade + 1 >= totalAttempts;
    await markTaskFailed(data, errorMessage(error), isFinalAttempt);
    throw error;
  }
}
