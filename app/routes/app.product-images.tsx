import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useEffect, useRef, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppButton } from "../components/AppButton";
import { Card, StatTile } from "../components/Card";
import { PageHeader } from "../components/PageHeader";
import { Pagination } from "../components/Pagination";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState } from "../components/EmptyState";
import { GenerateModePicker } from "../components/GenerateModePicker";
import { CelebrationOverlay } from "../components/CelebrationOverlay";
import { GenerationAnimation } from "../components/GenerationAnimation";
import { JobProgress } from "../components/JobProgress";
import { ResyncOptions } from "../components/ResyncOptions";
import { useToast } from "../components/Toast";
import { useFetcherToast } from "../hooks/useFetcherToast";
import { useLivePolling } from "../hooks/useLivePolling";
import prisma from "../db.server";
import { syncProductImages } from "../lib/sync-images.server";
import { generateAltText, generateTemplateAltText } from "../lib/alt-text-generator.server";
import type { AltTextTone } from "../lib/tone-options";
import type { AltTextLanguage } from "../lib/language-options";
import { updateProductImageAltText } from "../lib/image-mutations.server";
import { getAppSettings, resolveAiConfig } from "../lib/settings.server";
import { getBillingAccount, hasCredits, deductCredit, canUseCustomAi } from "../lib/billing.server";
import { createJob, completeJob, getActiveJobProgress, getLastSyncAt } from "../lib/job-history.server";
import { claimProductImageForAutomation, markProductImageFailedIfIncomplete } from "../lib/product-image-status.server";
import { enqueueAltTextGeneration } from "../lib/enqueue-alt-text.server";
import { generateSingleAltText } from "../lib/generate-single.server";
import { estimateDurationLabel } from "../lib/estimate-duration";
import { formatRelativeTime } from "../lib/format-relative-time";
import { listTemplates } from "../lib/alt-text-templates.server";

const PAGE_SIZE = 10;
/**
 * Ship every matching image id to the browser (ids only, ~25 bytes each) so
 * "select all N" works without a round trip. Above this many matches the
 * payload stops being cheap, so the option is hidden instead.
 */
