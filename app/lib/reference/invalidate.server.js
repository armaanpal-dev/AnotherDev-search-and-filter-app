import prisma from "../../db.server";
import { invalidateShopConfig } from "../search/config.server";

/** The reference screens key data by shop domain; the search cache by Shop.id. */
export async function invalidateShopByDomain(domain) {
  const shop = await prisma.shop.findUnique({ where: { domain }, select: { id: true } });
  if (shop) invalidateShopConfig(shop.id);
}
