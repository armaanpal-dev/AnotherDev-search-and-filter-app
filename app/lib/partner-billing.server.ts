// The shop's Shopify App Pricing plan, read from the Partner API.
//
// Shopify's guidance for apps on Shopify App Pricing (managed pricing) is to
// gate access on the Partner API's `activeSubscription`, because it reports the
// plan the merchant actually PAYS for. billing.check() and the
// app_subscriptions/update webhook follow the charge instead, and disagree with
// billing in two cases that matter here:
//   - a downgrade waiting for the end of the cycle: billing.check() reports the
//     lower plan at once, so the index was cut back while the merchant was still
//     paying for the bigger one;
//   - a scheduled cancellation: billing.check() reports no subscription, so a
//     merchant who had paid to the end of the month dropped to Free on day one.
// https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing
//
// Opt-in: it needs a Partner API client (Dev Dashboard → Organization settings
// → Users → Security → Partner API clients, permission "Manage apps"). With the
// variables below unset, getPlanStatus() keeps using billing.check().
import { planKeyFromSubscriptionName, type PlanKey } from "./plans";

type AdminGraphql = {
  graphql: (query: string, options?: { variables?: any }) => Promise<Response>;
};

interface PartnerConfig {
  partnerId: string;
  token: string;
  appGid: string;
  version: string;
}

function partnerConfig(): PartnerConfig | null {
  const partnerId = process.env.SHOPIFY_PARTNER_ID?.trim();
  const token = process.env.SHOPIFY_PARTNER_API_TOKEN?.trim();
  const appGid = process.env.SHOPIFY_APP_GID?.trim();
  if (!partnerId || !token || !appGid) return null;
  return {
    partnerId,
    token,
    appGid,
    version: process.env.SHOPIFY_PARTNER_API_VERSION?.trim() || "2026-07",
  };
}

export function partnerBillingConfigured(): boolean {
  return partnerConfig() !== null;
}

export interface ActiveSubscriptionLike {
  cancelAtEndOfCycle?: boolean | null;
  items?: { handle?: string | null; description?: string | null }[] | null;
}

/**
 * Which tier an `activeSubscription` result means.
 *
 * null (no contract) is Free. A contract whose items match no tier still means
 * the shop pays for something, so it gets the entry paid tier rather than Free
 * — the same rule billing.check() results follow.
 */
export function planKeyFromActiveSubscription(sub: ActiveSubscriptionLike | null): PlanKey {
  if (!sub) return "free";
  let best: PlanKey | null = null;
  const order: PlanKey[] = ["free", "growth", "pro", "custom"];
  for (const item of sub.items ?? []) {
    for (const name of [item?.handle, item?.description]) {
      const key = planKeyFromSubscriptionName(String(name ?? ""));
      if (key && (!best || order.indexOf(key) > order.indexOf(best))) best = key;
    }
  }
  return best ?? "growth";
}

// The plan is read on most admin requests (the layout and the page both ask),
// and the Partner API is rate limited per organisation. A minute of staleness is
// harmless: plan changes made on Shopify's page land through the redirect back
// to the app, which is a fresh request after the entry expires or is cleared.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; plan: PlanKey }>();
const shopGids = new Map<string, string>();

/** Forget a shop's cached plan, e.g. when it comes back from the plan page. */
export function forgetPartnerPlan(shopDomain: string): void {
  cache.delete(shopDomain);
}

async function shopGid(admin: AdminGraphql, shopDomain: string): Promise<string> {
  const known = shopGids.get(shopDomain);
  if (known) return known;
  const res = await admin.graphql(`#graphql
    query shopIdForBilling { shop { id } }`);
  const json = await res.json();
  const id = json?.data?.shop?.id;
  if (typeof id !== "string" || !id) throw new Error("shop id unavailable");
  shopGids.set(shopDomain, id);
  return id;
}

/**
 * The shop's plan per the Partner API, or null when the Partner API is not
 * configured. Throws when it is configured but the call fails, so the caller
 * can fall back to billing.check() rather than read a failure as "Free".
 */
export async function partnerPlanForShop(
  admin: AdminGraphql,
  shopDomain: string,
): Promise<PlanKey | null> {
  const cfg = partnerConfig();
  if (!cfg) return null;

  const hit = cache.get(shopDomain);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.plan;

  const shopId = await shopGid(admin, shopDomain);
  const res = await fetch(
    `https://partners.shopify.com/${encodeURIComponent(cfg.partnerId)}/api/${cfg.version}/graphql.json`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": cfg.token,
      },
      body: JSON.stringify({
        query: `query activePlan($appId: ID!, $shopId: ID!) {
          activeSubscription(appId: $appId, shopId: $shopId) {
            cancelAtEndOfCycle
            items { handle description }
          }
        }`,
        variables: { appId: cfg.appGid, shopId },
      }),
      signal: AbortSignal.timeout(8_000),
    },
  );
  const json: any = await res.json().catch(() => null);
  // A throttled or failed call must never read as "no subscription": that is
  // how a paying merchant gets cut back to Free.
  if (!res.ok || !json || json.errors) {
    throw new Error(`Partner API ${res.status}: ${JSON.stringify(json?.errors ?? "").slice(0, 300)}`);
  }
  const plan = planKeyFromActiveSubscription(json.data?.activeSubscription ?? null);
  cache.set(shopDomain, { at: Date.now(), plan });
  return plan;
}
