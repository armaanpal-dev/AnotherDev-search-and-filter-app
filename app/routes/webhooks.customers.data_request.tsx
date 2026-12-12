import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getShopByDomain } from "../lib/shop.server";

// GDPR: customers/data_request.
//
// This app holds no customer identifiers. It stores the merchant's catalog
// (products, variants, collections) plus search analytics: the query text, the
// result count, and which product was clicked. Per-shopper values:
//   - `SearchEvent.sessionToken`, a random string the storefront widget makes
//     in the browser, cleared 24h later by `pruneAnalytics`;
//   - `SearchEvent.orderId`, the order a search led to (set by the Web Pixel).
//     The merchant already holds that order; what this app adds is the search
//     text attached to it. customers/redact removes these links.
//
// The payload identifies the customer by id/email (no column matches) and may
// list `orders_requested`. Matching events are logged by count so a request can
// be answered from the database; nothing is sent automatically. Acknowledge.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const ids: string[] = Array.isArray((payload as any)?.orders_requested)
    ? (payload as any).orders_requested.map((v: unknown) => String(v).trim()).filter(Boolean)
    : [];
  let matched = 0;
  if (ids.length) {
    const shopRow = await getShopByDomain(shop);
    if (shopRow) {
      const forms = ids.flatMap((id) => {
        const n = id.replace(/^gid:\/\/shopify\/\w+\//, "");
        return [id, n, `gid://shopify/Order/${n}`, `gid://shopify/OrderIdentity/${n}`];
      });
      matched = await prisma.searchEvent.count({
        where: { shopId: shopRow.id, orderId: { in: [...new Set(forms)] } },
      });
    }
  }
  console.log(
    `Received ${topic} webhook for ${shop} — ${matched} search event(s) linked to ${ids.length} requested order(s)`,
  );
  return new Response();
};
