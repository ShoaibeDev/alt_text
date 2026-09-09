import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppButton } from "../components/AppButton";
import { Card, StatTile } from "../components/Card";
import { DashboardHeader } from "../components/DashboardHeader";
import { GettingStarted } from "../components/GettingStarted";
import { useToast } from "../components/Toast";
import { useFetcherToast } from "../hooks/useFetcherToast";
import { ResyncOptions } from "../components/ResyncOptions";
import prisma from "../db.server";
import { syncProductImages, syncOtherImages } from "../lib/sync-images.server";
import { getAppSettings } from "../lib/settings.server";
import { getBillingAccount } from "../lib/billing.server";
import { getRecentJobs, createJob, completeJob } from "../lib/job-history.server";

function greetingForHour(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  const totalImages = await prisma.productImage.count({ where: { shop } });
  const withAltText = await prisma.productImage.count({ where: { shop, status: "completed" } });
  const missingAltText = totalImages - withAltText;

  const settings = await getAppSettings(shop);
  const billing = await getBillingAccount(shop);
  const hasChosenTemplate = (await prisma.altTextTemplate.count({ where: { shop, isDefault: true } })) > 0;
  const recentJobs = await getRecentJobs(shop, 5);

  const daysSinceCycleStart = Math.max(
    1,
    (Date.now() - new Date(billing.cycleStartedAt).getTime()) / (1000 * 60 * 60 * 24),
  );
  const creditsUsed = billing.creditsGrantedTotal - billing.creditBalance;
  const dailyRate = creditsUsed / daysSinceCycleStart;
  const creditsRunwayDays = dailyRate > 0 ? Math.ceil(billing.creditBalance / dailyRate) : null;

  const shopName = shop.replace(/\.myshopify\.com$/, "");
  const greeting = `${greetingForHour(new Date().getHours())}, ${shopName}`;

  return {
    hasChosenTemplate,
    greeting,
    totalImages,
    withAltText,
    missingAltText,
    settings,
    billing,
    recentJobs,
    creditsRunwayDays,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "sync") {
    const productStatus = (String(formData.get("productStatus") ?? "all")) as "active" | "draft" | "all";
    const job = await createJob(shop, "sync", 0);
    try {
      const productCount = await syncProductImages(admin, shop, productStatus);
      const otherCount = await syncOtherImages(admin, shop);
      await completeJob(job.id, { imagesSucceeded: productCount + otherCount, imagesFailed: 0, creditsUsed: 0 });
      return { synced: productCount + otherCount };
    } catch (error) {
      console.error("[dashboard] sync failed:", error);
      await completeJob(job.id, { imagesSucceeded: 0, imagesFailed: 1, creditsUsed: 0 });
      return { synced: 0 };
    }
  }

  return null;
};

