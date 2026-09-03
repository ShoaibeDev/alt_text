import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";
import { Form, redirect, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { Card } from "../components/Card";
import { AppButton } from "../components/AppButton";
import { PageHeader } from "../components/PageHeader";
import prisma from "../db.server";
import { getBillingAccount } from "../lib/billing.server";
import { PLAN_CREDITS, PLAN_LABELS, PLAN_ANNUAL_PRICE, PLAN_MONTHLY_CREDITS, PLAN_MONTHLY_PRICE } from "../lib/plan-options";
import { requestPlanSubscription, requestCreditsTopUp, reconcileActiveSubscription, grantToppedUpCredits } from "../lib/shopify-billing.server";

const PLAN_TIERS = ["starter", "growth", "scale"] as const;
const PLAN_ICONS = { starter: "nature", growth: "chart-line", scale: "rocket" } as const;

const PLAN_FEATURES: Record<string, string[]> = {
  starter: ["Shopify catalog and image sync", "Template-based alt text", "Manual alt-text editing", "Bulk image management", "Standard support"],
  growth: ["Connect your own Gemini, OpenAI, or Claude key", "AI vision alt-text generation", "Bulk AI generation", "Product detail-based descriptions", "Brand voice and tone controls"],
  scale: ["Everything in Growth", "20,000 AI generations each month", "Advanced brand customization", "Priority processing", "Dedicated priority support"],
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const auth = await authenticate.admin(request);
  const { session } = auth;
  const url = new URL(request.url);

  const topupCredits = url.searchParams.get("topupCredits");
  const chargeId = url.searchParams.get("charge_id");
  const billingReturn = url.searchParams.get("billingReturn");
  if (topupCredits) {
    await grantToppedUpCredits(session.shop, Number(topupCredits));
    return redirect("/app/pricing");
  }
  if (chargeId || billingReturn) {
    await reconcileActiveSubscription(auth, session.shop);
    return redirect("/app/pricing");
  }

  const billing = await getBillingAccount(session.shop);
  const totalImages = await prisma.productImage.count({ where: { shop: session.shop } });

  return { billing, totalImages };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const auth = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");
  const appUrl = process.env.SHOPIFY_APP_URL || "";
  const shop = auth.session.shop;
  const storeHandle = shop.replace(/\.myshopify\.com$/i, "");
  const host = Buffer.from(`admin.shopify.com/store/${storeHandle}`).toString("base64");
  const returnUrl = new URL("/app/pricing", appUrl);
  returnUrl.searchParams.set("billingReturn", "1");
  returnUrl.searchParams.set("shop", shop);
  returnUrl.searchParams.set("host", host);
  const billingReturnUrl = returnUrl.toString();

  if (intent === "switch-plan") {
    const requestedTier = String(formData.get("planTier") ?? "starter");
    const planTier = PLAN_TIERS.includes(requestedTier as typeof PLAN_TIERS[number]) ? requestedTier as typeof PLAN_TIERS[number] : "starter";
    const billingInterval = formData.get("billingInterval") === "annual" ? "annual" : "monthly";
    try {
      const confirmationUrl = await requestPlanSubscription(auth, planTier, billingInterval, billingReturnUrl);
      return { confirmationUrl };
    } catch (error) {
      const billingMessages = Array.isArray((error as { errorData?: unknown[] })?.errorData)
        ? JSON.stringify((error as { errorData: unknown[] }).errorData)
        : String(error);
      console.error("[pricing] Shopify subscription request failed:", error);

      if (billingMessages.toLowerCase().includes("without a public distribution")) {
        return { billingError: "Shopify checkout is unavailable because this app does not have Public distribution selected. In Shopify Partner Admin, open the app, go to Distribution, and select Public distribution." };
      }

      return { billingError: "Shopify could not start the subscription. Confirm that the app has public distribution enabled and try again." };
    }
  }

  if (intent === "topup-credits") {
    const amountUsd = Number(formData.get("amountUsd") ?? 10);
    const creditsGranted = Number(formData.get("creditsGranted") ?? 1000);
    return await requestCreditsTopUp(auth, amountUsd, creditsGranted, billingReturnUrl);
  }

  return null;
};

export default function Pricing() {
  const { billing, totalImages } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [interval, setInterval] = useState<"monthly" | "annual">("monthly");

  useEffect(() => {
    if (actionData && "confirmationUrl" in actionData && actionData.confirmationUrl) {
      window.open(actionData.confirmationUrl, "_top");
    }
  }, [actionData]);

  const regensPerYear = totalImages > 0 ? Math.round(PLAN_CREDITS.starter / totalImages) : null;

  return (
    <s-page inlineSize="large">
      <div className="app-pricing-page">
      <PageHeader
        title="Pricing"
        subtitle="Choose a plan that fits your catalog, or add extra credits whenever you need them."
      />
      {actionData && "billingError" in actionData && actionData.billingError ? <s-banner tone="critical">{actionData.billingError}</s-banner> : null}
      {actionData && "confirmationUrl" in actionData && actionData.confirmationUrl ? (
        <s-banner tone="info">Checkout is ready. If it did not open automatically, <a href={actionData.confirmationUrl} target="_top" rel="noreferrer">continue to Shopify checkout</a>.</s-banner>
      ) : null}

      

      
      <div className="app-billing-toggle-wrap">
        <div className="app-billing-toggle" aria-label="Billing interval">
        <button type="button" className={interval === "monthly" ? "app-billing-toggle__btn app-billing-toggle__btn--active" : "app-billing-toggle__btn"} onClick={() => setInterval("monthly")}>
          Monthly
        </button>
        <button type="button" className={interval === "annual" ? "app-billing-toggle__btn app-billing-toggle__btn--active" : "app-billing-toggle__btn"} onClick={() => setInterval("annual")}>
          Annual <span className="app-billing-toggle__badge">Save 2 months</span>
        </button>
        </div>
      </div>

      <div className="app-plan-cards">
        {PLAN_TIERS.map((tier) => {
          const displayedPrice = interval === "annual" ? PLAN_ANNUAL_PRICE[tier] : PLAN_MONTHLY_PRICE[tier];
          const credits = interval === "annual" ? PLAN_CREDITS[tier] : PLAN_MONTHLY_CREDITS[tier];
          const isCurrent = billing.planTier === tier && billing.billingInterval === interval;

          return (
            <div key={tier} className={`app-plan-card${tier === "growth" ? " app-plan-card--popular" : ""}`}>
              {tier === "growth" ? <span className="app-plan-card__ribbon app-plan-card__ribbon--popular">Most popular</span> : null}
              <div className="app-plan-card__heading">
                <span className={`app-plan-card__icon app-plan-card__icon--${tier}`}><s-icon type={PLAN_ICONS[tier]} /></span>
                <div><h3>{PLAN_LABELS[tier]}</h3>{isCurrent ? <span className="app-plan-card__current">Current</span> : null}</div>
              </div>
              <div className="app-plan-card__price">
                <span className="app-plan-card__price-currency">$</span>
                <span className="app-plan-card__price-amount">{displayedPrice}</span>
                <span className="app-plan-card__price-period">/{interval === "annual" ? "year" : "mo"}</span>
              </div>
              <p className="app-plan-card__credits">
                {interval === "annual"
                  ? `${PLAN_CREDITS[tier].toLocaleString()} credits/year · $${(PLAN_ANNUAL_PRICE[tier] / 12).toFixed(2)}/mo equivalent`
                  : `${PLAN_MONTHLY_CREDITS[tier].toLocaleString()} credits/month · billed every 30 days`}
              </p>
              <div className="app-plan-card__image-limit">
                <s-icon type={tier === "starter" ? "edit" : "images"} size="small" />
                {tier === "starter" ? (
                  <span><strong>Core alt-text tools</strong> without AI key access</span>
                ) : (
                  <span>Generate AI alt text for up to <strong>{credits.toLocaleString()} images per {interval === "annual" ? "year" : "month"}</strong></span>
                )}
              </div>

              <ul className="app-plan-card__features">
                {PLAN_FEATURES[tier].map((feature) => (
                  <li key={feature}>
                    <s-icon type="check" size="small" /> {feature}
                  </li>
                ))}
              </ul>

              <Form method="post" className="app-plan-card__action">
                <input type="hidden" name="intent" value="switch-plan" />
                <input type="hidden" name="planTier" value={tier} />
                <input type="hidden" name="billingInterval" value={interval} />
                <AppButton
                  type="submit"
                  variant={tier === "growth" ? "gradient" : "secondary"}
                  disabled={isCurrent}
                >
                  {isCurrent ? "Current plan" : `${tier === "growth" ? "Upgrade to" : "Choose"} ${PLAN_LABELS[tier]} ${interval === "annual" ? "Annual" : "Monthly"}`}
                </AppButton>
              </Form>
            </div>
          );
        })}
      </div>

      <p className="app-pricing-footnote">
        Not ready to upgrade? <span className="app-upgrade-link">The Free plan includes catalog sync and manual alt-text editing.</span>
      </p>
      </div>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
