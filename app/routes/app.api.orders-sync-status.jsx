import { authenticate } from "../shopify.server";

/**
 * GET /app/api/orders-sync-status — polled by the dashboard.
 * Best-selling ranking comes from the purchase pixel, not from reading order
 * history (the app has no read_orders scope), so there is never an orders job.
 */
export const loader = async ({ request }) => {
  await authenticate.admin(request);
  return Response.json({ status: "IDLE", ordersProcessed: 0, totalOrders: null });
};
