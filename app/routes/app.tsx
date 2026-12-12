import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { ensureShop } from "../lib/shop.server";
import { getPlanStatus } from "../lib/billing.server";
import { forgetPartnerPlan } from "../lib/partner-billing.server";
import { limitsForPlanName, planKeyFromSubscriptionName } from "../lib/plans";
import { savePlanChange } from "../lib/sync/plan-change.server";
import { Breadcrumbs, BrandStyles } from "../components/chrome";
import AdminLoadingBoundary from "../components/reference/AdminLoadingBoundary";
import ReferenceTheme from "../components/reference/ReferenceTheme";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing, admin } = await authenticate.admin(request);
  // Make sure our internal Shop row exists on every admin visit (idempotent).
  const shop = await ensureShop(session.shop);

  // Keep the stored plan in sync so the storefront (App Proxy) can gate Pro
  // features without a billing round-trip. The app_subscriptions/update webhook
  // handles changes between visits; this covers the first visit and any webhook
  // that was missed.
  // planOverride wins over billing, and the sync below must not undo it.
  //
  // Shopify sends the merchant back from its plan page to the plan's welcome
  // link, or to the app home when none is set, with plan_handle appended. Any
  // admin page can therefore be the landing page, so it is handled here, once,
  // for all of them: drop the cached plan (it predates the change) and save
  // the new one before the page renders.
  const approvedHandle = new URL(request.url).searchParams.get("plan_handle");
  if (approvedHandle) forgetPartnerPlan(session.shop);
  const { plan } = await getPlanStatus(billing, shop.planOverride, { admin, shopDomain: session.shop });
  // Back with a bigger plan: index the products the old limit left out.
  const syncStarted = await savePlanChange({ shopId: shop.id, fromPlan: shop.planName, toPlan: plan, admin });

  const approved = approvedHandle ? planKeyFromSubscriptionName(approvedHandle) : null;
  const limits = limitsForPlanName(plan);
  return {
    // eslint-disable-next-line no-undef
    apiKey: process.env.SHOPIFY_API_KEY || "",
    // Read by pages through useRouteLoaderData("routes/app"): the plan as just
    // checked with Shopify. A page's own loader runs in parallel with this one
    // and can still see the plan stored before this request saved the new one.
    plan: {
      key: plan,
      name: limits.name,
      // Infinity does not survive JSON; "unlimited" travels as null.
      productLimit: Number.isFinite(limits.productLimit) ? limits.productLimit : null,
    },
    // Set only on the return from Shopify's plan page.
    planReturn: approved
      ? {
          approved,
          approvedName: limitsForPlanName(approved).name,
          // A downgrade waits for the end of the billing cycle.
          live: approved === plan,
          syncStarted,
        }
      : null,
  };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <AppProvider embedded apiKey={apiKey}>
      {/* Six sections like the reference app, plus Plans: each section's landing page
          lists its tools, so the nav stays short as features grow. */}
      <s-app-nav>
        <s-link href="/app">Dashboard</s-link>
        <s-link href="/app/filters">Filters</s-link>
        <s-link href="/app/search">Search</s-link>
        <s-link href="/app/analytics">Analytics</s-link>
        <s-link href="/app/collections">Collections</s-link>
        <s-link href="/app/settings">Settings</s-link>
        <s-link href="/app/plans">Plans</s-link>
      </s-app-nav>
      <BrandStyles />
      <AdminLoadingBoundary>
        <ReferenceTheme>
          <Breadcrumbs />
          <Outlet />
        </ReferenceTheme>
      </AdminLoadingBoundary>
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
