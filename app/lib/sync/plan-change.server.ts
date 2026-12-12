import prisma from "../../db.server";
import { limitsForPlanName, productLimitRaised } from "../plans";
import { invalidateShopConfig } from "../search/config.server";
import { isSyncRunning, runFullSync } from "./bulk.server";

type AdminGraphql = {
  graphql: (query: string, options?: { variables?: any }) => Promise<Response>;
};

/**
 * Start a catalog sync when a plan change raised the product limit.
 *
 * Without this, a merchant who upgraded because the index stopped at 100
 * products still had 100 products until they found the sync button again —
 * the upgrade looked like it had done nothing. Downgrades need no action: the
 * next sync (manual or nightly) caps the index to the new limit.
 *
 * Not awaited by callers' responses: a sync takes minutes. Returns whether one
 * was started, for logging.
 */
export async function resyncAfterPlanChange(o: {
  shopId: string;
  fromPlan: string | null | undefined;
  toPlan: string | null | undefined;
  admin: AdminGraphql;
}): Promise<boolean> {
  if (!productLimitRaised(o.fromPlan, o.toPlan)) return false;
  // A run already in flight keeps going; it is not restarted.
  if (await isSyncRunning(o.shopId)) return false;

  const limits = limitsForPlanName(o.toPlan);
  void runFullSync(o.shopId, o.admin, {
    productLimit: Number.isFinite(limits.productLimit) ? limits.productLimit : undefined,
    planName: limits.name,
  }).catch((e) => {
    console.error(`[plan-change] sync after upgrade failed for shop ${o.shopId}:`, e?.message ?? e);
  });
  return true;
}

/**
 * Save a plan change and, when it raised the product limit, start the sync.
 *
 * Several requests see the same change at once — the admin layout and the page
 * inside it load in parallel on the return from Shopify's plan page, and the
 * subscription webhook arrives around then too. The update only applies while
 * the stored plan is still `fromPlan`, so exactly one of them saves it and
 * starts the sync; the others find it already done. Returns whether this call
 * started a sync.
 */
export async function savePlanChange(o: {
  shopId: string;
  fromPlan: string;
  toPlan: string;
  admin: AdminGraphql | null;
}): Promise<boolean> {
  if (o.fromPlan === o.toPlan) return false;
  const { count } = await prisma.shop.updateMany({
    where: { id: o.shopId, planName: o.fromPlan },
    data: { planName: o.toPlan },
  });
  if (!count) return false;
  invalidateShopConfig(o.shopId);
  console.log(`[plan-change] shop ${o.shopId}: ${o.fromPlan} -> ${o.toPlan}`);
  if (!o.admin) return false;
  // Never throws: the plan is saved either way, and the nightly sync catches up.
  return resyncAfterPlanChange({ ...o, admin: o.admin }).catch((e) => {
    console.error("[plan-change] could not start sync:", e?.message ?? e);
    return false;
  });
}