export default function Dashboard() {
  const { greeting, totalImages, withAltText, missingAltText, settings, recentJobs, hasChosenTemplate } =
    useLoaderData<typeof loader>();
  const syncFetcher = useFetcher<{ synced: number }>();
  const { showToast } = useToast();
  const [resyncStatus, setResyncStatus] = useState<"active" | "draft" | "all">("active");
  const isSyncing = syncFetcher.state !== "idle";
  const withAltPercent = totalImages > 0 ? Math.round((withAltText / totalImages) * 100) : 0;

  useFetcherToast(syncFetcher, (data) => `Resync complete — ${data.synced} images synced.`);

  const startSync = () => {
    const formData = new FormData();
    formData.set("intent", "sync");
    formData.set("productStatus", resyncStatus);
    syncFetcher.submit(formData, { method: "post" });
    showToast("Resync started.");
  };

  return (
    <s-page inlineSize="large">
      <DashboardHeader
        greeting={greeting}
        subtitle={
          missingAltText === 0 && totalImages > 0
            ? "Every image in your catalog has alt text. Nice work."
            : "Sync your catalog and add alt text to every image."
        }
        actions={
          <AppButton variant="primary" disabled={isSyncing} command="--show" commandFor="resync-modal">
            {isSyncing ? "Resyncing..." : "Sync from Shopify"}
          </AppButton>
        }
      />

      <GettingStarted
        steps={[
          {
            label: "Sync your Shopify catalog",
            detail: `We've imported ${totalImages} image${totalImages === 1 ? "" : "s"}. ${missingAltText} still missing alt text.`,
            done: totalImages > 0,
            action: { label: "Go to images", href: "/app/product-images" },
          },
          {
            label: "Pick an alt-text template",
            detail: "Choose the pattern we apply to your images, or create your own from product fields.",
            done: hasChosenTemplate,
            action: { label: "Choose template", href: "/app/templates" },
          },
          {
            label: "Set your brand voice",
            detail: "Language, tone, and keywords shape every alt text we write.",
            done: settings.id !== "",
            action: { label: "Edit settings", href: "/app/settings" },
          },
          {
            label: "Generate your first batch",
            detail: "Select images and generate alt text to see it applied in Shopify.",
            done: withAltText > 0,
            action: { label: "Generate now", href: "/app/product-images" },
          },
          {
            label: "Turn on auto-generate",
            detail: "New product and Shopify Files images get alt text automatically as they arrive.",
            done: settings.autoGenerateOnSync,
            action: { label: "Turn it on", href: "/app/settings" },
          },
        ]}
      />

      <div className="app-card-row" style={{ marginTop: "1.25rem", marginBottom: "1.25rem" }}>
        <StatTile icon="images" label="Total images" value={String(totalImages)} hint="Synced from Shopify" />
        <StatTile icon="check-circle" tone="success" label="With alt text" value={`${withAltText} · ${withAltPercent}%`} progress={withAltPercent} />
        <StatTile icon="alert-triangle" tone={missingAltText > 0 ? "warning" : "success"} label="Missing alt text" value={String(missingAltText)} hint={missingAltText > 0 ? "Ready to generate" : "All images covered"} />
      </div>

      <Card heading="Recent activity">
        {recentJobs.length === 0 ? (
          <s-banner tone="info">No jobs yet — sync your catalog to get started.</s-banner>
        ) : (
          <s-table variant="auto">
            <s-table-header-row>
              <s-table-header>Job</s-table-header>
              <s-table-header>Images</s-table-header>
              <s-table-header>Credits</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Started</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {recentJobs.map((job) => (
                <s-table-row key={job.id}>
                  <s-table-cell>{job.kind === "sync" ? "Sync" : "AI Generate"}</s-table-cell>
                  <s-table-cell>{job.imagesSucceeded + job.imagesFailed} of {job.imagesTotal || job.imagesSucceeded + job.imagesFailed}</s-table-cell>
                  <s-table-cell>{job.creditsUsed}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={job.status === "completed" ? "success" : job.status === "failed" ? "critical" : "neutral"}>
                      {job.status}
                    </s-badge>
                  </s-table-cell>
                  <s-table-cell>{new Date(job.startedAt).toLocaleString()}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </Card>

      <div className="app-benefits-grid" aria-label="Altloom AI benefits">
        {/* Languages — hidden with the AI flow: templates copy product fields
            verbatim, so there is nothing to translate right now.
        <article className="app-benefit-card">
          <div className="app-benefit-card__icon"><s-icon type="globe" /></div>
          <h2>80+ languages</h2>
          <p>Generate natural alt text in the language your storefront and customers use.</p>
        </article>
        */}
        <article className="app-benefit-card">
          <div className="app-benefit-card__icon"><s-icon type="bolt" /></div>
          <h2>Generate in bulk</h2>
          <p>Select multiple product images, create their alt text together, and review the results.</p>
        </article>
        <article className="app-benefit-card">
          <div className="app-benefit-card__icon"><s-icon type="check-circle" /></div>
          <h2>Consistent brand voice</h2>
          <p>Apply your preferred tone, target keywords, and forbidden words to every generation.</p>
        </article>
        <article className="app-benefit-card">
          <div className="app-benefit-card__icon"><s-icon type="edit" /></div>
          <h2>Reusable templates</h2>
          <p>Save alt-text patterns built from product fields, then apply the same one across your catalog.</p>
        </article>
      </div>


      <s-modal id="resync-modal" heading="Resync Product Images">
        <ResyncOptions value={resyncStatus} onChange={setResyncStatus} />
        <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
          <s-button command="--hide" commandFor="resync-modal" variant="secondary">Cancel</s-button>
          <s-button command="--hide" commandFor="resync-modal" variant="primary" onClick={startSync}>Resync</s-button>
        </div>
      </s-modal>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
