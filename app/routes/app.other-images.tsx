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
import { EmptyState } from "../components/EmptyState";
import { GenerateModePicker } from "../components/GenerateModePicker";
import { useToast } from "../components/Toast";
import { useFetcherToast } from "../hooks/useFetcherToast";
import prisma from "../db.server";
import { generateAltText, generateTemplateAltText } from "../lib/alt-text-generator.server";
import { updateFileAltText } from "../lib/image-mutations.server";
import { getAppSettings, resolveAiConfig } from "../lib/settings.server";
import { getBillingAccount, hasCredits, deductCredit, canUseCustomAi } from "../lib/billing.server";
import { createJob, completeJob } from "../lib/job-history.server";
import { markOtherImageFailedIfIncomplete } from "../lib/product-image-status.server";
import type { AltTextTone } from "../lib/tone-options";
import type { AltTextLanguage } from "../lib/language-options";
import { syncOtherImagesWithAutomation } from "../lib/other-images-sync.server";

const PAGE_SIZE = 10;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
  const tab = url.searchParams.get("tab") || "all";
  const productImageIds = (
    await prisma.productImage.findMany({
      where: { shop },
      select: { shopifyImageId: true },
    })
  ).map((image) => image.shopifyImageId);

  const where = {
    shop,
    ...(productImageIds.length > 0 ? { shopifyFileId: { notIn: productImageIds } } : {}),
    ...(tab === "containing" ? { altText: { not: "" } } : {}),
    ...(tab === "missing" ? { OR: [{ altText: null }, { altText: "" }] } : {}),
    ...(tab === "processing" ? { status: "processing" } : {}),
    ...(tab === "completed" ? { status: "completed" } : {}),
    ...(tab === "failed" ? { status: "failed", OR: [{ altText: null }, { altText: "" }] } : {}),
  };

  const totalCount = await prisma.otherImage.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const storedImages = await prisma.otherImage.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });
  const images = storedImages.map((image) => image.altText && image.status !== "completed"
    ? { ...image, status: "completed" }
    : image);

  const otherImagesWhere = {
    shop,
    ...(productImageIds.length > 0 ? { shopifyFileId: { notIn: productImageIds } } : {}),
  };
  const allTotal = await prisma.otherImage.count({ where: otherImagesWhere });
  const allMissing = await prisma.otherImage.count({ where: { ...otherImagesWhere, OR: [{ altText: null }, { altText: "" }] } });
  const allWithAlt = allTotal - allMissing;
  const allFailed = await prisma.otherImage.count({
    where: { ...otherImagesWhere, status: "failed", OR: [{ altText: null }, { altText: "" }] },
  });
  const billing = await getBillingAccount(shop);
  const settings = await getAppSettings(shop);
  const aiConfig = resolveAiConfig(settings);

  return { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, billing, canGenerateAi: canUseCustomAi(billing.planTier) && Boolean(aiConfig.apiKey) };
};

