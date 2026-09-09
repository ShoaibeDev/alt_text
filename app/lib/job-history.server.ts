import prisma from "../db.server";

export async function createJob(shop: string, kind: "sync" | "sync_files" | "ai_generate", imagesTotal: number) {
  return prisma.generationJob.create({
    data: { shop, kind, imagesTotal, status: "running" },
  });
}

export async function completeJob(
  jobId: string,
  input: { imagesSucceeded: number; imagesFailed: number; creditsUsed: number },
) {
  return prisma.generationJob.update({
    where: { id: jobId },
    data: {
      imagesSucceeded: input.imagesSucceeded,
      imagesFailed: input.imagesFailed,
      creditsUsed: input.creditsUsed,
      status: input.imagesFailed > 0 && input.imagesSucceeded === 0 ? "failed" : "completed",
      completedAt: new Date(),
    },
  });
}

export async function getRecentJobs(shop: string, limit = 10) {
  return prisma.generationJob.findMany({
    where: { shop },
    orderBy: { startedAt: "desc" },
    take: limit,
  });
}

export async function getJobStats(shop: string) {
  const [jobsRun, completed, totals] = await Promise.all([
    prisma.generationJob.count({ where: { shop } }),
    prisma.generationJob.count({ where: { shop, status: "completed" } }),
    prisma.generationJob.aggregate({
      where: { shop },
      _sum: { imagesSucceeded: true, imagesFailed: true, creditsUsed: true },
    }),
  ]);
  const successRate = jobsRun > 0 ? Math.round((completed / jobsRun) * 100) : 0;
  const imagesProcessed = (totals._sum.imagesSucceeded ?? 0) + (totals._sum.imagesFailed ?? 0);
  return { jobsRun, successRate, imagesProcessed, creditsUsed: totals._sum.creditsUsed ?? 0 };
}

export type ActiveJobProgress = {
  id: string;
  total: number;
  succeeded: number;
  failed: number;
  done: number;
  percent: number;
};

/**
 * The batch currently generating alt text for this image type, or null when
 * nothing is in flight. Requires a queued/processing task so an orphaned
 * "running" job can never leave a stuck progress bar on the page.
 */
export async function getActiveJobProgress(
  shop: string,
  imageType: "product" | "other",
): Promise<ActiveJobProgress | null> {
  const job = await prisma.generationJob.findFirst({
    where: {
      shop,
      status: "running",
      tasks: { some: { imageType, status: { in: ["queued", "processing"] } } },
    },
    orderBy: { startedAt: "desc" },
    select: { id: true, imagesTotal: true, imagesSucceeded: true, imagesFailed: true },
  });
  if (!job) return null;

  const done = job.imagesSucceeded + job.imagesFailed;
  return {
    id: job.id,
    total: job.imagesTotal,
    succeeded: job.imagesSucceeded,
    failed: job.imagesFailed,
    done,
    percent: job.imagesTotal > 0 ? Math.min(100, Math.round((done / job.imagesTotal) * 100)) : 0,
  };
}

/** When the shop last pulled images of this kind from Shopify. */
export async function getLastSyncAt(shop: string, kind: "sync" | "sync_files") {
  const job = await prisma.generationJob.findFirst({
    where: { shop, kind },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true, completedAt: true },
  });
  return job?.completedAt ?? job?.startedAt ?? null;
}

const STALE_JOB_AGE_MS = 10 * 60 * 1000;

/**
 * Closes "running" jobs that can never finish on their own: crashed inline
 * batches from before the queue existed, or jobs whose queue messages were
 * lost. A job is stale when it started over 10 minutes ago and has no queued
 * or processing tasks left. Without this, one orphaned job keeps live polling
 * running forever.
 */
export async function finalizeStaleJobs(shop: string) {
  const staleJobs = await prisma.generationJob.findMany({
    where: { shop, status: "running", startedAt: { lt: new Date(Date.now() - STALE_JOB_AGE_MS) } },
    select: { id: true, imagesTotal: true, imagesSucceeded: true },
  });

  for (const job of staleJobs) {
    const pendingTasks = await prisma.generationTask.count({
      where: { generationJobId: job.id, status: { in: ["queued", "processing"] } },
    });
    if (pendingTasks > 0) continue;
    await prisma.generationJob.update({
      where: { id: job.id },
      data: {
        status: job.imagesTotal > 0 && job.imagesSucceeded === 0 ? "failed" : "completed",
        completedAt: new Date(),
      },
    });
  }
}
