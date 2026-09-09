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
import { useToast } from "../components/Toast";
import { useFetcherToast } from "../hooks/useFetcherToast";
import { useLivePolling } from "../hooks/useLivePolling";
import prisma from "../db.server";
import { updateFileAltText } from "../lib/image-mutations.server";
import { getAppSettings, resolveAiConfig } from "../lib/settings.server";
import { getBillingAccount, canUseCustomAi } from "../lib/billing.server";
import { syncOtherImagesWithAutomation } from "../lib/other-images-sync.server";
import { enqueueAltTextGeneration } from "../lib/enqueue-alt-text.server";
import { generateSingleAltText } from "../lib/generate-single.server";
import { estimateDurationLabel } from "../lib/estimate-duration";
import { formatRelativeTime } from "../lib/format-relative-time";
import { listTemplates } from "../lib/alt-text-templates.server";
import { getActiveJobProgress, getLastSyncAt } from "../lib/job-history.server";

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

  const otherImagesWhere = {
    shop,
    ...(productImageIds.length > 0 ? { shopifyFileId: { notIn: productImageIds } } : {}),
  };
  // One parallel round trip instead of eight sequential ones — this loader
  // re-runs every few seconds while a batch is processing.
  const [totalCount, storedImages, matchingIdRows, allTotal, allMissing, allFailed, allProcessing, billing, settings] = await Promise.all([
    prisma.otherImage.count({ where }),
    prisma.otherImage.findMany({
      where,
      // Stable sort: cuids are creation-ordered, so editing an image's alt text
      // doesn't reshuffle it to the top of the list the way updatedAt would.
      orderBy: { id: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    // Ids of every image matching the current filter, one over the limit so we
    // can tell "exactly at the cap" from "too many".
    prisma.otherImage.findMany({
      where,
      select: { id: true },
      orderBy: { id: "desc" },
      take: SELECT_ALL_LIMIT + 1,
    }),
    prisma.otherImage.count({ where: otherImagesWhere }),
    prisma.otherImage.count({ where: { ...otherImagesWhere, OR: [{ altText: null }, { altText: "" }] } }),
    prisma.otherImage.count({ where: { ...otherImagesWhere, status: "failed", OR: [{ altText: null }, { altText: "" }] } }),
    prisma.otherImage.count({ where: { shop, status: "processing" } }),
    getBillingAccount(shop),
    getAppSettings(shop),
  ]);
  const activeJob = await getActiveJobProgress(shop, "other");
  const savedTemplates = await listTemplates(shop);
  const lastSyncedAt = await getLastSyncAt(shop, "sync_files");
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  // Keep a live "processing" state (queued for regeneration) visible; only
  // coerce stale not_generated/failed rows that already have alt text.
  const images = storedImages.map((image) => image.altText && image.status !== "completed" && image.status !== "processing"
    ? { ...image, status: "completed" }
    : image);
  const allWithAlt = allTotal - allMissing;
  const allMatchingIds = matchingIdRows.length > SELECT_ALL_LIMIT
    ? null
    : matchingIdRows.map((row) => row.id);
  const aiConfig = resolveAiConfig(settings);

  return { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, allProcessing, activeJob, allMatchingIds, savedTemplates, lastSyncedAt, billing, canGenerateAi: canUseCustomAi(billing.planTier) && Boolean(aiConfig.apiKey) };
};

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
        return { jobId: null, queued: 0, skipped: ids.length, error };
      }
    }
    // A single image generates synchronously in the request; the queue and
    // job records are only for bulk batches.
    if (ids.length === 1) {
      return generateSingleAltText({ admin, shop, imageType: "other", imageId: ids[0], mode, template });
    }
    // Only one batch at a time: a second one would queue behind the first and
    // make the on-page progress ambiguous.
    if (await getActiveJobProgress(shop, "other")) {
      return {
        jobId: null,
        queued: 0,
        skipped: ids.length,
        error: "A batch is already generating. Wait for it to finish before starting another.",
      };
    }
    return enqueueAltTextGeneration({
      shop,
      imageType: "other",
      imageIds: ids,
      mode,
      template,
    });
  }

  return null;
};

export default function OtherImages() {
  const { images, page, totalPages, tab, allTotal, allWithAlt, allMissing, allFailed, allProcessing, activeJob, allMatchingIds, savedTemplates, lastSyncedAt, billing, canGenerateAi } = useLoaderData<typeof loader>();
  const { showToast } = useToast();
  // Keep statuses fresh while the background worker is processing a batch.
  useLivePolling(allProcessing > 0 || activeJob !== null);

  const syncFetcher = useFetcher<{ synced: number; autoGenerated?: number; error: string | null }>();
  const generateFetcher = useFetcher<
    | { jobId: string | null; queued: number; skipped: number; error?: string }
    | { single: true; succeeded: boolean; altText?: string; error?: string }
  >();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingImage, setEditingImage] = useState<{ id: string; title: string; altText: string } | null>(null);
  const editFetcher = useFetcher<{ succeeded: boolean }>();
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

  useFetcherToast(syncFetcher, (data) => data.error
    ?? `Sync complete — ${data.synced} images synced${data.autoGenerated ? ` · ${data.autoGenerated} alt text generated` : ""}.`);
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

      {activeJob ? (
        <div style={{ marginTop: "1.25rem" }}>
          <JobProgress {...activeJob} />
        </div>
      ) : null}

      <div className="app-card-row" style={{ marginTop: "1.25rem", marginBottom: "1.25rem" }}>
        <StatTile icon="images" label="Total images" value={String(allTotal)} hint="From Shopify Files" />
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
            disabled={selectedIds.length === 0 || isGenerating || batchRunning}
            onClick={() => openGenerateModal(selectedIds)}
          >
            {batchRunning ? "Batch running…" : isGenerating ? "Generating…" : `Create alt text (${selectedIds.length})`}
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
                    <input type="checkbox" checked={allSelected} onChange={toggleAllVisible} aria-label={`Select all ${selectableIds.length} images`} />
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
                          onClick={() => {
                            setEditingImage({ id: image.id, title: image.fileName ?? "Shopify file", altText: image.altText ?? "" });
                          }}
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
              <s-button command="--show" commandFor="generate-modal" variant="primary" disabled={selectedIds.length === 0 || isGenerating || batchRunning} onClick={() => openGenerateModal(selectedIds)}>
                {batchRunning ? "Batch running…" : `Generate for selected (${selectedIds.length})`}
              </s-button>
            </div>
            <Pagination page={page} totalPages={totalPages} basePath="/app/other-images" extraParams={{ tab }} />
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
        <GenerateModePicker mode={generateMode} onModeChange={setGenerateMode} selectedCount={pendingGenerateIds.length} canGenerateAi={canGenerateAi} outOfCredits={outOfCredits} template={altTemplate} onTemplateChange={setAltTemplate} kind="file" savedTemplates={savedTemplates} previewFields={previewImage ? { title: previewImage.fileName, imageUrl: previewImage.imageUrl } : null} />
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
