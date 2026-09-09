import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useEffect, useRef } from "react";
import { Outlet, useFetcher, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { ToastProvider } from "../components/Toast";
import { getAppSettings } from "../lib/settings.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const settings = await getAppSettings(session.shop);

  // eslint-disable-next-line no-undef
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    autoSyncOtherImages: settings.autoSyncOtherImages,
  };
};

export default function App() {
  const { apiKey, autoSyncOtherImages } = useLoaderData<typeof loader>();
  const autoSyncFetcher = useFetcher();
  const autoSyncFetcherRef = useRef(autoSyncFetcher);

  useEffect(() => {
    autoSyncFetcherRef.current = autoSyncFetcher;
  }, [autoSyncFetcher]);

  useEffect(() => {
    if (!autoSyncOtherImages) return;

    const runAutoSync = () => {
      if (autoSyncFetcherRef.current.state === "idle") {
        autoSyncFetcherRef.current.submit(null, { method: "post", action: "/app/auto-sync" });
      }
    };
    runAutoSync();
    const timer = window.setInterval(runAutoSync, 60_000);
    return () => window.clearInterval(timer);
  }, [autoSyncOtherImages]);

  return (
    <AppProvider embedded apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app/product-images">Product Images</s-link>
        <s-link href="/app/other-images">Other Images</s-link>
        <s-link href="/app/templates">Templates</s-link>
        <s-link href="/app/job-history">Job History</s-link>
        <s-link href="/app/settings">Settings</s-link>
        <s-link href="/app/pricing">Pricing</s-link>
      </s-app-nav>
      <ToastProvider>
        <main className="app-layout">
          <Outlet />
        </main>
      </ToastProvider>
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
