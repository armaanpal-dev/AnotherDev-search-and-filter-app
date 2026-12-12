// Dashboard: the reference app's screen (unchanged below the marker), backed by
// this app's sync (SyncState + runFullSync) instead of their BullMQ job table.
import { useEffect, useRef } from "react";
import { useFetcher, useLoaderData, useRouteLoaderData, useRevalidator, useNavigate, useRouteError, isRouteErrorResponse } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getShopByDomain, ensureShop } from "../lib/shop.server";
import { getPlanStatus, limitsForPlanName } from "../lib/billing.server";
import { isSyncRunning, runFullSync } from "../lib/sync/bulk.server";
import { planLimitNotice } from "../lib/sync/progress";
import LoadingSpinner from "../components/reference/LoadingSpinner";
import SyncStatusSummary from "../components/reference/SyncStatusSummary";
import { syncErrorMessage, isCompletedSyncTransition } from "../lib/reference/syncError.js";

/** A run whose heartbeat stopped this long ago crashed rather than ran. */
const STALE_MS = 5 * 60 * 1000;

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = (await getShopByDomain(session.shop)) ?? (await ensureShop(session.shop));
  const [syncedProductsCount, state] = await Promise.all([
    prisma.product.count({ where: { shopId: shop.id } }),
    prisma.syncState.findUnique({ where: { shopId: shop.id } }),
  ]);

  const heartbeat = state?.heartbeatAt ?? state?.updatedAt;
  const running = state?.status === "running" && heartbeat && Date.now() - new Date(heartbeat).getTime() < STALE_MS;
  const failed = state?.status === "error" || (state?.status === "running" && !running);
  const latestSyncStatus = running ? "IN_PROGRESS" : failed ? "FAILED" : state?.lastSyncAt ? "COMPLETED" : "IDLE";
  const progress = state && (running || failed)
    ? { processed: state.progressCurrent ?? 0, total: state.progressTotal || null }
    : state?.lastSyncAt ? { processed: state.productCount ?? 0, total: state.productCount || null } : null;

  // The plan's product limit, read from the columns the app layout keeps in
  // step with billing on every admin visit — no second billing call here.
  // Infinity does not survive JSON, so "unlimited" travels as null.
  const limits = limitsForPlanName(shop.planOverride ?? shop.planName);

  return {
    plan: {
      name: limits.name,
      productLimit: Number.isFinite(limits.productLimit) ? limits.productLimit : null,
    },
    // The run's own status line: export progress while running, and the
    // "Indexed 100 of 865 products" result (or the error) afterwards.
    syncMessage: state?.message ?? null,
    syncQueueState: null,
    syncedProductsCount,
    isSyncingBackground: Boolean(running),
    lastSyncedAt: state?.lastSyncAt ?? null,
    syncIssue: failed
      ? { message: state?.message || "The previous sync stopped before completing.", retrying: false, retryCount: 0, processed: state?.progressCurrent ?? 0 }
      : null,
    // The run's start time identifies one attempt, so the "sync complete" toast
    // fires only for the run this page watched.
    latestSyncId: state?.startedAt ? new Date(state.startedAt).toISOString() : null,
    latestSyncStatus,
    latestSyncCompletedAt: latestSyncStatus === "COMPLETED" ? state?.lastSyncAt ?? null : null,
    syncProgress: progress,
    resumableJob: failed ? progress : null,
  };
};

export const action = async ({ request }) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const formData = await request.formData();
  const actionType = formData.get("actionType");

  if (["sync", "force_sync", "bulk_sync_fresh"].includes(actionType)) {
    try {
      const shop = (await getShopByDomain(session.shop)) ?? (await ensureShop(session.shop));
      if (await isSyncRunning(shop.id)) {
        return { success: true, message: "A sync is already running.", type: "sync" };
      }
      const { limits } = await getPlanStatus(billing, shop.planOverride, { admin, shopDomain: session.shop });
      runFullSync(shop.id, admin, {
        productLimit: limits.productLimit === Infinity ? undefined : limits.productLimit,
        planName: limits.name,
      }).catch((e) => console.error("Full sync failed:", e));
      return { success: true, message: "Sync started in background!", type: "sync" };
    } catch (e) {
      console.error("Sync error:", e);
      return { error: syncErrorMessage(e), type: "sync" };
    }
  }

  if (actionType === "sync_orders") {
    // No order history is read (no read_orders scope): completed orders reach
    // the ranking through the purchase pixel as they happen.
    return {
      success: true,
      message: "Best Selling updates automatically from completed orders. No manual sync is needed.",
      type: "sync",
    };
  }

  return null;
};

