import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { Form, useFetcher, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppButton } from "../components/AppButton";
import { Card, StatTile } from "../components/Card";
import { PageHeader } from "../components/PageHeader";
import { Pagination } from "../components/Pagination";
import { StatusBadge } from "../components/StatusBadge";
import { Choice } from "../components/PolarisChoice";
import { EmptyState } from "../components/EmptyState";
import { GenerateModePicker } from "../components/GenerateModePicker";
import { useToast } from "../components/Toast";
import { useFetcherToast } from "../hooks/useFetcherToast";
import prisma from "../db.server";
import { syncProductImages } from "../lib/sync-images.server";
import { generateAltText, generateTemplateAltText } from "../lib/alt-text-generator.server";
import type { AltTextTone } from "../lib/tone-options";
import type { AltTextLanguage } from "../lib/language-options";
import { updateProductImageAltText } from "../lib/image-mutations.server";
import { getAppSettings, resolveAiConfig } from "../lib/settings.server";
import { getBillingAccount, hasCredits, deductCredit, canUseCustomAi } from "../lib/billing.server";
import { createJob, completeJob } from "../lib/job-history.server";
import { claimProductImageForAutomation, markProductImageFailedIfIncomplete } from "../lib/product-image-status.server";

const PAGE_SIZE = 10;
const BULK_GENERATION_CONCURRENCY = 3;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker()),
  );
  return results;
}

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

  const totalCount = await prisma.productImage.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const storedImages = await prisma.productImage.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });
  // An image that has alt text is complete regardless of a stale status left
  // by an older overlapping automation attempt.
  const images = storedImages.map((image) => image.altText && image.status !== "completed"
    ? { ...image, status: "completed" }
    : image);

  const allTotal = await prisma.productImage.count({ where: { shop } });
  const allMissing = await prisma.productImage.count({
    where: { shop, OR: [{ altText: null }, { altText: "" }] },
  });
  const allWithAlt = allTotal - allMissing;
  const allFailed = await prisma.productImage.count({
    where: { shop, status: "failed", OR: [{ altText: null }, { altText: "" }] },
  });

  const settings = await getAppSettings(shop);
  const billing = await getBillingAccount(shop);

  const aiConfig = resolveAiConfig(settings);
  return { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, settings, billing, canGenerateAi: canUseCustomAi(billing.planTier) && Boolean(aiConfig.apiKey) };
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
        return { succeeded: 0, failed: ids.length, results: ids.map((id) => ({ id, imageUrl: "", productTitle: "Selected image", succeeded: false, error })) };
      }
    }
    const job = await createJob(shop, "ai_generate", ids.length);
    const billing = mode === "ai" ? await getBillingAccount(shop) : null;
    const processableIds = mode === "ai" ? ids.slice(0, billing?.creditBalance ?? 0) : ids;
    const skippedIds = ids.slice(processableIds.length);

    const results = await mapWithConcurrency(processableIds, BULK_GENERATION_CONCURRENCY, async (imageId) => {
      const image = await prisma.productImage.findUnique({ where: { id: imageId } });
      if (!image || image.shop !== shop) {
        return { id: imageId, imageUrl: "", productTitle: "Unknown image", succeeded: false, error: "Image was not found." };
      }
      const genResult = await generateForImage(shop, imageId, mode, template);
      if (genResult.succeeded && genResult.altText) {
        const mutation = await updateProductImageAltText(admin, image.shopifyProductId, image.shopifyImageId, genResult.altText);
        if (mutation.succeeded) {
          if (mode === "ai") await deductCredit(shop);
          await prisma.productImage.update({
            where: { id: imageId },
            data: { altText: genResult.altText, status: "completed" },
          });
          return { id: image.id, imageUrl: image.imageUrl, productTitle: image.productTitle, altText: genResult.altText, succeeded: true };
        }
        await markProductImageFailedIfIncomplete(shop, imageId);
        return {
          id: image.id,
          imageUrl: image.imageUrl,
          productTitle: image.productTitle,
          succeeded: false,
          error: mutation.userErrors[0]?.message ?? "Shopify could not save the alt text.",
        };
      }

      return {
        id: image.id,
        imageUrl: image.imageUrl,
        productTitle: image.productTitle,
        succeeded: false,
        error: genResult.outOfCredits ? "Not enough credits." : genResult.accessDenied ? "AI generation requires a Growth or Scale plan." : genResult.missingApiKey ? "Add your own AI API key in Settings." : "AI generation failed. Check your provider key and server log.",
      };
    });

    for (const imageId of skippedIds) {
      const image = await prisma.productImage.findFirst({ where: { id: imageId, shop } });
      results.push({
        id: imageId,
        imageUrl: image?.imageUrl ?? "",
        productTitle: image?.productTitle ?? "Unknown image",
        succeeded: false,
        error: "Not enough credits.",
      });
    }

    const succeeded = results.filter((result) => result.succeeded).length;
    const failed = results.length - succeeded;

    await completeJob(job.id, { imagesSucceeded: succeeded, imagesFailed: failed, creditsUsed: mode === "ai" ? succeeded : 0 });
    return { succeeded, failed, results };
  }

  return null;
};

