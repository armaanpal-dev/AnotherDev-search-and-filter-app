import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

// GDPR: shop/redact (48h after uninstall). Purge ALL data for the shop —
// index, config, analytics — via the Shop cascade.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop} — purging all shop data`);

  await prisma.shop.deleteMany({ where: { domain: shop } });
  // Domain-keyed tables (reference app shape) have no Shop relation to cascade from.
  await prisma.searchRedirect.deleteMany({ where: { shop } }); // queries cascade
  await prisma.searchRedirectQuery.deleteMany({ where: { shop } });
  await prisma.searchSuggestionBlacklist.deleteMany({ where: { shop } });
  await prisma.searchBanner.deleteMany({ where: { shop } });
  await prisma.synonym.deleteMany({ where: { shop } });
  await prisma.session.deleteMany({ where: { shop } });

  return new Response();
};
