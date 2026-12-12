import type { ActionFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import { savePlanChange } from "../lib/sync/plan-change.server";
import { getShopByDomain } from "../lib/shop.server";
import { planFromSubscriptionNames, planFromSubscriptionEvent, type PlanKey } from "../lib/billing.server";
import {
  forgetPartnerPlan,
  partnerBillingConfigured,
  partnerPlanForShop,
} from "../lib/partner-billing.server";

type AdminGraphql = {
  graphql: (query: string, options?: { variables?: any }) => Promise<Response>;
};

/**
 * app_subscriptions/update — the merchant's plan changed.
 *
 * `Shop.planName` gates Pro features on the storefront (the AI feed, semantic
 * ranking) where there is no billing context to check against. Without this
 * webhook that column only refreshed when someone opened the admin, so a
 * cancelled or expired subscription kept serving Pro features indefinitely —
 * and a merchant who upgraded had to open the app before it took effect.
 *
 * The webhook is treated as a SIGNAL, not as the answer. One plan change sends
 * two of them — the new plan's charge ACTIVE and the old one's CANCELLED — "in
 * either order" (Shopify App Pricing docs). Reading the plan off each payload
 * meant that when the CANCELLED one arrived last, a merchant who had just
 * upgraded from Growth to Pro was put on Free. So each delivery re-reads the
 * shop's current plan, and the order no longer matters.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);

  const shopRow = await getShopByDomain(shop);
  // An operator override outranks billing; leave it alone.
  if (!shopRow || shopRow.planOverride) return new Response();

  let admin: AdminGraphql | null = null;
  try {
    admin = (await unauthenticated.admin(shop)).admin as never;
  } catch (e: any) {
    console.error(`${topic}: no admin session for ${shop}:`, e?.message ?? e);
  }

  const plan = (admin && (await currentPlan(admin, shop))) ?? planFromSubscriptionEvent(payload, shopRow.planName);

  // Saved only if nobody else (the admin page the merchant just returned to)
  // saved it first; an upgrade then indexes what the old limit left out,
  // without the merchant pressing Sync again. Never fails the webhook.
  await savePlanChange({ shopId: shopRow.id, fromPlan: shopRow.planName, toPlan: plan, admin });

  return new Response();
};

/**
 * The shop's plan right now: the Partner API when configured (what the merchant
 * pays for), otherwise the app's active subscriptions (what billing.check()
 * reads). null when neither could be read.
 */
async function currentPlan(admin: AdminGraphql, shop: string): Promise<PlanKey | null> {
  if (partnerBillingConfigured()) {
    forgetPartnerPlan(shop);
    try {
      const p = await partnerPlanForShop(admin, shop);
      if (p) return p;
    } catch (e: any) {
      console.error(`[billing] Partner API lookup failed for ${shop}:`, e?.message ?? e);
    }
  }
  try {
    const res = await admin.graphql(`#graphql
      query currentPlanForWebhook {
        currentAppInstallation { activeSubscriptions { name status } }
      }`);
    const json: any = await res.json();
    const subs = json?.data?.currentAppInstallation?.activeSubscriptions;
    if (!Array.isArray(subs)) return null;
    return planFromSubscriptionNames(
      subs.filter((s: any) => String(s?.status ?? "").toUpperCase() === "ACTIVE").map((s: any) => String(s?.name ?? "")),
    );
  } catch (e: any) {
    console.error(`[billing] could not read subscriptions for ${shop}:`, e?.message ?? e);
    return null;
  }
}