/* ---- Reference app screen below, unchanged except page links ---- */
export default function Index() {
  const { plan: storedPlan, syncMessage, syncQueueState, syncedProductsCount, isSyncingBackground, lastSyncedAt, syncIssue, syncProgress, resumableJob, latestSyncStatus, latestSyncId, latestSyncCompletedAt } = useLoaderData();
  const syncFetcher = useFetcher();
  const statsFetcher = useFetcher();
  const ordersSyncStatusFetcher = useFetcher();
  const shopify = useAppBridge();
  const { revalidate } = useRevalidator();

  const navigate = useNavigate();

  // The layout checks the plan with Shopify before this page renders; this
  // page's own loader ran alongside it and may hold the plan stored before an
  // upgrade was saved. planReturn is set on the return from Shopify's plan page.
  const layout = useRouteLoaderData("routes/app");
  const plan = layout?.plan ?? storedPlan;
  const planReturn = layout?.planReturn ?? null;

  // The upgrade's sync was started by the layout, possibly after this page's
  // loader read the sync state. Look again shortly so progress shows without
  // a manual refresh.
  useEffect(() => {
    if (!planReturn?.syncStarted || isSyncingBackground) return;
    const t = setTimeout(() => revalidate(), 1500);
    return () => clearTimeout(t);
  }, [planReturn?.syncStarted, isSyncingBackground, revalidate]);

  useEffect(() => {
    if (statsFetcher.state === "idle" && !statsFetcher.data) {
      statsFetcher.load("/app/api/stats");
    }
  }, [statsFetcher]);

  const shopifyStats = statsFetcher.data || null;
  const shopifyPublishedCount = shopifyStats?.publishedProducts ?? null;
  const shopifyUnpublishedCount = shopifyStats?.unpublishedProducts ?? null;

  // The plan's product limit is the usual reason the database holds fewer rows
  // than the store has products. Say so, with the way out, instead of leaving
  // the merchant to guess why a sync "stopped" at 100.
  const limitNotice = planLimitNotice({
    planName: plan.name,
    productLimit: plan.productLimit ?? Infinity,
    indexed: syncedProductsCount,
    eligible: shopifyPublishedCount,
  });

  const isSyncing =
    (["loading", "submitting"].includes(syncFetcher.state) &&
      ['sync', 'force_sync', 'bulk_sync_fresh'].includes(syncFetcher.formData?.get('actionType'))) ||
    isSyncingBackground;

  // Orders sync status from polling
  const ordersSyncStatus = ordersSyncStatusFetcher.data?.status || "IDLE";
  const ordersProcessed = ordersSyncStatusFetcher.data?.ordersProcessed || 0;
  const isOrdersSyncing = ordersSyncStatus === "IN_PROGRESS" ||
    (["loading", "submitting"].includes(syncFetcher.state) &&
      syncFetcher.formData?.get("actionType") === "sync_orders");

  // Poll orders sync status every 3 seconds while syncing
  useEffect(() => {
    // Load initial status
    if (ordersSyncStatusFetcher.state === "idle" && !ordersSyncStatusFetcher.data) {
      ordersSyncStatusFetcher.load("/app/api/orders-sync-status");
    }

    if (isOrdersSyncing || ordersSyncStatus === "IN_PROGRESS") {
      const interval = setInterval(() => {
        ordersSyncStatusFetcher.load("/app/api/orders-sync-status");
      }, 3000);
      return () => clearInterval(interval);
    }
  }, [isOrdersSyncing, ordersSyncStatus, ordersSyncStatusFetcher]);

  // Toast when orders sync completes
  const wasOrdersSyncingRef = useRef(false);
  useEffect(() => {
    if (wasOrdersSyncingRef.current === true && ordersSyncStatus === "COMPLETED") {
      shopify.toast.show("✅ Sales data synced! Best Selling scores updated for all products.", { duration: 6000 });
    }
    if (wasOrdersSyncingRef.current === true && ordersSyncStatus === "FAILED") {
      shopify.toast.show("❌ Sales data sync failed. Please try again.", { isError: true, duration: 5000 });
    }
    wasOrdersSyncingRef.current = ordersSyncStatus === "IN_PROGRESS";
  }, [ordersSyncStatus, shopify]);

  useEffect(() => {
    if (syncFetcher.data?.success && (syncFetcher.data?.type === "sync" || syncFetcher.data?.type === "sync_orders")) {
      shopify.toast.show(syncFetcher.data.message || "Sync started in background!", { duration: 6000 });
      // Start polling immediately when sync_orders is triggered
      if (syncFetcher.data?.type === "sync_orders") {
        setTimeout(() => ordersSyncStatusFetcher.load("/app/api/orders-sync-status"), 1000);
      }
    } else if (syncFetcher.data?.error) {
      shopify.toast.show(`Sync failed: ${syncFetcher.data.error}`, {
        isError: true,
      });
    }
  }, [syncFetcher.data, shopify]);

  // Only the same attempt changing from running to verified completion can succeed.
  const previousSyncRef = useRef(null);
  useEffect(() => {
    const previous = previousSyncRef.current;
    if (isCompletedSyncTransition(previous, { id: latestSyncId, status: latestSyncStatus })) {
      shopify.toast.show("Sync complete! Published products are ready for filtering.", { duration: 5000 });
      statsFetcher.load("/app/api/stats");
    }
    previousSyncRef.current = { id: latestSyncId, status: latestSyncStatus };
  }, [latestSyncId, latestSyncStatus, shopify]);

  // Poll for sync completion if running in background
  useEffect(() => {
    if (isSyncingBackground) {
      const interval = setInterval(() => {
        revalidate();
      }, 3000); // Check every 3 seconds
      return () => clearInterval(interval);
    }
  }, [isSyncingBackground, revalidate]);

  const triggerSync = () =>
    syncFetcher.submit({ actionType: "sync" }, { method: "POST" });

  const triggerForceSync = () =>
    syncFetcher.submit({ actionType: "force_sync" }, { method: "POST" });

  // Since sync is now background, we just show the initial loader count
  const currentCount = syncedProductsCount;

  return (
    <s-page heading="Cloud Search AI Dashboard">
      <ui-title-bar title="Dashboard"></ui-title-bar>

      <style
        dangerouslySetInnerHTML={{
          __html: `
          .dash-section-title {
            font-size: 18px;
            font-weight: 700;
            color: #101336;
            margin: 32px 0 16px 0;
            font-family: "Inter", sans-serif;
          }

          .sov-grid {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 24px;
            margin-bottom: 24px;
          }

          @media (max-width: 900px) {
            .sov-grid { grid-template-columns: repeat(2, 1fr); }
          }
          @media (max-width: 600px) {
            .sov-grid { grid-template-columns: 1fr; }
          }

          /* âœ¨ Active Card âœ¨ */
          .sov-card {
            background: #ffffff;
            border-radius: 16px;
            border: 1px solid #EFE8FF;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            cursor: pointer;
            transition: transform 0.28s cubic-bezier(0.16,1,0.3,1),
                        box-shadow 0.28s cubic-bezier(0.16,1,0.3,1),
                        border-color 0.28s ease;
            box-shadow: 0 1px 3px rgba(107,63,224,0.06),
                        0 1px 8px rgba(0,0,0,0.04);
            min-height: 200px;
            position: relative;
          }

          .sov-card:hover {
            transform: translateY(-4px);
            box-shadow: 0 4px 12px rgba(107,63,224,0.10),
                        0 1px 4px rgba(0,0,0,0.04);
            border-color: #FF8DB8;
          }

          /* âœ¨ Coming Soon Card âœ¨ */
          .sov-card-soon {
            background: #fafafa;
            border-radius: 16px;
            border: 1.5px dashed #D9C8FF;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            cursor: not-allowed;
            position: relative;
            box-shadow: none;
            min-height: 200px;
          }

          /* Corner ribbon */
          .sov-soon-ribbon {
            position: absolute;
            top: 11px;
            right: -22px;
            background: linear-gradient(90deg, #FF4B8F 0%, #8C5CFF 100%);
            color: #ffffff;
            font-size: 9px;
            font-weight: 800;
            letter-spacing: 0.8px;
            z-index: 10;
            box-shadow: 0 2px 6px rgba(107,63,224,0.3);
            transform: rotate(45deg);
            padding: 4px 30px;
            text-align: center;
          }

          /* Muted coming soon text */
          .sov-card-soon .sov-card-title {
            color: #9ca3af;
          }
          .sov-card-soon .sov-card-desc {
            color: #C9B3FF;
          }

          .sov-card-soon .sov-card-icon {
            background: #f3f4f6;
            color: #d1d5db;
          }

          /* Coming soon bottom bar */
          .sov-soon-bar {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 14px;
            border-radius: 8px;
            background: linear-gradient(90deg, #FFF1F7, #F1EAFF);
            border: 1px solid #E2D6FF;
            font-size: 12px;
            font-weight: 700;
            color: #8C5CFF;
            letter-spacing: 0.4px;
            align-self: flex-start;
          }

          .sov-soon-icon {
            width: 14px;
            height: 14px;
            flex-shrink: 0;
          }

          .sov-card-body {
            padding: 24px;
            flex: 1;
            display: flex;
            flex-direction: column;
          }

          .sov-card-header {
            display: flex;
            align-items: center;
            gap: 12px;
            margin-bottom: 12px;
          }

          .sov-card-icon {
            width: 36px;
            height: 36px;
            border-radius: 10px;
            background: linear-gradient(135deg, #FCE7F1 0%, #EFE8FF 100%);
            display: flex;
            align-items: center;
            justify-content: center;
            color: #6B3FE0;
            flex-shrink: 0;
            transition: all 0.3s ease;
          }

          .sov-card:hover .sov-card-icon {
            background: #6B3FE0;
            color: #ffffff;
            transform: scale(1.05);
          }

          .sov-card-title {
            font-size: 15px;
            font-weight: 700;
            color: #101336;
            margin: 0;
            line-height: 1.3;
          }

          .sov-card-desc {
            font-size: 13.5px;
            color: #64748b;
            line-height: 1.6;
            margin: 0 0 20px 0;
            flex: 1;
          }

          /* Active CTA button */
          .sov-btn {
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            color: #6B3FE0;
            font-size: 13px;
            font-weight: 600;
            padding: 8px 16px;
            border-radius: 20px;
            transition: all 0.2s ease;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            align-self: flex-start;
          }

          .sov-card:hover .sov-btn {
            background: #FCE7F1;
            border-color: #D9C8FF;
            color: #4E2BB8;
          }

          /* Text link CTA */
          .sov-link-btn {
            background: none;
            border: none;
            color: #6B3FE0;
            font-size: 13px;
            font-weight: 600;
            padding: 0;
            transition: all 0.2s ease;
            display: inline-flex;
            align-items: center;
            gap: 4px;
            cursor: pointer;
            align-self: flex-start;
          }

          .sov-card:hover .sov-link-btn {
            color: #8C5CFF;
            gap: 8px;
          }
        `,
        }}
      />

      <div
        style={{
          maxWidth: "1200px",
          margin: "0 auto",
          paddingBottom: "60px",
          fontFamily: '"Inter", sans-serif',
        }}
      >
        {/* ———————————————————————————————————————————————— */}
        {!shopifyStats && (
          <div style={{ minHeight: "200px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <LoadingSpinner text="Fetching store overview..." />
          </div>
        )}
        {shopifyStats && (
          <>
            <h2 className="dash-section-title" style={{ marginTop: "0" }}>Store Overview</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "16px", marginBottom: "28px" }}>

              {[
                { label: "Total Products",      value: shopifyStats.totalProducts,      dot: "#101336", icon: "📦" },
                { label: "Active",              value: shopifyStats.activeProducts,     dot: "#16a34a", icon: "●" },
                { label: "Draft",               value: shopifyStats.draftProducts,      dot: "#d97706", icon: "●" },
                { label: "Archived",            value: shopifyStats.archivedProducts,   dot: "#94a3b8", icon: "●" },
                { label: "Total Collections",   value: shopifyStats.allCollections,     dot: "#8C5CFF", icon: "📁" },
                { label: "Published",           value: shopifyStats.publishedCollections, dot: "#2563eb", icon: "●" },
                { label: "Smart Collections",   value: shopifyStats.smartCollections,   dot: "#e11d48", icon: "⚡" },
                { label: "Database product rows",        value: syncedProductsCount,             dot: "#6B3FE0", icon: "✓",  highlight: true },
              ].map(({ label, value, dot, icon, highlight }) => (
                <div
                  key={label}
                  style={{
                    background: highlight ? "rgba(107,63,224,0.04)" : "#ffffff",
                    border: highlight ? "1px solid rgba(107,63,224,0.2)" : "1px solid #e8edf2",
                    borderRadius: "14px",
                    padding: "20px 20px 18px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  {/* Top row: icon dot + label */}
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span style={{ fontSize: "10px", color: dot, lineHeight: 1 }}>{icon === "●" ? "●" : icon === "✓" ? "✓" : icon}</span>
                    <span style={{ fontSize: "13px", color: "#64748b", fontWeight: "500" }}>{label}</span>
                  </div>
                  {/* Big number */}
                  <div style={{ fontSize: "30px", fontWeight: "800", color: highlight ? "#6B3FE0" : "#101336", letterSpacing: "-0.5px", lineHeight: 1 }}>
                    {value.toLocaleString()}
                  </div>
                </div>
              ))}

            </div>
          </>
        )}

        {planReturn && (
          <div
            role="status"
            style={{
              background: planReturn.live ? "#ECFDF5" : "#EFF6FF",
              border: `1px solid ${planReturn.live ? "#A7F3D0" : "#BFDBFE"}`,
              borderRadius: "16px",
              padding: "18px 24px",
              marginBottom: "20px",
            }}
          >
            <div style={{ fontSize: "15px", fontWeight: 700, color: "#101336", marginBottom: "4px" }}>
              {planReturn.live
                ? `You're on the ${planReturn.approvedName} plan`
                : `${planReturn.approvedName} plan approved`}
            </div>
            <div style={{ fontSize: "13px", color: "#64748b", lineHeight: 1.6 }}>
              {!planReturn.live
                ? `Shopify applies this change at the end of your current billing cycle. Until then you keep the ${plan.name} plan.`
                : planReturn.syncStarted || isSyncingBackground
                  ? "Thanks! Your new limits are active, and your full catalog is being indexed now."
                  : "Thanks! Your new limits are active."}
            </div>
          </div>
        )}

        {limitNotice && !planReturn?.syncStarted && (
          <div
            role="status"
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "16px",
              background: "linear-gradient(135deg, #FFF1F7 0%, #F1EAFF 100%)",
              border: "1px solid #E2D6FF",
              borderRadius: "16px",
              padding: "18px 24px",
              marginBottom: "20px",
            }}
          >
            <div style={{ flex: "1 1 360px" }}>
              <div style={{ fontSize: "15px", fontWeight: 700, color: "#101336", marginBottom: "4px" }}>
                Your {limitNotice.planName} plan indexes up to {limitNotice.productLimit.toLocaleString()} products
              </div>
              <div style={{ fontSize: "13px", color: "#64748b", lineHeight: 1.6 }}>
                {limitNotice.eligible !== null
                  ? `${limitNotice.indexed.toLocaleString()} of your ${limitNotice.eligible.toLocaleString()} active, published products are searchable. `
                  : `${limitNotice.indexed.toLocaleString()} products are searchable. `}
                Upgrade to index the rest: indexing starts automatically once you approve the new plan.
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate("/app/plans")}
              style={{
                background: "linear-gradient(90deg, #FF4B8F 0%, #8C5CFF 100%)",
                color: "#ffffff",
                border: "none",
                padding: "10px 20px",
                borderRadius: "10px",
                fontSize: "14px",
                fontWeight: 600,
                cursor: "pointer",
                boxShadow: "0 2px 8px rgba(107,63,224,0.2)",
              }}
            >
              View plans
            </button>
          </div>
        )}

        {/* Sync Controls Banner */}

        <div
          style={{
            background:
              "linear-gradient(135deg, rgba(107,63,224, 0.05) 0%, rgba(140,92,255, 0.02) 100%)",
            border: "1px solid rgba(107,63,224, 0.1)",
            borderRadius: "16px",
            padding: "24px 32px",
            display: "block",
          }}
        >
          <div>
            <h2
              style={{
                fontSize: "18px",
                fontWeight: "700",
                color: "#101336",
                margin: "0 0 8px 0",
              }}
            >
              Database Synchronization
            </h2>

            {isSyncingBackground && ["waiting", "delayed", "prioritized", "waiting-children"].includes(syncQueueState) && (
              <p role="status">Sync is queued. It will continue automatically from the saved position when the worker is available.</p>
            )}
            {isSyncingBackground && syncQueueState === "unavailable" && (
              <p role="status">Sync queue status is temporarily unavailable. Saved progress is preserved.</p>
            )}
            <SyncStatusSummary
              status={latestSyncStatus} queueState={syncQueueState} progress={syncProgress}
              completedAt={latestSyncCompletedAt} lastCompletedAt={lastSyncedAt} issue={syncIssue}
              databaseCount={currentCount} publishedCount={shopifyPublishedCount}
              unpublishedCount={shopifyUnpublishedCount} detail={syncMessage}
            />
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px", marginTop: "20px", paddingTop: "18px", borderTop: "1px solid rgba(107,63,224, 0.12)" }}>
            <button
              onClick={triggerSync}
              disabled={isSyncing}
              style={{
                background: isSyncing ? "#9333ea" : "#ffffff",
                color: isSyncing ? "#ffffff" : "#6B3FE0",
                border: isSyncing ? "none" : "1px solid #D9C8FF",
                padding: "10px 20px",
                borderRadius: "10px",
                fontSize: "14px",
                fontWeight: "600",
                cursor: isSyncing ? "not-allowed" : "pointer",
                boxShadow: isSyncing
                  ? "none"
                  : "0 2px 8px rgba(107,63,224, 0.08)",
                transition: "all 0.2s ease",
                display: "flex",
                alignItems: "center",
                gap: "8px",
              }}
              onMouseEnter={(e) => {
                if (!isSyncing) {
                  e.currentTarget.style.background = "#FCE7F1";
                  e.currentTarget.style.borderColor = "#c084fc";
                }
              }}
              onMouseLeave={(e) => {
                if (!isSyncing) {
                  e.currentTarget.style.background = "#ffffff";
                  e.currentTarget.style.borderColor = "#D9C8FF";
                }
              }}
            >
              {isSyncing ? (
                <>
                  <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
                  <svg
                    style={{
                      animation: "spin 1s linear infinite",
                      width: "18px",
                      height: "18px",
                    }}
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                  >
                    <circle
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                      strokeOpacity="0.3"
                    ></circle>
                    <path
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                    ></path>
                  </svg>
                </>
              ) : (
                <svg
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                  ></path>
                </svg>
              )}
              {isSyncing ? "Syncing..." : resumableJob ? "▶ Resume Sync" : "Sync Products from Shopify"}
            </button>

            {resumableJob && !isSyncing && (
              <button
                onClick={triggerForceSync}
                style={{
                  background: "#8C5CFF",
                  color: "#ffffff",
                  border: "none",
                  padding: "10px 16px",
                  borderRadius: "10px",
                  fontSize: "14px",
                  fontWeight: "600",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                }}
                title="Start a fresh sync from product 1 (recommended after best-selling rank updates)"
              >
                🔄 Restart Full Sync
              </button>
            )}

            <button
              onClick={() => syncFetcher.submit({ actionType: 'bulk_sync_fresh' }, { method: 'POST' })}
              disabled={isSyncing}
              style={{ background: '#ffffff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '10px 16px', borderRadius: 10,
                fontSize: 14, fontWeight: 600, cursor: isSyncing ? 'not-allowed' : 'pointer', opacity: isSyncing ? 0.6 : 1 }}
              title="Build a complete product index from a Shopify Bulk Operations export"
            >
              Bulk index products
            </button>

            {/* Sync Sales Data Button */}
            <button
              onClick={() => syncFetcher.submit({ actionType: "sync_orders" }, { method: "POST" })}
              disabled={isSyncing}
              style={{
                background: "#ffffff",
                color: "#047857",
                border: "1px solid #a7f3d0",
                padding: "10px 16px",
                borderRadius: "10px",
                fontSize: "14px",
                fontWeight: "600",
                cursor: isSyncing ? "not-allowed" : "pointer",
                display: "flex",
                alignItems: "center",
                gap: "6px",
                opacity: isSyncing ? 0.6 : 1,
              }}
              title="Sync ALL-TIME sales data from Shopify Orders to calculate accurate Best Selling scores (may take 5-15 mins)"
            >
              📊 Sync Sales Data (Best Selling)
            </button>
          </div>
        </div>

        {/* Orders Sync Progress Card */}
        {(isOrdersSyncing || ordersSyncStatus === "COMPLETED" || ordersSyncStatus === "FAILED") && (
          <div style={{
            background: isOrdersSyncing ? "linear-gradient(135deg, #ecfdf5, #d1fae5)" :
                        ordersSyncStatus === "COMPLETED" ? "linear-gradient(135deg, #ecfdf5, #d1fae5)" :
                        "linear-gradient(135deg, #fef2f2, #fee2e2)",
            border: `1px solid ${isOrdersSyncing ? "#6ee7b7" : ordersSyncStatus === "COMPLETED" ? "#10b981" : "#fca5a5"}`,
            borderRadius: "16px",
            padding: "20px 24px",
            marginTop: "16px",
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "12px" }}>
              {isOrdersSyncing ? (
                <div style={{
                  width: "32px", height: "32px", borderRadius: "50%",
                  border: "3px solid #10b981", borderTopColor: "transparent",
                  animation: "spin 1s linear infinite",
                  flexShrink: 0,
                }} />
              ) : ordersSyncStatus === "COMPLETED" ? (
                <span style={{ fontSize: "28px" }}>✅</span>
              ) : (
                <span style={{ fontSize: "28px" }}>❌</span>
              )}
              <div>
                <div style={{ fontWeight: "700", fontSize: "15px", color: "#065f46" }}>
                  {isOrdersSyncing ? "Syncing Sales Data..." : ordersSyncStatus === "COMPLETED" ? "Sales Data Synced!" : "Sync Failed"}
                </div>
                <div style={{ fontSize: "13px", color: "#047857", marginTop: "2px" }}>
                  {isOrdersSyncing
                    ? `📦 ${ordersProcessed.toLocaleString()} orders processed so far... Please wait`
                    : ordersSyncStatus === "COMPLETED"
                    ? `✓ ${ordersProcessed.toLocaleString()} orders processed — Best Selling scores updated!`
                    : "Something went wrong. Please try again."}
                </div>
              </div>
            </div>

            {/* Animated progress bar */}
            {isOrdersSyncing && (
              <div style={{ background: "#a7f3d0", borderRadius: "999px", height: "8px", overflow: "hidden" }}>
                <div style={{
                  height: "100%",
                  borderRadius: "999px",
                  background: "linear-gradient(90deg, #10b981, #059669)",
                  width: "100%",
                  animation: "ordersSyncPulse 2s ease-in-out infinite",
                }} />
              </div>
            )}

            {/* Progress: completed bar */}
            {ordersSyncStatus === "COMPLETED" && (
              <div style={{ background: "#a7f3d0", borderRadius: "999px", height: "8px" }}>
                <div style={{ height: "100%", borderRadius: "999px", background: "#10b981", width: "100%" }} />
              </div>
            )}

            <style dangerouslySetInnerHTML={{ __html: `
              @keyframes spin { to { transform: rotate(360deg); } }
              @keyframes ordersSyncPulse {
                0%, 100% { opacity: 0.6; transform: scaleX(0.7); transform-origin: left; }
                50% { opacity: 1; transform: scaleX(1); transform-origin: left; }
              }
            `}} />
          </div>
        )}

        {/* Set Up Guide */}
        <h2 className="dash-section-title">Set up guide</h2>
        <div className="sov-grid">
          {/* Card 1: Theme Setup */}
          <div
            className="sov-card"
            role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("/app/theme-setup"); } }} onClick={() => navigate("/app/theme-setup")}
          >
            <div className="sov-card-body">
              <div className="sov-card-header">
                <div className="sov-card-icon">
                  <svg
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z"
                    ></path>
                  </svg>
                </div>
                <h3 className="sov-card-title">Theme Setup</h3>
              </div>
              <p className="sov-card-desc">
                Automatically set up Filter + Search widget on a specific theme.
                You can duplicate a theme and set it up on an unpublished theme
                for testing.
              </p>
              <button className="sov-btn">Setup theme</button>
            </div>
          </div>

          {/* Card 2: Configure Search Settings */}
          <div className="sov-card" role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("/app/search"); } }} onClick={() => navigate("/app/search")}>
            <div className="sov-card-body">
              <div className="sov-card-header">
                <div className="sov-card-icon">
                  <svg
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                    ></path>
                  </svg>
                </div>
                <h3 className="sov-card-title">Search Settings</h3>
              </div>
              <p className="sov-card-desc">
                Set meaningful searchable attributes, customize search logic,
                and index specific fields to improve product discoverability.
              </p>
              <button className="sov-btn">Configure</button>
            </div>
          </div>

          {/* Card 3: Set Up Product Filters */}
          <div
            className="sov-card"
            role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("/app/filters/manage"); } }} onClick={() => navigate("/app/filters/manage")}
          >
            <div className="sov-card-body">
              <div className="sov-card-header">
                <div className="sov-card-icon">
                  <svg
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"
                    ></path>
                  </svg>
                </div>
                <h3 className="sov-card-title">Product Filters</h3>
              </div>
              <p className="sov-card-desc">
                Set up or edit Smart product filters, custom option values, and
                tags on your store to help customers narrow down their choices.
              </p>
              <button className="sov-btn">Setup filters</button>
            </div>
          </div>
        </div>

        {/* Improve Sales and Conversion */}
        <h2 className="dash-section-title">Improve sales and conversion</h2>
        <div className="sov-grid">
          {/* Box 1: Collection Merchandising */}
          <div
            className="sov-card"
            role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("/app/merchandising?view=rules&scope=collection"); } }} onClick={() => navigate("/app/merchandising?view=rules&scope=collection")}
          >
            <div className="sov-card-body">
              <div className="sov-card-header">
                <div className="sov-card-icon">
                  <svg
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 002-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"
                    ></path>
                  </svg>
                </div>
                <h3 className="sov-card-title">Collection Merchandising</h3>
              </div>
              <p className="sov-card-desc">
                Customize product ranking and order in collection pages to
                promote featured products.
              </p>
              <button className="sov-link-btn">
                Manage merchandising
                <svg
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M17 8l4 4m0 0l-4 4m4-4H3"
                  ></path>
                </svg>
              </button>
            </div>
          </div>

          {/* Box 2: Search Merchandising */}
          <div
            className="sov-card"
            role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("/app/merchandising?view=rules&scope=search"); } }} onClick={() => navigate("/app/merchandising?view=rules&scope=search")}
          >
            <div className="sov-card-body">
              <div className="sov-card-header">
                <div className="sov-card-icon">
                  <svg
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"
                    ></path>
                  </svg>
                </div>
                <h3 className="sov-card-title">Search Merchandising</h3>
              </div>
              <p className="sov-card-desc">
                Promote high-converting items at the top of search result
                listings dynamically.
              </p>
              <button className="sov-link-btn">
                Manage search ranking
                <svg
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M17 8l4 4m0 0l-4 4m4-4H3"
                  ></path>
                </svg>
              </button>
            </div>
          </div>

          {/* Box 3: Search Synonym */}
          <div className="sov-card">
            <div className="sov-card-body">
              <div className="sov-card-header">
                <div className="sov-card-icon">
                  <svg
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z"
                    ></path>
                  </svg>
                </div>
                <h3 className="sov-card-title">Search Synonym</h3>
              </div>
              <p className="sov-card-desc">
                Create synonyms to help users find matching products with
                alternative search terms.
              </p>
              <button
                className="sov-link-btn"
                onClick={() => navigate("/app/search/synonyms")}
              >
                Manage synonyms
                <svg
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M17 8l4 4m0 0l-4 4m4-4H3"
                  ></path>
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};

export function ErrorBoundary() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status < 500) return boundary.error(error);
  return (
    <s-page heading="Sync status unavailable">
      <div role="alert" style={{ padding: "20px", background: "#fef2f2", borderRadius: "8px", color: "#991b1b" }}>
        <h2>We could not load the sync status</h2>
        <p>The app or its connection is unavailable. This does not mean the sync completed.</p>
        <p>Refresh to check whether the background sync is running or needs attention.</p>
        <button type="button" onClick={() => window.location.reload()}>Retry</button>
      </div>
    </s-page>
  );
}
