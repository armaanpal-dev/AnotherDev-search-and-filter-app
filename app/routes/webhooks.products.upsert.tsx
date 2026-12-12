import type { ActionFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import { getShopByDomain, ensureShop } from "../lib/shop.server";
import { upsertProduct, deleteProduct } from "../lib/sync/upsert.server";
import { normalizeRestProduct } from "../lib/sync/normalize-product";
import { invalidateShopConfig } from "../lib/search/config.server";
import { limitsForPlanName } from "../lib/plans";
import { toTsConfig } from "../lib/search/languages";
import { fetchProductExtras } from "../lib/sync/product-extras.server";
import prisma from "../db.server";

// Handles products/create and products/update.
// Keeps the Postgres index in sync in near-real-time.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);

  const shopRow = (await getShopByDomain(shop)) ?? (await ensureShop(shop));

  const p = normalizeRestProduct(payload);
  if (!p) return new Response();

  // Removing it from the index is the right response to a product leaving the
  // storefront — unpublished from the Online Store, or moved to draft/archived.
  // Leaving it indexed puts a 404 in the search results.
  if (!p.publishedOnline || p.status !== "ACTIVE") {
    await deleteProduct(shopRow.id, p.productId);
    invalidateShopConfig(shopRow.id);
    return new Response();
  }

  // The plan's product limit applies here too. Updates to products already in
  // the index always go through; a NEW product is only added while the shop is
  // under its limit. Otherwise a Free shop grew past 100 products one webhook at
  // a time, and the nightly sync then cut it back.
  const existing = await prisma.product.findUnique({
    where: { shopId_productId: { shopId: shopRow.id, productId: p.productId } },
    select: { id: true },
  });
  const limit = limitsForPlanName(shopRow.planOverride ?? shopRow.planName).productLimit;
  if (
    !existing &&
    Number.isFinite(limit) &&
    (await prisma.product.count({ where: { shopId: shopRow.id } })) >= limit
  ) {
    console.log(`Skipped ${topic} for ${shop}: plan limit of ${limit} products reached`);
    return new Response();
  }

  // A product new to the index is written whole (see fetchProductExtras): the
  // payload alone would leave it out of its collections and metafield filters,
  // without a price currency, and matched in the wrong language.
  if (!existing) {
    p.tsConfig = toTsConfig(shopRow.searchLanguage);
    try {
      const { admin } = await unauthenticated.admin(shop);
      const extras = await fetchProductExtras(admin as never, p.productId);
      if (extras) {
        p.collections = extras.collections;
        p.metafields = extras.metafields;
        p.currencyCode = extras.currencyCode;
      }
    } catch (e: any) {
      // Index it anyway with what the payload had; the next full sync fills
      // the rest. Failing the webhook would only make Shopify retry it.
      console.error(`${topic}: could not load collections for ${shop} product ${p.productId}:`, e?.message ?? e);
    }
    if (!p.currencyCode) {
      // Every product in a shop is priced in the same currency.
      const other = await prisma.product.findFirst({
        where: { shopId: shopRow.id, currencyCode: { not: "" } },
        select: { currencyCode: true },
      });
      p.currencyCode = other?.currencyCode ?? "";
    }
  }

  // "webhook" source: the payload carries no collection membership, no
  // metafields and no currency, so those columns keep whatever the last full
  // sync wrote instead of being blanked on every product edit.
  await upsertProduct(shopRow.id, p, "webhook");
  invalidateShopConfig(shopRow.id);

  console.log(`Indexed ${topic} for ${shop} (product ${p.productId})`);
  return new Response();
};
