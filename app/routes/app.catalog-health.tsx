import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getShopByDomain, ensureShop } from "../lib/shop.server";
import { compareCatalog } from "../lib/catalog-health";
import { CATALOG_SCOPE_QUERY } from "../lib/sync/progress";
import { limitsForPlanName } from "../lib/plans";
import { Stat, Row, Empty, TILES } from "../components/ui";

// Same scope as the sync (active AND published to the Online Store). Counting
// every active product flagged unpublished ones as "missing" forever — a
// re-index can never add them, because they have no storefront page.
const HEALTH_QUERY = `#graphql
  query CatalogHealth($scope: String!) {
    productsCount(query: $scope, limit: null) {
      count
      precision
    }
    collections(first: 25, sortKey: UPDATED_AT, reverse: true) {
      nodes {
        handle
        title
        productsCount {
          count
        }
      }
    }
    products(first: 50, sortKey: UPDATED_AT, reverse: true, query: $scope) {
      nodes {
        legacyResourceId
        title
        updatedAt
      }
    }
  }`;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = (await getShopByDomain(session.shop)) ?? (await ensureShop(session.shop));
  const run = new URL(request.url).searchParams.get("run") === "1";
  if (!run) return { ran: false as const };

  const res = await admin.graphql(HEALTH_QUERY, { variables: { scope: CATALOG_SCOPE_QUERY } });
  const json: any = await res.json();
  if (json.errors?.length) return { ran: true as const, error: "Shopify did not answer. Try again in a minute." };
  const d = json.data;

  const handles: string[] = d.collections.nodes.map((c: any) => c.handle);
  const ids: string[] = d.products.nodes.map((p: any) => String(p.legacyResourceId));
  const [indexedActive, collCounts, indexed] = await Promise.all([
    prisma.product.count({ where: { shopId: shop.id, status: "ACTIVE" } }),
    Promise.all(
      handles.map((h) => prisma.product.count({ where: { shopId: shop.id, collections: { has: h } } })),
    ),
    prisma.product.findMany({
      where: { shopId: shop.id, productId: { in: ids } },
      select: { productId: true, productUpdatedAt: true },
    }),
  ]);
  const indexedAt = new Map(indexed.map((p) => [p.productId, p.productUpdatedAt?.toISOString() ?? null]));

  // A plan that indexes fewer products than the store has is not drift, and a
  // re-index cannot "fix" it. Compare against what the plan can hold, and skip
  // per-product "missing" checks: which products fill the limit is arbitrary.
  const limits = limitsForPlanName(shop.planOverride ?? shop.planName);
  const shopifyCount: number = d.productsCount.count;
  const capped = Number.isFinite(limits.productLimit) && shopifyCount > limits.productLimit;

  const issues = compareCatalog({
    shopifyActive: capped ? limits.productLimit : shopifyCount,
    indexedActive,
    collections: d.collections.nodes.map((c: any, i: number) => ({
      handle: c.handle,
      title: c.title,
      shopify: c.productsCount?.count ?? 0,
      indexed: collCounts[i],
    })),
    recent: capped ? [] : d.products.nodes.map((p: any) => ({
      productId: String(p.legacyResourceId),
      title: p.title,
      shopifyUpdatedAt: p.updatedAt,
      indexedUpdatedAt: indexedAt.has(String(p.legacyResourceId)) ? indexedAt.get(String(p.legacyResourceId)) ?? "1970-01-01T00:00:00Z" : null,
    })),
  });

  return {
    ran: true as const,
    shopifyActive: shopifyCount,
    indexedActive,
    planCap: capped ? { name: limits.name, limit: limits.productLimit } : null,
    checkedCollections: handles.length,
    checkedProducts: ids.length,
    issues,
  };
};

export default function CatalogHealthPage() {
  const data = useLoaderData<typeof loader>();
  const nav = useNavigation();
  const busy = nav.state !== "idle" ? { loading: true } : {};

  return (
    <s-page heading="Catalog check">
      <s-section heading="Is the index in step with Shopify?">
        <s-paragraph>
          <s-text color="subdued">
            Compares your active product count, your 25 most recently changed
            collections and your 50 most recently edited products against the index.
          </s-text>
        </s-paragraph>
        <s-button variant="primary" href="/app/catalog-health?run=1" {...busy}>
          {data.ran ? "Check again" : "Check catalog"}
        </s-button>
      </s-section>

      {data.ran && "error" in data && data.error && <s-banner tone="critical">{data.error}</s-banner>}

      {data.ran && "planCap" in data && data.planCap && (
        <s-banner tone="info" heading={`Your ${data.planCap.name} plan indexes up to ${data.planCap.limit.toLocaleString()} products`}>
          <s-paragraph>
            Your store has {data.shopifyActive.toLocaleString()} active, published products, so the
            index holds the first {data.planCap.limit.toLocaleString()}. That is expected, not a sync
            problem. <s-link href="/app/plans">Upgrade your plan</s-link> to index the rest.
          </s-paragraph>
        </s-banner>
      )}

      {data.ran && "issues" in data && data.issues && (
        <>
          <s-section heading="Result">
            <s-grid gridTemplateColumns={TILES} gap="large-100">
              <Stat label="Active and published in Shopify" value={String(data.shopifyActive)} />
              <Stat label="Active in index" value={String(data.indexedActive)} />
              <Stat label="Collections checked" value={String(data.checkedCollections)} />
              <Stat
                label="Problems"
                value={String(data.issues.length)}
                {...(data.issues.length ? { tone: "critical" as const } : {})}
              />
            </s-grid>
          </s-section>
          <s-section heading="Problems">
            {data.issues.length ? (
              <s-stack direction="block" gap="small-300">
                {data.issues.map((i, n) => (
                  <Row key={n}>
                    <s-stack direction="inline" gap="small-300" alignItems="center">
                      <s-badge tone={i.kind === "count" ? "critical" : "warning"}>
                        {i.kind === "count" ? "Count" : i.kind === "collection" ? "Collection" : i.kind === "missing" ? "Missing" : "Out of date"}
                      </s-badge>
                      <s-text>{i.message}</s-text>
                    </s-stack>
                  </Row>
                ))}
                <s-paragraph>
                  <s-text color="subdued">
                    A full re-index from the <s-link href="/app">Dashboard</s-link> fixes all of these.
                  </s-text>
                </s-paragraph>
              </s-stack>
            ) : (
              <Empty heading="Everything matches">The index agrees with Shopify.</Empty>
            )}
          </s-section>
        </>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