const SELECT_ALL_LIMIT = 2000;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
  const tab = url.searchParams.get("tab") || "all";

  const where = {
    shop,
    ...(tab === "containing" ? { altText: { not: "" } } : {}),
    ...(tab === "missing" ? { OR: [{ altText: null }, { altText: "" }] } : {}),
    ...(tab === "processing" ? { status: "processing" } : {}),
    ...(tab === "completed" ? { status: "completed" } : {}),
    ...(tab === "failed" ? { status: "failed", OR: [{ altText: null }, { altText: "" }] } : {}),
  };

  // One parallel round trip instead of eight sequential ones — this loader
  // re-runs every few seconds while a batch is processing.
  const [totalCount, storedImages, matchingIdRows, allTotal, allMissing, allFailed, allProcessing, settings, billing] = await Promise.all([
    prisma.productImage.count({ where }),
    prisma.productImage.findMany({
      where,
      // Stable sort: cuids are creation-ordered, so editing an image's alt text
      // doesn't reshuffle it to the top of the list the way updatedAt would.
      orderBy: { id: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    // Ids of every image matching the current filter, one over the limit so we
    // can tell "exactly at the cap" from "too many".
    prisma.productImage.findMany({
      where,
      select: { id: true },
      orderBy: { id: "desc" },
      take: SELECT_ALL_LIMIT + 1,
    }),
    prisma.productImage.count({ where: { shop } }),
    prisma.productImage.count({ where: { shop, OR: [{ altText: null }, { altText: "" }] } }),
    prisma.productImage.count({ where: { shop, status: "failed", OR: [{ altText: null }, { altText: "" }] } }),
    prisma.productImage.count({ where: { shop, status: "processing" } }),
    getAppSettings(shop),
    getBillingAccount(shop),
  ]);
  const activeJob = await getActiveJobProgress(shop, "product");
  const savedTemplates = await listTemplates(shop);
  const lastSyncedAt = await getLastSyncAt(shop, "sync");
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  // An image that has alt text is complete regardless of a stale status left
  // by an older overlapping automation attempt — but a live "processing" state
  // (queued for regeneration) must stay visible in the table.
  const images = storedImages.map((image) => image.altText && image.status !== "completed" && image.status !== "processing"
    ? { ...image, status: "completed" }
    : image);
  const allWithAlt = allTotal - allMissing;
  const allMatchingIds = matchingIdRows.length > SELECT_ALL_LIMIT
    ? null
    : matchingIdRows.map((row) => row.id);

  const aiConfig = resolveAiConfig(settings);
  return { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, allProcessing, activeJob, allMatchingIds, savedTemplates, lastSyncedAt, settings, billing, canGenerateAi: canUseCustomAi(billing.planTier) && Boolean(aiConfig.apiKey) };
};

async function generateForImage(shop: string, imageId: string, mode: "ai" | "template", template?: string) {
  const image = await prisma.productImage.findUnique({ where: { id: imageId } });
  if (!image || image.shop !== shop) return { succeeded: false };

  if (mode === "template") {
    const settings = await getAppSettings(shop);
    const result = generateTemplateAltText({
      productTitle: image.productTitle,
      productHandle: image.productHandle,
      productVendor: image.productVendor,
      variantLabel: image.variantLabel,
      position: image.position,
      targetKeywords: settings.targetKeywords,
      template,
    });
    return { succeeded: true, altText: result.altText };
  }

  if (!(await hasCredits(shop))) return { succeeded: false, outOfCredits: true };

  const billing = await getBillingAccount(shop);
  if (!canUseCustomAi(billing.planTier)) return { succeeded: false, accessDenied: true };

  await prisma.productImage.update({ where: { id: imageId }, data: { status: "processing" } });

  const settings = await getAppSettings(shop);
  const aiConfig = resolveAiConfig(settings);
  if (!aiConfig.apiKey) return { succeeded: false, missingApiKey: true };
  const result = await generateAltText({
    imageUrl: image.imageUrl,
    productTitle: image.productTitle,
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

  if (!result) {
    await markProductImageFailedIfIncomplete(shop, imageId);
    return { succeeded: false };
  }

  return { succeeded: true, altText: result.altText };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "sync") {
    const productStatus = (String(formData.get("productStatus") ?? "all")) as "active" | "draft" | "all";
    const job = await createJob(shop, "sync", 0);
    const count = await syncProductImages(admin, shop, productStatus);
    await completeJob(job.id, { imagesSucceeded: count, imagesFailed: 0, creditsUsed: 0 });

    const settings = await getAppSettings(shop);
    if (!settings.autoGenerateOnSync) return { synced: count, autoGenerated: 0 };

    const imagesToGenerate = await prisma.productImage.findMany({
      where: { shop, OR: [{ altText: null }, { altText: "" }] },
      orderBy: { updatedAt: "desc" },
      take: settings.maxAutoImages,
    });
    if (imagesToGenerate.length === 0) return { synced: count, autoGenerated: 0 };

    const claimedImages = [];
    for (const image of imagesToGenerate) {
      if (await claimProductImageForAutomation(shop, image.id)) claimedImages.push(image);
    }
    if (claimedImages.length === 0) return { synced: count, autoGenerated: 0 };

    const billing = await getBillingAccount(shop);
    const aiConfig = resolveAiConfig(settings);
    const canGenerateWithAi = canUseCustomAi(billing.planTier) && Boolean(aiConfig.apiKey);
    const generationJob = await createJob(shop, "ai_generate", claimedImages.length);
    let succeeded = 0;
    let failed = 0;
    let creditsUsed = 0;

    for (const image of claimedImages) {
      const useAiForImage = canGenerateWithAi && await hasCredits(shop);
      const result = await generateForImage(shop, image.id, useAiForImage ? "ai" : "template");
      if (!result.succeeded || !result.altText) {
        failed += 1;
        continue;
      }

      const mutation = await updateProductImageAltText(admin, image.shopifyProductId, image.shopifyImageId, result.altText);
      if (!mutation.succeeded) {
        failed += 1;
        await markProductImageFailedIfIncomplete(shop, image.id);
        continue;
      }

      if (useAiForImage) {
        await deductCredit(shop);
        creditsUsed += 1;
      }
      await prisma.productImage.update({
        where: { id: image.id },
        data: { altText: result.altText, status: "completed" },
      });
      succeeded += 1;
    }

    await completeJob(generationJob.id, { imagesSucceeded: succeeded, imagesFailed: failed, creditsUsed });
    return { synced: count, autoGenerated: succeeded };
  }

  if (intent === "save-edit") {
    const imageId = String(formData.get("imageId") ?? "");
    const altText = String(formData.get("altText") ?? "").trim();
    const image = await prisma.productImage.findUnique({ where: { id: imageId } });
    if (!image || image.shop !== shop) return { succeeded: false };

    const mutation = await updateProductImageAltText(admin, image.shopifyProductId, image.shopifyImageId, altText);
    if (mutation.succeeded) {
      await prisma.productImage.update({
        where: { id: imageId },
        data: { altText, status: altText ? "completed" : "not_generated" },
      });
    }
    return { succeeded: mutation.succeeded };
  }

  if (intent === "generate") {
    const ids = [...new Set(formData.getAll("imageIds").map(String).filter(Boolean))];
    const mode = (String(formData.get("mode") ?? "ai")) as "ai" | "template";
    const template = String(formData.get("template") ?? "").trim();
    if (mode === "ai") {
      const billing = await getBillingAccount(shop);
      const aiConfig = resolveAiConfig(await getAppSettings(shop));
      const error = !canUseCustomAi(billing.planTier)
        ? "AI generation requires a Growth or Scale plan."
        : !aiConfig.apiKey
          ? "Add your own AI API key in Settings before generating."
          : null;
      if (error) {
        return { jobId: null, queued: 0, skipped: ids.length, error };
      }
    }
    // A single image generates synchronously in the request; the queue and
    // job records are only for bulk batches.
    if (ids.length === 1) {
      return generateSingleAltText({ admin, shop, imageType: "product", imageId: ids[0], mode, template });
    }
    // Only one batch at a time: a second one would queue behind the first and
    // make the on-page progress ambiguous.
    if (await getActiveJobProgress(shop, "product")) {
      return {
        jobId: null,
        queued: 0,
        skipped: ids.length,
        error: "A batch is already generating. Wait for it to finish before starting another.",
      };
    }
    return enqueueAltTextGeneration({
      shop,
      imageType: "product",
      imageIds: ids,
      mode,
      template,
    });
  }

  return null;
};

export default function ProductImages() {
  const { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, allProcessing, activeJob, allMatchingIds, savedTemplates, lastSyncedAt, billing, canGenerateAi } = useLoaderData<typeof loader>();
  const { showToast } = useToast();
  // Keep statuses fresh while the background worker is processing a batch.
  useLivePolling(allProcessing > 0 || activeJob !== null);

  const syncFetcher = useFetcher<{ synced: number }>();
  const generateFetcher = useFetcher<
    | { jobId: string | null; queued: number; skipped: number; error?: string }
    | { single: true; succeeded: boolean; altText?: string; error?: string }
  >();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingImage, setEditingImage] = useState<{ id: string; title: string; altText: string } | null>(null);
  const editFetcher = useFetcher<{ succeeded: boolean }>();
  const [resyncStatus, setResyncStatus] = useState<"active" | "draft" | "all">("active");
  const [pendingGenerateIds, setPendingGenerateIds] = useState<string[]>([]);
  // Manual (template) flow only for now — restore `canGenerateAi ? "ai" : "template"`
  // together with the AI option in GenerateModePicker to re-enable AI generation.
  const [generateMode, setGenerateMode] = useState<"ai" | "template">("template");
  const [altTemplate, setAltTemplate] = useState(
    savedTemplates.find((saved) => saved.isDefault)?.body ?? savedTemplates[0]?.body ?? "{{title}}",
  );
  const [generationSubmitted, setGenerationSubmitted] = useState(false);

  // Only one batch at a time — a second would just queue behind the first.
  const batchRunning = activeJob !== null;
  // Single images still generate inline during a batch; only new batches wait.
  const batchBlocked = batchRunning && pendingGenerateIds.length > 1;
  const [celebration, setCelebration] = useState<string | null>(null);
  const previousJob = useRef(activeJob);

  // A single image finishes inside the request: close the dialog and celebrate.
  useEffect(() => {
    const result = generateFetcher.data;
    if (generateFetcher.state !== "idle" || !result || !("single" in result) || !result.succeeded) return;
    document.getElementById("close-generate-modal")?.click();
    setGenerationSubmitted(false);
    setCelebration("1 image updated.");
  }, [generateFetcher.state, generateFetcher.data]);

  // A batch finishes in the background: celebrate when the job disappears.
  useEffect(() => {
    const finished = previousJob.current;
    if (finished && !activeJob) {
      setCelebration(`${finished.succeeded} of ${finished.total} images updated.`);
    }
    previousJob.current = activeJob;
  }, [activeJob]);
  const outOfCredits = billing.creditBalance <= 0;
  const isSyncing = syncFetcher.state !== "idle";
  const isGenerating = generateFetcher.state !== "idle";

  useFetcherToast(syncFetcher, (data) => `Resync complete — ${data.synced} images synced.`);
  useFetcherToast(editFetcher, (data) => data.succeeded ? "Alt text updated." : "Could not save the alt text. Try again.");
  useFetcherToast(generateFetcher, (data) => "single" in data
    ? data.error ?? "Alt text generated."
    : data.error ?? `Generating alt text for ${data.queued} image${data.queued === 1 ? "" : "s"}${data.skipped > 0 ? ` · ${data.skipped} skipped` : ""}.`,
  );

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // The header checkbox selects every image matching the active filter, not just
  // the current page: the loader ships all matching ids, so no round trip needed.
  const selectableIds = allMatchingIds ?? images.map((image) => image.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.includes(id));
  const toggleAllVisible = () => setSelectedIds(allSelected ? [] : selectableIds);

  const startResync = () => {
    const formData = new FormData();
    formData.set("intent", "sync");
    formData.set("productStatus", resyncStatus);
    syncFetcher.submit(formData, { method: "post" });
    showToast("Resync started.");
  };

  const openGenerateModal = (ids: string[]) => {
    setPendingGenerateIds(ids);
    setGenerationSubmitted(false);
  };

  // Preview uses a genuinely selected image so the merchant sees real output.
  const previewImage = images.find((image) => pendingGenerateIds.includes(image.id)) ?? images[0];

  const runGenerate = () => {
    const formData = new FormData();
    formData.set("intent", "generate");
    formData.set("mode", generateMode);
    formData.set("template", altTemplate);
    pendingGenerateIds.forEach((id) => formData.append("imageIds", id));
    setGenerationSubmitted(true);
    generateFetcher.submit(formData, { method: "post" });
    setSelectedIds([]);
  };

  return (
    <s-page inlineSize="large">
      <PageHeader
        title="Product Images"
        subtitle="Every image attached to your products — generate or edit their alt text."
        actions={
          <>
            <AppButton href="/app/job-history" variant="secondary">Job history</AppButton>
            <s-button command="--show" commandFor="resync-modal" variant="primary" icon="refresh" disabled={isSyncing}>
              {isSyncing ? "Resyncing..." : "Sync from Shopify"}
            </s-button>
          </>
        }
      />
      {/* <s-paragraph>{allTotal} images across your store</s-paragraph> */}

      {/* {allMissing === 0 && allTotal > 0 ? (
        <s-banner tone="success">
          You&apos;re all caught up. Every product image in your store has alt text — great for SEO and accessibility.
        </s-banner>
      ) : allTotal === 0 ? (
        <s-banner tone="info">No images synced yet. Click &quot;Sync from Shopify&quot; above.</s-banner>
      ) : null} */}

      {activeJob ? (
        <div style={{ marginTop: "1.25rem" }}>
          <JobProgress {...activeJob} />
        </div>
      ) : null}

      <div className="app-card-row" style={{ marginTop: "1.25rem", marginBottom: "1.25rem" }}>
        <StatTile icon="images" label="Total images" value={String(allTotal)} hint="Across all products" />
        <StatTile icon="check-circle" tone="success" label="With alt text" value={String(allWithAlt)} progress={allTotal > 0 ? (allWithAlt / allTotal) * 100 : 0} />
        <StatTile icon="alert-triangle" tone={allMissing > 0 ? "warning" : "success"} label="Missing alt text" value={String(allMissing)} hint={allMissing > 0 ? "Ready to generate" : "All images covered"} />
        <StatTile icon="refresh" label="Last synced" value={formatRelativeTime(lastSyncedAt)} hint={lastSyncedAt ? "From Shopify" : "Run a sync first"} />
      </div>

      <Card>
        <div className="app-search-bar">
          <div className="app-search-bar__filters">
            <s-stack direction="inline" gap="small-200">
              {[
                { value: "all", label: "All" },
                { value: "containing", label: "Containing Alt Text" },
                { value: "missing", label: `Missing Alt Text (${allMissing})` },
                { value: "completed", label: "Completed" },
                { value: "failed", label: `Failed (${allFailed})` },
              ].map((t) => (
                <AppButton key={t.value} href={`/app/product-images?tab=${t.value}`} variant={tab === t.value ? "primary" : "secondary"}>
                  {t.label}
                </AppButton>
              ))}
            </s-stack>
          </div>
          <s-button
            command="--show"
            commandFor="generate-modal"
            variant="primary"
            disabled={selectedIds.length === 0 || isGenerating || batchRunning}
            onClick={() => openGenerateModal(selectedIds)}
          >
            {batchRunning ? "Batch running…" : isGenerating ? "Generating…" : `Create alt text (${selectedIds.length})`}
          </s-button>
        </div>

        {images.length === 0 ? (
          <EmptyState
            heading={tab === "failed" ? "No failed images" : tab === "missing" ? "No missing alt text" : "No images found"}
            description={
              tab === "failed"
                ? "There are currently no images with failed alt-text generation."
                : tab === "missing"
                  ? "Every synced product image currently has alt text."
                  : "No images match this filter."
            }
          />
        ) : (
          <>
            <s-table id="product-images-table" variant="auto">
              <s-table-header-row>
                <s-table-header>
                  <div className="app-image-cell">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAllVisible}
                      aria-label={`Select all ${selectableIds.length} images`}
                    />
                    <span>Image</span>
                  </div>
                </s-table-header>
                <s-table-header><div className="app-product-column app-product-column--name">Product Name</div></s-table-header>
                <s-table-header><div className="app-product-column app-product-column--status">Product Status</div></s-table-header>
                <s-table-header><div className="app-product-column app-product-column--vendor">Product Vendor</div></s-table-header>
                <s-table-header><div className="app-product-column app-product-column--alt">Alt Text</div></s-table-header>
                <s-table-header><div className="app-product-column app-product-column--generation-status">Status</div></s-table-header>
                <s-table-header><div className="app-product-column app-product-column--actions">Actions</div></s-table-header>
              </s-table-header-row>
              <s-table-body>
                {images.map((image) => (
                  <s-table-row key={image.id}>
                    <s-table-cell>
                      <div className="app-image-cell">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(image.id)}
                          onChange={() => toggleSelected(image.id)}
                          aria-label={`Select ${image.productTitle}`}
                        />
                        <img src={image.imageUrl} alt="" width={40} height={40} style={{ objectFit: "cover" }} />
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      <div className="app-product-column app-product-column--name" title={image.productTitle}>
                        {image.productTitle}
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      <div className="app-product-column app-product-column--status" title={image.productStatus}>
                        {image.productStatus}
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      <div className="app-product-column app-product-column--vendor" title={image.productVendor || "—"}>
                        {image.productVendor || "—"}
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      <div className="app-product-column app-product-column--alt">
                        <span className="app-product-column__text" title={image.altText || "—"}>
                          {image.altText || "—"}
                        </span>
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      <div className="app-product-column app-product-column--generation-status">
                        <StatusBadge status={image.status} />
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      <div className="app-product-column app-product-column--actions">
                        <s-button
                          command="--show"
                          commandFor="generate-modal"
                          variant="secondary"
                          onClick={() => openGenerateModal([image.id])}
                        >
                          Generate
                        </s-button>
                        <AppButton
                          type="button"
                          variant="secondary"
                          command="--show"
                          commandFor="edit-alt-text-modal"
                          onClick={() => {
                            setEditingImage({ id: image.id, title: image.productTitle, altText: image.altText ?? "" });
                          }}
                        >
                          Edit
                        </AppButton>
                      </div>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
            <div className="app-actions" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", marginTop: "1rem" }}>
              <s-text color="subdued">{selectedIds.length} image{selectedIds.length === 1 ? "" : "s"} selected</s-text>
              <s-button
                command="--show"
                commandFor="generate-modal"
                variant="primary"
                disabled={selectedIds.length === 0 || isGenerating || batchRunning}
                onClick={() => openGenerateModal(selectedIds)}
              >
                {batchRunning ? "Batch running…" : `Generate for selected (${selectedIds.length})`}
              </s-button>
            </div>
            <Pagination page={page} totalPages={totalPages} basePath="/app/product-images" extraParams={{ tab }} />
          </>
        )}
      </Card>

      <s-modal id="edit-alt-text-modal" heading="Edit Alt Text">
        {editingImage ? (
          <div key={editingImage.id}>
            <s-paragraph>{editingImage.title}</s-paragraph>
            <s-text-field
              label="Alt Text"
              value={editingImage.altText}
              onInput={(event) => {
                const altText = event.currentTarget.value;
                setEditingImage((current) => (current ? { ...current, altText } : current));
              }}
            />
            <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
              <s-button command="--hide" commandFor="edit-alt-text-modal" variant="secondary" onClick={() => setEditingImage(null)}>Cancel</s-button>
              <s-button
                command="--hide"
                commandFor="edit-alt-text-modal"
                variant="primary"
                onClick={() => {
                  const formData = new FormData();
                  formData.set("intent", "save-edit");
                  formData.set("imageId", editingImage.id);
                  formData.set("altText", editingImage.altText);
                  editFetcher.submit(formData, { method: "post" });
                  setEditingImage(null);
                }}
              >
                Save
              </s-button>
            </div>
          </div>
        ) : null}
      </s-modal>

      <s-modal id="resync-modal" heading="Resync Product Images">
        <ResyncOptions value={resyncStatus} onChange={setResyncStatus} />
        <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
          <s-button command="--hide" commandFor="resync-modal" variant="secondary">Cancel</s-button>
          <s-button command="--hide" commandFor="resync-modal" variant="primary" onClick={startResync}>Resync</s-button>
        </div>
      </s-modal>

      <s-modal id="generate-modal" heading="Generate Alt Text">
        {generationSubmitted ? (
          <div className="app-generation-results">
            {isGenerating ? (
              <GenerationAnimation
                count={pendingGenerateIds.length}
                estimate={pendingGenerateIds.length > 1 ? estimateDurationLabel(pendingGenerateIds.length, generateMode) : undefined}
              />
            ) : generateFetcher.data && "single" in generateFetcher.data ? (
              <>
                <div className={`app-generation-outcome${generateFetcher.data.succeeded ? "" : " app-generation-outcome--warning"}`}>
                  <span className="app-generation-outcome__icon" aria-hidden="true">
                    <s-icon type={generateFetcher.data.succeeded ? "check-circle" : "alert-triangle"} />
                  </span>
                  <h3 className="app-generation-outcome__title">
                    {generateFetcher.data.succeeded ? "Alt text saved" : "Generation didn’t finish"}
                  </h3>
                  <p className="app-generation-outcome__copy">
                    {generateFetcher.data.succeeded
                      ? generateFetcher.data.altText ?? "Your image has been updated in Shopify."
                      : generateFetcher.data.error ?? "Something went wrong. Try again."}
                  </p>
                </div>
                <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
                  <s-button command="--hide" commandFor="generate-modal" variant="primary">Close</s-button>
                </div>
              </>
            ) : (
              <>
                <div className={`app-generation-outcome${generateFetcher.data?.error ? " app-generation-outcome--warning" : ""}`}>
                  <span className="app-generation-outcome__icon" aria-hidden="true">
                    <s-icon type={generateFetcher.data?.error ? "alert-triangle" : "wand"} />
                  </span>
                  <h3 className="app-generation-outcome__title">
                    {generateFetcher.data?.error ? "Couldn’t start generating" : "Writing your alt text"}
                  </h3>
                  <p className="app-generation-outcome__copy">
                    {generateFetcher.data?.error
                      ?? `${generateFetcher.data?.queued ?? 0} image${generateFetcher.data?.queued === 1 ? "" : "s"} in progress`}
                  </p>
                  {!generateFetcher.data?.error ? (
                    <div className="app-generation-outcome__meta">
                      <span className="app-generation-outcome__chip">{estimateDurationLabel(generateFetcher.data?.queued ?? 0, generateMode)}</span>
                      {generateFetcher.data?.skipped ? (
                        <span className="app-generation-outcome__chip">{generateFetcher.data.skipped} skipped</span>
                      ) : null}
                    </div>
                  ) : null}
                  {!generateFetcher.data?.error ? (
                    <p className="app-generation-outcome__hint">
                      Close this and keep working — the progress bar at the top of the page updates as each image finishes.
                    </p>
                  ) : null}
                </div>
                <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
                  <s-button command="--hide" commandFor="generate-modal" variant="primary">Close</s-button>
                </div>
              </>
            )}
          </div>
        ) : (
          <>
        <GenerateModePicker mode={generateMode} onModeChange={setGenerateMode} selectedCount={pendingGenerateIds.length} canGenerateAi={canGenerateAi} outOfCredits={outOfCredits} template={altTemplate} onTemplateChange={setAltTemplate} kind="product" savedTemplates={savedTemplates} previewFields={previewImage ? { title: previewImage.productTitle, handle: previewImage.productHandle, vendor: previewImage.productVendor, variantLabel: previewImage.variantLabel, position: previewImage.position, imageUrl: previewImage.imageUrl } : null} />
        <div className="app-actions" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "0.75rem" }}>
          {batchBlocked ? <span className="app-batch-blocked-note">A batch is already running — wait for it to finish.</span> : null}
          <s-button variant="primary" disabled={batchBlocked} onClick={runGenerate}>Generate</s-button>
        </div>
          </>
        )}
      </s-modal>

      {/* Lets the success effects dismiss the dialog through Polaris' command API. */}
      <div hidden>
        <s-button id="close-generate-modal" command="--hide" commandFor="generate-modal">Close</s-button>
      </div>

      {celebration ? (
        <CelebrationOverlay message={celebration} onDone={() => setCelebration(null)} />
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
