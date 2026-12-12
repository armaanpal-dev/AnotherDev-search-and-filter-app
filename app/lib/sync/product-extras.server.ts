import { normalizeMetafields } from "./bulk.server";

type AdminGraphql = {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
};

export interface ProductExtras {
  collections: string[];
  metafields: Record<string, string>;
  currencyCode: string;
}

const PRODUCT_EXTRAS_QUERY = `#graphql
  query ProductExtras($id: ID!) {
    product(id: $id) {
      priceRangeV2 { minVariantPrice { currencyCode } }
      collections(first: 250) { nodes { handle } }
      metafields(first: 100) { nodes { namespace key value type } }
    }
  }`;

/**
 * What a products/create webhook payload lacks: collection membership,
 * metafields and the price currency.
 *
 * Only the full sync knew these, so a product added between syncs was missing
 * from its collection pages, from metafield filters, and showed prices without
 * a currency until the nightly run. One Admin API call per NEW product fixes
 * that; edits to indexed products keep the values the last sync wrote.
 * Returns null when Shopify does not answer, so the caller can still index
 * the product with what the payload had.
 */
export async function fetchProductExtras(
  admin: AdminGraphql,
  productId: string,
): Promise<ProductExtras | null> {
  const res = await admin.graphql(PRODUCT_EXTRAS_QUERY, {
    variables: { id: `gid://shopify/Product/${productId}` },
  });
  const json: any = await res.json();
  const p = json?.data?.product;
  if (!p) return null;
  return {
    collections: (p.collections?.nodes ?? [])
      .map((c: { handle?: string }) => c?.handle)
      .filter((h: unknown): h is string => typeof h === "string" && h.length > 0),
    metafields: normalizeMetafields(p.metafields?.nodes ?? []),
    currencyCode: p.priceRangeV2?.minVariantPrice?.currencyCode ?? "",
  };
}
