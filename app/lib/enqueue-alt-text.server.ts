import prisma from "../db.server";
import { getBillingAccount } from "./billing.server";
import { getAltTextQueue, type AltTextQueueJobData } from "./queue.server";

type EnqueueAltTextInput = {
  shop: string;
  imageType: "product" | "other";
  imageIds: string[];
  mode: "ai" | "template";
  template?: string;
};

export type EnqueueAltTextResult = {
  jobId: string | null;
  queued: number;
  skipped: number;
  error?: string;
};

export async function enqueueAltTextGeneration(
  input: EnqueueAltTextInput,
): Promise<EnqueueAltTextResult> {
  const requestedIds = [...new Set(input.imageIds.map((id) => id.trim()).filter(Boolean))];
  if (requestedIds.length === 0) {
    return { jobId: null, queued: 0, skipped: 0, error: "Select at least one image." };
  }

  const availableImages = input.imageType === "product"
    ? await prisma.productImage.findMany({
        where: { id: { in: requestedIds }, shop: input.shop, status: { not: "processing" } },
        select: { id: true },
      })
    : await prisma.otherImage.findMany({
        where: { id: { in: requestedIds }, shop: input.shop, status: { not: "processing" } },
        select: { id: true },
      });

  const availableIds = new Set(availableImages.map((image) => image.id));
  let acceptedIds = requestedIds.filter((id) => availableIds.has(id));

  if (input.mode === "ai") {
    const [billing, reserved] = await Promise.all([
      getBillingAccount(input.shop),
      prisma.generationTask.aggregate({
        where: {
          shop: input.shop,
          status: { in: ["queued", "processing"] },
          creditsReserved: { gt: 0 },
        },
        _sum: { creditsReserved: true },
      }),
    ]);
    const availableCredits = Math.max(0, billing.creditBalance - (reserved._sum.creditsReserved ?? 0));
    acceptedIds = acceptedIds.slice(0, availableCredits);
  }

  if (acceptedIds.length === 0) {
    return {
      jobId: null,
      queued: 0,
      skipped: requestedIds.length,
      error: input.mode === "ai"
        ? "No unreserved generation credits are available."
        : "The selected images are already being processed or no longer exist.",
    };
  }

  const generationJob = await prisma.$transaction(async (tx) => {
    const created = await tx.generationJob.create({
      data: {
        shop: input.shop,
        kind: "ai_generate",
        imagesTotal: acceptedIds.length,
        status: "running",
        tasks: {
          create: acceptedIds.map((imageId) => ({
            shop: input.shop,
            imageType: input.imageType,
            imageId,
            generationMode: input.mode,
            generationTemplate: input.mode === "template" ? input.template?.trim() || null : null,
            status: "queued",
            creditsReserved: input.mode === "ai" ? 1 : 0,
          })),
        },
      },
      include: { tasks: true },
    });

    if (input.imageType === "product") {
      await tx.productImage.updateMany({
        where: { id: { in: acceptedIds }, shop: input.shop },
        data: { status: "processing" },
      });
    } else {
      await tx.otherImage.updateMany({
        where: { id: { in: acceptedIds }, shop: input.shop },
        data: { status: "processing" },
      });
    }

    return created;
  });

  const queue = getAltTextQueue();
  try {
    await queue.addBulk(
      generationJob.tasks.map((task) => ({
        name: `${task.imageType}-alt-text`,
        data: {
          taskId: task.id,
          generationJobId: generationJob.id,
          shop: task.shop,
          imageId: task.imageId,
          imageType: task.imageType as AltTextQueueJobData["imageType"],
        },
        opts: { jobId: task.id },
      })),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not connect to the generation queue.";
    await prisma.$transaction(async (tx) => {
      await tx.generationTask.updateMany({
        where: { generationJobId: generationJob.id },
        data: {
          status: "failed",
          errorCode: "QUEUE_UNAVAILABLE",
          errorMessage: message,
          completedAt: new Date(),
        },
      });
      await tx.generationJob.update({
        where: { id: generationJob.id },
        data: {
          status: "failed",
          imagesFailed: generationJob.tasks.length,
          completedAt: new Date(),
        },
      });
      if (input.imageType === "product") {
        await tx.productImage.updateMany({
          where: { id: { in: acceptedIds }, shop: input.shop },
          data: { status: "failed" },
        });
      } else {
        await tx.otherImage.updateMany({
          where: { id: { in: acceptedIds }, shop: input.shop },
          data: { status: "failed" },
        });
      }
    });

    return {
      jobId: generationJob.id,
      queued: 0,
      skipped: requestedIds.length,
      error: "The queue is unavailable. No images were queued.",
    };
  }

  return {
    jobId: generationJob.id,
    queued: generationJob.tasks.length,
    skipped: requestedIds.length - generationJob.tasks.length,
  };
}
