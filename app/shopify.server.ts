import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  BillingInterval,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";

export const BILLING_PLANS = {
  starterMonthly: "starter_monthly",
  starterAnnual: "starter_annual",
  growthMonthly: "growth_monthly",
  growthAnnual: "growth_annual",
  scaleMonthly: "scale_monthly",
  scaleAnnual: "scale_annual",
  creditsTopUp: "credits_topup",
} as const;

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.July26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  billing: {
    [BILLING_PLANS.starterMonthly]: {
      lineItems: [{ amount: 10, currencyCode: "USD", interval: BillingInterval.Every30Days }],
    },
    [BILLING_PLANS.starterAnnual]: {
      lineItems: [{ amount: 99, currencyCode: "USD", interval: BillingInterval.Annual }],
    },
    [BILLING_PLANS.growthMonthly]: {
      lineItems: [{ amount: 50, currencyCode: "USD", interval: BillingInterval.Every30Days }],
    },
    [BILLING_PLANS.growthAnnual]: {
      lineItems: [{ amount: 499, currencyCode: "USD", interval: BillingInterval.Annual }],
    },
    [BILLING_PLANS.scaleMonthly]: {
      lineItems: [{ amount: 99, currencyCode: "USD", interval: BillingInterval.Every30Days }],
    },
    [BILLING_PLANS.scaleAnnual]: {
      lineItems: [{ amount: 990, currencyCode: "USD", interval: BillingInterval.Annual }],
    },
    [BILLING_PLANS.creditsTopUp]: {
      amount: 10,
      currencyCode: "USD",
      interval: BillingInterval.OneTime,
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.July26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