async function generateForFile(shop: string, imageId: string, mode: "ai" | "template", template?: string) {
  const image = await prisma.otherImage.findUnique({ where: { id: imageId } });
  if (!image || image.shop !== shop) return { succeeded: false };

  if (mode === "template") {
    const settings = await getAppSettings(shop);
    const result = generateTemplateAltText({
      productTitle: image.fileName,
      targetKeywords: settings.targetKeywords,
      template,
    });
    return { succeeded: true, altText: result.altText };
  }

  if (!(await hasCredits(shop))) return { succeeded: false, outOfCredits: true };

  const billing = await getBillingAccount(shop);
  if (!canUseCustomAi(billing.planTier)) return { succeeded: false, accessDenied: true };

  await prisma.otherImage.update({ where: { id: imageId }, data: { status: "processing" } });

  const settings = await getAppSettings(shop);
  const aiConfig = resolveAiConfig(settings);
  if (!aiConfig.apiKey) return { succeeded: false, missingApiKey: true };
  const result = await generateAltText({
    imageUrl: image.imageUrl,
    productTitle: image.fileName,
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
    await markOtherImageFailedIfIncomplete(shop, imageId);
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
    try {
      const result = await syncOtherImagesWithAutomation(admin, shop);
      return { ...result, error: null };
    } catch (error) {
      console.error("[other-images] Sync failed:", error);
      return { synced: 0, error: "Could not reach Shopify. Check your connection and try syncing again." };
    }
  }

  if (intent === "save-edit") {
    const imageId = String(formData.get("imageId") ?? "");
    const altText = String(formData.get("altText") ?? "").trim();
    const image = await prisma.otherImage.findUnique({ where: { id: imageId } });
    if (!image || image.shop !== shop) return { succeeded: false };

    const mutation = await updateFileAltText(admin, image.shopifyFileId, altText);
    if (mutation.succeeded) {
      await prisma.otherImage.update({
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
    let succeeded = 0;
    let failed = 0;
    const results: { id: string; imageUrl: string; productTitle: string; altText?: string; succeeded: boolean; error?: string }[] = [];

    for (const imageId of ids) {
      const image = await prisma.otherImage.findUnique({ where: { id: imageId } });
      if (!image || image.shop !== shop) {
        failed += 1;
        results.push({ id: imageId, imageUrl: "", productTitle: "Unknown image", succeeded: false, error: "Image was not found." });
        continue;
      }
      const genResult = await generateForFile(shop, imageId, mode, template);
      if (genResult.succeeded && genResult.altText) {
        const mutation = await updateFileAltText(admin, image.shopifyFileId, genResult.altText);
        if (mutation.succeeded) {
          if (mode === "ai") await deductCredit(shop);
          await prisma.otherImage.update({
            where: { id: imageId },
            data: { altText: genResult.altText, status: "completed" },
          });
          succeeded += 1;
          results.push({ id: image.id, imageUrl: image.imageUrl, productTitle: image.fileName ?? "Shopify file", altText: genResult.altText, succeeded: true });
        } else {
          failed += 1;
          await markOtherImageFailedIfIncomplete(shop, imageId);
          results.push({ id: image.id, imageUrl: image.imageUrl, productTitle: image.fileName ?? "Shopify file", succeeded: false, error: mutation.userErrors[0]?.message ?? "Shopify could not save the alt text." });
        }
      } else {
        failed += 1;
        results.push({ id: image.id, imageUrl: image.imageUrl, productTitle: image.fileName ?? "Shopify file", succeeded: false, error: genResult.outOfCredits ? "Not enough credits." : genResult.accessDenied ? "AI generation requires a Growth or Scale plan." : genResult.missingApiKey ? "Add your own AI API key in Settings." : "AI generation failed. Check your provider key and server log." });
        if (genResult.outOfCredits) break;
      }
    }

    await completeJob(job.id, { imagesSucceeded: succeeded, imagesFailed: failed, creditsUsed: mode === "ai" ? succeeded : 0 });
    return { succeeded, failed, results };
  }

  return null;
};

export default function OtherImages() {
  const { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, billing, canGenerateAi } = useLoaderData<typeof loader>();
  const { showToast } = useToast();

  const syncFetcher = useFetcher<{ synced: number; autoGenerated?: number; error: string | null }>();
  const generateFetcher = useFetcher<{
    succeeded: number;
    failed: number;
    results: { id: string; imageUrl: string; productTitle: string; altText?: string; succeeded: boolean; error?: string }[];
  }>();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingGenerateIds, setPendingGenerateIds] = useState<string[]>([]);
  const [generateMode, setGenerateMode] = useState<"ai" | "template">(canGenerateAi ? "ai" : "template");
  const [altTemplate, setAltTemplate] = useState("{{title}}");
  const [generationSubmitted, setGenerationSubmitted] = useState(false);
  const editingImage = images.find((image) => image.id === editingId);

  const outOfCredits = billing.creditBalance <= 0;
  const isSyncing = syncFetcher.state !== "idle";
  const isGenerating = generateFetcher.state !== "idle";

  useFetcherToast(syncFetcher, (data) => data.error
    ?? `Sync complete — ${data.synced} images synced${data.autoGenerated ? ` · ${data.autoGenerated} alt text generated` : ""}.`);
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

  const startSync = () => {
    const formData = new FormData();
    formData.set("intent", "sync");
    syncFetcher.submit(formData, { method: "post" });
    showToast("Sync started.");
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
        title="Other Images"
        actions={
          <>
            <AppButton href="/app/job-history" variant="secondary">Job history</AppButton>
            <s-button variant="primary" icon="refresh" disabled={isSyncing} onClick={startSync}>
              {isSyncing ? "Syncing..." : "Sync Images"}
            </s-button>
          </>
        }
      />
      <s-paragraph>Non-product images from your Shopify Files — banners, theme assets, and more.</s-paragraph>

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
                <AppButton key={t.value} href={`/app/other-images?tab=${t.value}`} variant={tab === t.value ? "primary" : "secondary"}>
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
            heading={tab === "failed" ? "No failed images" : tab === "missing" ? "No missing alt text" : "No unattached images found"}
            description={tab === "failed" ? "There are currently no failed generations." : tab === "missing" ? "Every unattached image has alt text." : "Sync to find Shopify Files that are not attached to products."}
          />
        ) : (
          <>
            <s-table variant="auto">
              <s-table-header-row>
                <s-table-header>
                  <div className="app-image-cell">
                    <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} aria-label="Select all images on this page" />
                    <span>Image</span>
                  </div>
                </s-table-header>
                <s-table-header>Alt Text</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header>Actions</s-table-header>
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
                          aria-label="Select image"
                        />
                        <img src={image.imageUrl} alt="" width={40} height={40} style={{ objectFit: "cover" }} />
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      {image.altText || "—"}
                    </s-table-cell>
                    <s-table-cell>
                      <StatusBadge status={image.status} />
                    </s-table-cell>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small-200">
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
                      </s-stack>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
            <div className="app-actions" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", marginTop: "1rem" }}>
              <s-text color="subdued">{selectedIds.length} image{selectedIds.length === 1 ? "" : "s"} selected</s-text>
              <s-button command="--show" commandFor="generate-modal" variant="primary" disabled={selectedIds.length === 0 || isGenerating} onClick={() => openGenerateModal(selectedIds)}>
                {`Generate for selected (${selectedIds.length})`}
              </s-button>
            </div>
            <Pagination page={page} totalPages={totalPages} basePath="/app/other-images" extraParams={{ tab }} />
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
                        {result.succeeded ? <p className="app-generation-result-card__alt">{result.altText}</p> : <p className="app-generation-result-card__error">{result.error}</p>}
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
        <GenerateModePicker mode={generateMode} onModeChange={setGenerateMode} selectedCount={pendingGenerateIds.length} canGenerateAi={canGenerateAi} outOfCredits={outOfCredits} template={altTemplate} onTemplateChange={setAltTemplate} kind="file" />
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
