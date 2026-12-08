// Empty search products: what the search box shows before a shopper types.
// Banners, the suggestion blacklist and redirects moved to their own pages
// (app.search.banners / .blacklist / .redirects), copied from the reference app.
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useFetcher } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getShopByDomain, ensureShop } from "../lib/shop.server";
import { invalidateShopConfig } from "../lib/search/config.server";
import { mergeSettings, resolveSettings } from "../lib/settings";
import { Row, useSaveToast } from "../components/ui";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = (await getShopByDomain(session.shop)) ?? (await ensureShop(session.shop));
  const settings = resolveSettings(shop.settings);
  const emptyProducts = await prisma.product.findMany({
    where: { shopId: shop.id, productId: { in: settings.emptySearchProductIds } },
    select: { productId: true, title: true, imageUrl: true },
  });
  const byId = new Map(emptyProducts.map((p) => [p.productId, p]));
  return {
    emptySearch: settings.emptySearchProductIds.map(
      (id) => byId.get(id) ?? { productId: id, title: `Product ${id} (not indexed)`, imageUrl: null },
    ),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = (await getShopByDomain(session.shop)) ?? (await ensureShop(session.shop));
  const form = await request.formData();
  if (String(form.get("intent") ?? "") !== "empty.save") return { error: "Unknown action." };

  const ids = String(form.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim().replace(/^gid:\/\/shopify\/Product\//, ""))
    .filter(Boolean);
  const settings = mergeSettings(shop.settings, { emptySearchProductIds: ids });
  await prisma.shop.update({ where: { id: shop.id }, data: { settings: settings as any } });
  invalidateShopConfig(shop.id);
  return { ok: true };
};

export default function EmptySearchPage() {
  const { emptySearch } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  useSaveToast(fetcher, "Saved");
  const data = fetcher.data;
  const error = data && "error" in data ? data.error : null;
  const busy = fetcher.state !== "idle" ? { loading: true } : {};

  const pickEmpty = async () => {
    const shopify = (window as any).shopify;
    const picked = await shopify?.resourcePicker?.({
      type: "product",
      multiple: 24,
      selectionIds: emptySearch.map((p) => ({ id: `gid://shopify/Product/${p.productId}` })),
    });
    if (!picked) return;
    fetcher.submit(
      { intent: "empty.save", ids: picked.map((p: { id: string }) => p.id).join(",") },
      { method: "post" },
    );
  };

  return (
    <s-page heading="Empty search products">
      {error && <s-banner tone="critical">{error}</s-banner>}
      <s-section heading="Empty search products">
        <s-paragraph>
          <s-text color="subdued">
            Shown first when a shopper opens the search box before typing. Without
            any, your most popular products appear.
          </s-text>
        </s-paragraph>
        <s-stack direction="block" gap="small-300">
          {emptySearch.map((p) => (
            <Row key={p.productId}>
              <s-text>{p.title}</s-text>
            </Row>
          ))}
        </s-stack>
        <s-stack direction="inline" gap="small-300">
          <s-button variant="primary" onClick={pickEmpty} {...busy}>
            {emptySearch.length ? "Change products" : "Choose products"}
          </s-button>
          {emptySearch.length > 0 && (
            <fetcher.Form method="post">
              <input type="hidden" name="intent" value="empty.save" />
              <input type="hidden" name="ids" value="" />
              <s-button type="submit" variant="secondary" tone="critical">Clear</s-button>
            </fetcher.Form>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