export default function ProductImages() {
  const { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, billing, canGenerateAi } = useLoaderData<typeof loader>();
  const { showToast } = useToast();

  const syncFetcher = useFetcher<{ synced: number }>();
  const generateFetcher = useFetcher<{
    succeeded: number;
    failed: number;
    results: { id: string; imageUrl: string; productTitle: string; altText?: string; succeeded: boolean; error?: string }[];
  }>();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [resyncStatus, setResyncStatus] = useState<"active" | "draft" | "all">("active");
  const [pendingGenerateIds, setPendingGenerateIds] = useState<string[]>([]);
  const [generateMode, setGenerateMode] = useState<"ai" | "template">(canGenerateAi ? "ai" : "template");
  const [altTemplate, setAltTemplate] = useState("{{title}} — {{vendor}}");
  const [generationSubmitted, setGenerationSubmitted] = useState(false);
  const editingImage = images.find((image) => image.id === editingId);

  const outOfCredits = billing.creditBalance <= 0;
  const isSyncing = syncFetcher.state !== "idle";
  const isGenerating = generateFetcher.state !== "idle";

  useFetcherToast(syncFetcher, (data) => `Resync complete — ${data.synced} images synced.`);
  useFetcherToast(generateFetcher, ({ succeeded, failed }) =>
    succeeded === 1 && failed === 0
      ? "Alt tag generated."
      : `Generated ${succeeded} alt tag${succeeded === 1 ? "" : "s"}${failed > 0 ? `, ${failed} failed` : ""}.`,
  );

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allVisibleSelected = images.length > 0 && images.every((image) => selectedIds.includes(image.id));
  const toggleAllVisible = () => {
    const visibleIds = images.map((image) => image.id);
    setSelectedIds((previous) =>
      allVisibleSelected
        ? previous.filter((id) => !visibleIds.includes(id))
        : [...new Set([...previous, ...visibleIds])],
    );
  };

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
        actions={
          <>
            <AppButton href="/app/job-history" variant="secondary">Job history</AppButton>
            <s-button command="--show" commandFor="resync-modal" variant="primary" icon="refresh" disabled={isSyncing}>
              {isSyncing ? "Resyncing..." : "Sync from Shopify"}
            </s-button>
          </>
        }
      />
      <s-paragraph>{allTotal} images across your store</s-paragraph>

      {allMissing === 0 && allTotal > 0 ? (
        <s-banner tone="success">
          You&apos;re all caught up. Every product image in your store has alt text — great for SEO and accessibility.
        </s-banner>
      ) : allTotal === 0 ? (
        <s-banner tone="info">No images synced yet. Click &quot;Sync from Shopify&quot; above.</s-banner>
      ) : null}

      <div className="app-card-row" style={{ marginTop: "1.25rem", marginBottom: "1.25rem" }}>
        <StatTile icon="images" label="Total images" value={String(allTotal)} />
        <StatTile icon="check-circle" tone="success" label="With alt text" value={String(allWithAlt)} />
        <StatTile icon="alert-triangle" tone={allMissing > 0 ? "warning" : "default"} label="Missing alt text" value={String(allMissing)} />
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
            disabled={selectedIds.length === 0 || isGenerating}
            onClick={() => openGenerateModal(selectedIds)}
          >
            {isGenerating ? "Generating…" : `Create alt text (${selectedIds.length})`}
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
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      aria-label="Select all images on this page"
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
                          onClick={() => setEditingId(image.id)}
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
                disabled={selectedIds.length === 0 || isGenerating}
                onClick={() => openGenerateModal(selectedIds)}
              >
                {`Generate for selected (${selectedIds.length})`}
              </s-button>
            </div>
            <Pagination page={page} totalPages={totalPages} basePath="/app/product-images" extraParams={{ tab }} />
          </>
        )}
      </Card>

      <s-modal id="edit-alt-text-modal" heading="Edit Alt Text">
        {editingImage ? (
          <Form method="post" onSubmit={() => setEditingId(null)}>
            <input type="hidden" name="intent" value="save-edit" />
            <input type="hidden" name="imageId" value={editingImage.id} />
            <s-text-field label="Alt Text" name="altText" value={editingImage.altText ?? ""} />
            <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
              <s-button command="--hide" commandFor="edit-alt-text-modal" variant="secondary">Cancel</s-button>
              <AppButton type="submit" command="--hide" commandFor="edit-alt-text-modal" variant="primary">Save</AppButton>
            </div>
          </Form>
        ) : null}
      </s-modal>

      <s-modal id="resync-modal" heading="Resync Product Images">
        <s-choice-list
          label="Choose which product status you want to resync"
          name="resyncStatus"
          values={[resyncStatus]}
          onChange={(event: Event) => {
            const value = (event.target as HTMLElement & { values: string[] }).values[0];
            setResyncStatus(value as "active" | "draft" | "all");
          }}
        >
          <Choice value="active" details="Resync images from active products">Active products only</Choice>
          <Choice value="draft" details="Resync images from draft products">Draft products only</Choice>
          <Choice value="all" details="Resync images from all products">All products</Choice>
        </s-choice-list>
        <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
          <s-button command="--hide" commandFor="resync-modal" variant="secondary">Cancel</s-button>
          <s-button command="--hide" commandFor="resync-modal" variant="primary" onClick={startResync}>Resync</s-button>
        </div>
      </s-modal>

      <s-modal id="generate-modal" heading="Generate Alt Text">
        {generationSubmitted ? (
          <div className="app-generation-results">
            {isGenerating ? (
              <div className="app-generation-loading">
                <span className="app-generation-loading__spinner" aria-hidden="true" />
                <div>
                  <p className="app-generation-loading__title">Generating alt text…</p>
                  <p className="app-generation-loading__copy">Gemini is reviewing {pendingGenerateIds.length} image{pendingGenerateIds.length === 1 ? "" : "s"}. Keep this window open.</p>
                </div>
              </div>
            ) : (
              <>
                <div className={`app-generation-result-banner${generateFetcher.data?.failed ? " app-generation-result-banner--warning" : ""}`}>
                  {generateFetcher.data?.succeeded ?? 0} generated · {generateFetcher.data?.failed ?? 0} failed
                </div>
                <div className="app-generation-result-list">
                  {(generateFetcher.data?.results ?? []).map((result) => (
                    <div key={result.id} className="app-generation-result-card">
                      {result.imageUrl ? <img src={result.imageUrl} alt="" className="app-generation-result-card__image" /> : null}
                      <div className="app-generation-result-card__body">
                        <p className="app-generation-result-card__product">{result.productTitle}</p>
                        {result.succeeded ? (
                          <p className="app-generation-result-card__alt">{result.altText}</p>
                        ) : (
                          <p className="app-generation-result-card__error">{result.error}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end" }}>
                  <s-button command="--hide" commandFor="generate-modal" variant="primary">Close</s-button>
                </div>
              </>
            )}
          </div>
        ) : (
          <>
        <GenerateModePicker mode={generateMode} onModeChange={setGenerateMode} selectedCount={pendingGenerateIds.length} canGenerateAi={canGenerateAi} outOfCredits={outOfCredits} template={altTemplate} onTemplateChange={setAltTemplate} kind="product" />
        <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
          <s-button variant="primary" onClick={runGenerate}>Generate</s-button>
        </div>
          </>
        )}
      </s-modal>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
