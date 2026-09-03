import { authenticate, BILLING_PLANS } from "../shopify.server";
import { setPlan, addCredits } from "./billing.server";

type AdminAuthResult = Awaited<ReturnType<typeof authenticate.admin>>;

const PLAN_BY_BILLING_PLAN: Record<string, { tier: string; interval: "monthly" | "annual" }> = {
  [BILLING_PLANS.starterMonthly]: { tier: "starter", interval: "monthly" },
  [BILLING_PLANS.starterAnnual]: { tier: "starter", interval: "annual" },
  [BILLING_PLANS.growthMonthly]: { tier: "growth", interval: "monthly" },
  [BILLING_PLANS.growthAnnual]: { tier: "growth", interval: "annual" },
  [BILLING_PLANS.scaleMonthly]: { tier: "scale", interval: "monthly" },
  [BILLING_PLANS.scaleAnnual]: { tier: "scale", interval: "annual" },
};

/**
 * Kicks off a real Shopify recurring subscription for the given plan tier and
 * returns the confirmation URL the merchant must be redirected to.
 */
export async function requestPlanSubscription(
  auth: AdminAuthResult,
  planTier: "starter" | "growth" | "scale",
  billingInterval: "monthly" | "annual",
  returnUrl: string,
): Promise<string> {
  const prices = {
    starter: { monthly: 10, annual: 99 },
    growth: { monthly: 50, annual: 499 },
    scale: { monthly: 99, annual: 990 },
  } as const;
  const planName = BILLING_PLANS[`${planTier}${billingInterval === "annual" ? "Annual" : "Monthly"}` as keyof typeof BILLING_PLANS];
  const response = await auth.admin.graphql(
    `#graphql
      mutation CreateAppSubscription($name: String!, $returnUrl: URL!, $test: Boolean!, $lineItems: [AppSubscriptionLineItemInput!]!) {
        appSubscriptionCreate(name: $name, returnUrl: $returnUrl, test: $test, lineItems: $lineItems) {
          confirmationUrl
          userErrors { field message }
        }
      }
    `,
    {
      variables: {
        name: planName,
        returnUrl,
        test: process.env.NODE_ENV !== "production",
        lineItems: [{
          plan: {
            appRecurringPricingDetails: {
              price: { amount: prices[planTier][billingInterval], currencyCode: "USD" },
              interval: billingInterval === "annual" ? "ANNUAL" : "EVERY_30_DAYS",
            },
          },
        }],
      },
    },
  );
  const json = await response.json();
  const payload = json.data?.appSubscriptionCreate;
  if (payload?.userErrors?.length || !payload?.confirmationUrl) {
    const error = new Error(payload?.userErrors?.map((item: { message: string }) => item.message).join("; ") || "Shopify did not return a checkout URL.");
    Object.assign(error, { errorData: payload?.userErrors ?? [] });
    throw error;
  }
  return payload.confirmationUrl;
}

/**
 * Kicks off a real Shopify one-time purchase for a credit top-up.
 */
export async function requestCreditsTopUp(
  auth: AdminAuthResult,
  amountUsd: number,
  creditsGranted: number,
  returnUrl: string,
): Promise<never> {
  return auth.billing.request({
    plan: BILLING_PLANS.creditsTopUp,
    isTest: process.env.NODE_ENV !== "production",
    returnUrl: `${returnUrl}?topupCredits=${creditsGranted}`,
    amount: amountUsd,
    currencyCode: "USD",
  });

}

/**
 * Called once the merchant lands back on our app after approving a subscription
 * charge — checks for an active subscription and syncs the local plan/credits.
 */
export async function reconcileActiveSubscription(auth: AdminAuthResult, shop: string) {
  const billingCheck = await auth.billing.check({
    plans: Object.values(BILLING_PLANS).filter((p) => p !== BILLING_PLANS.creditsTopUp),
    isTest: process.env.NODE_ENV !== "production",
    returnObject: true,
  });

  const activeSub = billingCheck.appSubscriptions[0];
  if (!activeSub) return null;

  const billingPlanName = activeSub.name;
  const matchedPlan = PLAN_BY_BILLING_PLAN[billingPlanName];
  if (!matchedPlan) return null;

  return setPlan(shop, matchedPlan.tier, matchedPlan.interval, activeSub.id);
}

/**
 * Called on return from a credit top-up purchase confirmation.
 */
export async function grantToppedUpCredits(shop: string, credits: number) {
  return addCredits(shop, credits);
}
