// Pure helpers for the catalog sync's progress and plan-limit reporting.
//
// No imports on purpose: the dashboard renders these in the browser, and the
// unit tests bundle this file on its own.

/**
 * The products a sync indexes: active, and published to the Online Store.
 *
 * Shared by the bulk export and the up-front count so the two can never
 * disagree about scope. `status:active` matters as much as the publication
 * filter: a draft product can still carry an Online Store publication, and
 * without it drafts were exported, stored and counted against the plan's
 * product limit while the search engine (which only serves ACTIVE rows) never
 * showed them.
 */
export const CATALOG_SCOPE_QUERY = "status:active AND published_status:published";

/** How many products this run will write: the catalog, capped by the plan. */
export function expectedTotal(
  eligible: number | null | undefined,
  productLimit: number,
): number | null {
  if (eligible == null || !Number.isFinite(eligible) || eligible < 0) return null;
  return Number.isFinite(productLimit) ? Math.min(eligible, productLimit) : eligible;
}

/**
 * Did the plan's limit leave products out?
 *
 * Decided from the catalog count, not from "did the last batch get trimmed":
 * with a 100-product limit and 100-product write batches the first batch fills
 * the limit exactly, nothing is trimmed, and the old check reported a complete
 * index for a catalog of 865 products. When the count is unavailable, reaching
 * the limit is treated as truncated — saying "upgrade to index the rest" to a
 * shop with exactly 100 products is the cheaper mistake.
 */
export function isTruncated(
  indexed: number,
  productLimit: number,
  eligible: number | null | undefined,
): boolean {
  if (!Number.isFinite(productLimit) || indexed < productLimit) return false;
  if (eligible == null || !Number.isFinite(eligible)) return true;
  return eligible > indexed;
}

/** The status line stored on SyncState when a run finishes. */
export function syncResultMessage(o: {
  count: number;
  truncated: boolean;
  eligible: number | null;
  planName: string;
  productLimit: number;
  removed?: number;
  embedded?: number;
}): string {
  const n = (v: number) => v.toLocaleString("en-US");
  if (o.truncated) {
    const of = o.eligible != null ? ` of ${n(o.eligible)}` : "";
    return (
      `Indexed ${n(o.count)}${of} products. The ${o.planName} plan indexes up to ` +
      `${n(o.productLimit)} products. Upgrade your plan to index the rest.`
    );
  }
  let msg = `Indexed ${n(o.count)} products`;
  if (o.removed) msg += `, removed ${n(o.removed)} stale`;
  if (o.embedded) msg += `, embedded ${n(o.embedded)}`;
  return msg;
}

/**
 * What the dashboard should say about the plan's product limit, or null when
 * the limit is not what is holding the index back.
 *
 * `eligible` is Shopify's live count of active, published products. Without it
 * the notice still appears once the index has reached the limit, because that
 * is the one state where the limit is certainly in play.
 */
export function planLimitNotice(o: {
  planName: string;
  productLimit: number;
  indexed: number;
  eligible: number | null | undefined;
}): { planName: string; productLimit: number; indexed: number; eligible: number | null } | null {
  if (!Number.isFinite(o.productLimit)) return null;
  const eligible = o.eligible == null || !Number.isFinite(o.eligible) ? null : o.eligible;
  const capped = eligible != null ? eligible > o.productLimit : o.indexed >= o.productLimit;
  if (!capped) return null;
  return { planName: o.planName, productLimit: o.productLimit, indexed: o.indexed, eligible };
}
