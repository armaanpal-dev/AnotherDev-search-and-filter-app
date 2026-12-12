import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getShopByDomain } from "../lib/shop.server";

// GDPR: customers/redact.
//
// Search analytics hold no customer id or email. The one value that CAN be tied
// to a customer is `SearchEvent.orderId`: the Web Pixel stamps the order a
// search led to onto that search, so with the merchant's order records it links
// a shopper to what they searched for. The payload lists the customer's orders
// in `orders_to_redact`; those links are removed here (with the anonymous
// session token on the same rows), leaving only anonymous aggregate counts.
//
// Deleting the shop's data wholesale happens on shop/redact.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);

  const ids: string[] = Array.isArray((payload as any)?.orders_to_redact)
    ? (payload as any).orders_to_redact.map((v: unknown) => String(v).trim()).filter(Boolean)
    : [];

  const shopRow = ids.length ? await getShopByDomain(shop) : null;
  let redacted = 0;
  if (shopRow) {
    // The pixel reports the order id in whatever form the checkout gives it:
    // bare, or as a GID. Match every form.
    const forms = ids.flatMap((id) => {
      const n = id.replace(/^gid:\/\/shopify\/\w+\//, "");
      return [id, n, `gid://shopify/Order/${n}`, `gid://shopify/OrderIdentity/${n}`];
    });
    const res = await prisma.searchEvent.updateMany({
      where: { shopId: shopRow.id, orderId: { in: [...new Set(forms)] } },
      data: { orderId: null, sessionToken: null },
    });
    redacted = res.count;
  }

  console.log(`Received ${topic} webhook for ${shop} — unlinked ${redacted} search event(s) from ${ids.length} order(s)`);
  return new Response();
};
