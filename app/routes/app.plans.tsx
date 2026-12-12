import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useFetcher } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getPlanStatus, planSelectionUrl } from "../lib/billing.server";
import { PLAN_LIMITS, PLAN_ORDER, isPlanKey, planKeyFromSubscriptionName, type PlanKey } from "../lib/plans";
import { forgetPartnerPlan } from "../lib/partner-billing.server";
import { semanticReady } from "../lib/search/embeddings.server";
import { countEligibleProducts } from "../lib/sync/bulk.server";
import { resyncAfterPlanChange } from "../lib/sync/plan-change.server";
import prisma from "../db.server";
import { invalidateShopConfig } from "../lib/search/config.server";
import { getShopByDomain } from "../lib/shop.server";
import { isOperatorShop } from "../lib/operator.server";
import { useSaveToast } from "../components/ui";

// Plans and pricing, for an app on Shopify App Pricing (managed pricing).
//
// Shopify owns the plans, prices, trials and the charge itself: they are set up
// in the Partner Dashboard, and every plan change — up, down, monthly or
// yearly — happens on Shopify's hosted plan selection page. This page shows
// what each tier includes and sends the merchant there. It never creates a
// charge; billing.request() / appSubscriptionCreate are not supported for an
// app configured this way. See planSelectionUrl() in app/lib/billing.server.ts.

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { billing, session, admin } = await authenticate.admin(request);
  const url = new URL(request.url);

  // Shopify appends plan_handle to the redirect back from its plan page. The
  // cached Partner API answer predates the change, so drop it first.
  const approvedHandle = url.searchParams.get("plan_handle");
  if (approvedHandle) forgetPartnerPlan(session.shop);

  const shop = await getShopByDomain(session.shop);
  const [status, productCount, eligible, semantic] = await Promise.all([
    getPlanStatus(billing, shop?.planOverride, { admin, shopDomain: session.shop }),
    shop ? prisma.product.count({ where: { shopId: shop.id } }) : Promise.resolve(0),
    // Active products published to the Online Store: what a sync would index
    // with no limit. Shown against the plan's limit so the choice is concrete.
    countEligibleProducts(admin),
    // Only advertise semantic search when this deployment can run it.
    semanticReady(),
  ]);

  const approved = approvedHandle ? planKeyFromSubscriptionName(approvedHandle) : null;

  return {
    plan: status.plan,
    overridden: status.overridden,
    isOperator: isOperatorShop(session.shop),
    currentOverride: shop?.planOverride ?? "",
    productCount,
    eligible,
    // Back from Shopify's page having approved a plan. A downgrade can wait for
    // the end of the billing cycle, so the approved plan may not be live yet.
    approved,
    approvedIsLive: approved !== null && approved === status.plan,
    semantic,
    planPageUrl: planSelectionUrl(session.shop),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  if (intent === "override") {
    // Checked here as well as in the loader: hiding a control is not a
    // permission check, and this action can be POSTed directly.
    if (!isOperatorShop(session.shop)) {
      return { error: "Not permitted on this shop." };
    }
    const shop = await getShopByDomain(session.shop);
    if (!shop) return { error: "Shop not initialised." };

    const raw = String(form.get("planOverride") ?? "").trim().toLowerCase();
    if (raw === "" || raw === "clear") {
      await prisma.shop.update({ where: { id: shop.id }, data: { planOverride: null } });
      invalidateShopConfig(shop.id);
      return { ok: true, overrideCleared: true };
    }
    if (!isPlanKey(raw)) {
      return { error: `"${raw}" is not a plan. Use ${PLAN_ORDER.join(", ")}, or clear.` };
    }
    // planName is written too so storefront gates, which read it without a
    // billing context, take effect immediately rather than on the next visit.
    await prisma.shop.update({
      where: { id: shop.id },
      data: { planOverride: raw, planName: raw },
    });
    invalidateShopConfig(shop.id);
    // Pinning a bigger plan should index what the old limit left out, exactly
    // as a paid upgrade does.
    await resyncAfterPlanChange({
      shopId: shop.id,
      fromPlan: shop.planOverride ?? shop.planName,
      toPlan: raw,
      admin,
    }).catch((e) => console.error("[plans] could not start sync after override:", e));
    return { ok: true, overrideSet: raw };
  }

  return null;
};

/** What each tier includes, in the order a merchant reads them. */
const FEATURES: { label: string; on: (k: PlanKey) => boolean | string }[] = [
  {
    label: "Products indexed",
    on: (k) =>
      PLAN_LIMITS[k].productLimit === Infinity ? "Unlimited" : PLAN_LIMITS[k].productLimit.toLocaleString(),
  },
  { label: "Instant search and filters", on: () => true },
  { label: "Typo tolerance and synonyms", on: () => true },
  { label: "SKU and variant search", on: () => true },
  { label: "Voice search", on: () => true },
  { label: "Recommendation rails", on: () => true },
  { label: "Crawlable results page", on: () => true },
  { label: "Revenue attribution", on: () => true },
  { label: "Relevance tester", on: () => true },
  { label: "Analytics history", on: (k) => `${PLAN_LIMITS[k].analyticsDays} days` },
  { label: "Merchandising rules", on: (k) => PLAN_LIMITS[k].merchandising },
  { label: "Rule scheduling and A/B tests", on: (k) => PLAN_LIMITS[k].merchandising },
  { label: "Search redirects", on: (k) => PLAN_LIMITS[k].redirects },
  { label: "AI product feed", on: (k) => PLAN_LIMITS[k].aiFeed },
  { label: "Priority support", on: (k) => PLAN_LIMITS[k].prioritySupport },
  { label: "Dedicated point of contact", on: (k) => PLAN_LIMITS[k].dedicatedContact },
];

const BLURB: Record<PlanKey, string> = {
  free: "Try instant search and filters on a small catalog.",
  growth: "For growing stores that want merchandising and redirects.",
  pro: "Unlimited products, AI feed and the longest analytics.",
  custom: "Pro plus priority support and a dedicated contact.",
};

const CSS = `
.pl-wrap { max-width: 1200px; margin: 0 auto; padding-bottom: 48px; }
.pl-hero {
  display: flex; flex-wrap: wrap; gap: 20px; align-items: center; justify-content: space-between;
  background: linear-gradient(135deg, rgba(255,75,143,.07) 0%, rgba(140,92,255,.07) 100%);
  border: 1px solid #E2D6FF; border-radius: 16px; padding: 22px 26px; margin-bottom: 20px;
}
.pl-hero h2 { margin: 0 0 4px; font-size: 18px; font-weight: 700; color: #101336; letter-spacing: -.01em; }
.pl-hero p { margin: 0; font-size: 13px; color: #5C6072; line-height: 1.6; }
.pl-usage { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 26px; }
@media (max-width: 900px) { .pl-usage { grid-template-columns: repeat(2, 1fr); } }
.pl-stat { background: #fff; border: 1px solid #E7E8F0; border-radius: 12px; padding: 16px 18px; }
.pl-stat-label { font-size: 12.5px; color: #64748b; font-weight: 500; margin-bottom: 8px; }
.pl-stat-value { font-size: 24px; font-weight: 800; color: #101336; letter-spacing: -.5px; line-height: 1.1; }
.pl-stat-value.warn { color: #D6286E; }
.pl-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; align-items: stretch; }
@media (max-width: 1100px) { .pl-grid { grid-template-columns: repeat(2, 1fr); } }
@media (max-width: 600px) { .pl-grid, .pl-usage { grid-template-columns: 1fr; } }
.pl-card {
  position: relative; background: #fff; border: 1px solid #E7E8F0; border-radius: 14px;
  padding: 22px 20px; display: flex; flex-direction: column; gap: 14px;
  box-shadow: 0 1px 2px rgba(16,19,54,.06);
}
.pl-card.current { border: 2px solid #8C5CFF; box-shadow: 0 10px 26px rgba(140,92,255,.14); }
.pl-card.popular:not(.current) { border-color: #FF8DB8; }
.pl-ribbon {
  position: absolute; top: -11px; left: 20px; font-size: 10px; font-weight: 800; letter-spacing: .08em;
  text-transform: uppercase; color: #fff; background: linear-gradient(90deg, #FF4B8F 0%, #8C5CFF 100%);
  padding: 4px 10px; border-radius: 6px;
}
.pl-ribbon.current { background: #101336; }
.pl-name { font-size: 15px; font-weight: 700; color: #1B1F3B; margin: 0; }
.pl-blurb { font-size: 12.5px; color: #5C6072; line-height: 1.55; margin: 0; min-height: 38px; }
.pl-price { display: flex; align-items: baseline; gap: 6px; }
.pl-price strong { font-size: 30px; font-weight: 800; color: #101336; letter-spacing: -.5px; }
.pl-price span { font-size: 13px; color: #64748b; }
.pl-sub { font-size: 12px; color: #64748b; margin-top: -8px; }
.pl-btn {
  display: inline-flex; justify-content: center; align-items: center; text-decoration: none;
  padding: 10px 16px; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer;
  border: 1px solid #D9C8FF; background: #fff; color: #6B3FE0; transition: filter .15s ease, background .15s ease;
}
.pl-btn:hover { background: #FCE7F1; }
.pl-btn.primary { border: 0; color: #fff; background: linear-gradient(90deg, #FF4B8F 0%, #8C5CFF 100%); }
.pl-btn.primary:hover { filter: brightness(1.06); background: linear-gradient(90deg, #FF4B8F 0%, #8C5CFF 100%); }
.pl-btn[aria-disabled="true"] { cursor: default; color: #64748b; background: #F6F7FB; border-color: #E7E8F0; }
.pl-feats { list-style: none; margin: 0; padding: 14px 0 0; border-top: 1px solid #EEF0F5; display: flex; flex-direction: column; gap: 8px; }
.pl-feats li { display: flex; gap: 8px; align-items: flex-start; font-size: 12.5px; color: #1B1F3B; line-height: 1.45; }
.pl-feats li.off { color: #A3A8B8; }
.pl-tick { flex: 0 0 16px; height: 16px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; margin-top: 1px; }
.pl-tick.yes { background: #DCFCE7; color: #15803d; }
.pl-tick.no { background: #F1F2F6; color: #A3A8B8; }
.pl-note { margin-top: 22px; font-size: 12.5px; color: #64748b; line-height: 1.6; }
.pl-banner { border-radius: 12px; padding: 14px 18px; margin-bottom: 16px; font-size: 13px; line-height: 1.55; }
.pl-banner strong { display: block; font-size: 14px; margin-bottom: 2px; }
.pl-banner.warn { background: #FFF7ED; border: 1px solid #FED7AA; color: #7C2D12; }
.pl-banner.info { background: #F1EAFF; border: 1px solid #E2D6FF; color: #3B2380; }
.pl-banner.ok { background: #ECFDF5; border: 1px solid #A7F3D0; color: #065F46; }
.pl-op { margin-top: 26px; background: #fff; border: 1px dashed #D9C8FF; border-radius: 14px; padding: 18px 20px; }
.pl-op h3 { margin: 0 0 6px; font-size: 14px; color: #1B1F3B; }
.pl-op p { margin: 0 0 12px; font-size: 12.5px; color: #64748b; }
.pl-op-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
.pl-op select { padding: 8px 10px; border-radius: 8px; border: 1px solid #D9C8FF; font-size: 13px; min-width: 220px; }
`;

function money(n: number) {
  return `$${n.toLocaleString("en-US")}`;
}

export default function PlansPage() {
  const {
    plan,
    overridden,
    productCount,
    eligible,
    approved,
    approvedIsLive,
    semantic,
    isOperator,
    currentOverride,
    planPageUrl,
  } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  useSaveToast(fetcher, "Plan updated");
  const busy = fetcher.state !== "idle";
  const current = PLAN_LIMITS[plan];
  const limitText = current.productLimit === Infinity ? "Unlimited" : current.productLimit.toLocaleString();
  const capped = current.productLimit !== Infinity && (eligible ?? productCount) > current.productLimit;

  // Only advertise what this deployment can actually run.
  const features = semantic
    ? [
        ...FEATURES,
        { label: "Semantic search", on: (k: PlanKey) => PLAN_LIMITS[k].semantic },
        { label: "Search by photo", on: (k: PlanKey) => PLAN_LIMITS[k].semantic },
      ]
    : FEATURES;

  return (
    <s-page heading="Plans and pricing">
      <ui-title-bar title="Plans"></ui-title-bar>
      <style>{CSS}</style>
      <div className="pl-wrap">
        {approved && approvedIsLive && (
          <div className="pl-banner ok" role="status">
            <strong>You&rsquo;re on the {PLAN_LIMITS[approved].name} plan</strong>
            Thanks! Your new limits are active. If the plan raised your product limit, the full catalog is being indexed now.
          </div>
        )}
        {approved && !approvedIsLive && (
          <div className="pl-banner info" role="status">
            <strong>{PLAN_LIMITS[approved].name} plan approved</strong>
            Shopify applies this change at the end of your current billing cycle. Until then you keep the {current.name} plan.
          </div>
        )}
        {overridden && (
          <div className="pl-banner info" role="status">
            <strong>This plan was set manually</strong>
            {current.name} is active without a Shopify charge because an operator pinned it. Plan changes on Shopify
            take effect once the override is cleared.
          </div>
        )}

        <div className="pl-hero">
          <div>
            <h2>You&rsquo;re on the {current.name} plan</h2>
            <p>
              Plans, free trials and billing are handled by Shopify. Choosing a plan opens Shopify&rsquo;s plan
              page, where you pick monthly or yearly billing and approve the charge. It appears on your Shopify bill.
            </p>
          </div>
          <a className="pl-btn primary" href={planPageUrl} target="_top" rel="noopener">
            Change plan on Shopify
          </a>
        </div>

        <div className="pl-usage">
          <div className="pl-stat">
            <div className="pl-stat-label">Current plan</div>
            <div className="pl-stat-value">{current.name}</div>
          </div>
          <div className="pl-stat">
            <div className="pl-stat-label">Products indexed</div>
            <div className={`pl-stat-value${capped ? " warn" : ""}`}>{productCount.toLocaleString()}</div>
          </div>
          <div className="pl-stat">
            <div className="pl-stat-label">Products in your store</div>
            <div className="pl-stat-value">{eligible !== null ? eligible.toLocaleString() : "—"}</div>
          </div>
          <div className="pl-stat">
            <div className="pl-stat-label">Indexing limit</div>
            <div className={`pl-stat-value${capped ? " warn" : ""}`}>{limitText}</div>
          </div>
        </div>

        {capped && (
          <div className="pl-banner warn" role="status">
            <strong>Your catalog is larger than the {current.name} plan indexes</strong>
            {eligible !== null
              ? `${eligible.toLocaleString()} active, published products, and ${current.name} indexes ${limitText}. `
              : `${current.name} indexes ${limitText} products. `}
            The rest do not appear in search or filters until you upgrade.
          </div>
        )}

        <div className="pl-grid">
          {PLAN_ORDER.map((key) => {
            const p = PLAN_LIMITS[key];
            const isCurrent = key === plan;
            const isUpgrade = PLAN_ORDER.indexOf(key) > PLAN_ORDER.indexOf(plan);
            return (
              <div key={key} className={`pl-card${isCurrent ? " current" : ""}${key === "pro" ? " popular" : ""}`}>
                {isCurrent ? (
                  <span className="pl-ribbon current">Current plan</span>
                ) : key === "pro" ? (
                  <span className="pl-ribbon">Most popular</span>
                ) : null}
                <div>
                  <h3 className="pl-name">{p.name}</h3>
                  <p className="pl-blurb">{BLURB[key]}</p>
                </div>
                <div className="pl-price">
                  <strong>{p.price === 0 ? "Free" : money(p.price)}</strong>
                  {p.price > 0 && <span>/ month</span>}
                </div>
                <div className="pl-sub">
                  {p.price === 0
                    ? "No charge"
                    : `or ${money(p.yearlyPrice)}/year${p.trialDays ? ` · ${p.trialDays}-day free trial` : ""}`}
                </div>

                {isCurrent ? (
                  <span className="pl-btn" aria-disabled="true">
                    Your current plan
                  </span>
                ) : (
                  /* A plain link opened at the top level. Shopify's plan page
                     lives outside this app's iframe, so target="_top" is what
                     makes the click land; there is no server round-trip that
                     could fail silently. Shopify asks the merchant to approve
                     or decline the charge there. */
                  <a
                    className={`pl-btn${isUpgrade ? " primary" : ""}`}
                    href={planPageUrl}
                    target="_top"
                    rel="noopener"
                  >
                    {isUpgrade ? `Upgrade to ${p.name}` : `Switch to ${p.name}`}
                  </a>
                )}

                <ul className="pl-feats">
                  {features.map((f) => {
                    const v = f.on(key);
                    const on = v !== false;
                    return (
                      <li key={f.label} className={on ? "" : "off"}>
                        <span className={`pl-tick ${on ? "yes" : "no"}`} aria-hidden="true">
                          {on ? "✓" : "–"}
                        </span>
                        <span>
                          {f.label}
                          {typeof v === "string" ? `: ${v}` : ""}
                          <span className="sr-only">{on ? "" : " (not included)"}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>

        <p className="pl-note">
          Upgrades take effect as soon as you approve them, and a bigger product limit starts indexing the rest of
          your catalog automatically. Downgrades wait until the end of the billing cycle you have paid for; the index
          is then capped to the new plan&rsquo;s limit on the next sync.
        </p>

        {isOperator && (
          <div className="pl-op">
            <h3>Operator override</h3>
            <p>
              Sets this shop&rsquo;s plan with no Shopify charge. Visible only on shops listed in OPERATOR_SHOPS.
              Choose &ldquo;No override&rdquo; to hand control back to Shopify billing. From a terminal: npm run plan
              &lt;domain&gt; &lt;plan&gt;
            </p>
            <fetcher.Form method="post">
              <input type="hidden" name="intent" value="override" />
              <div className="pl-op-row">
                <label htmlFor="planOverride" className="sr-only">
                  Plan
                </label>
                <select id="planOverride" name="planOverride" defaultValue={currentOverride || "clear"}>
                  <option value="clear">No override, use Shopify billing</option>
                  {PLAN_ORDER.map((k) => (
                    <option key={k} value={k}>
                      {PLAN_LIMITS[k].name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="pl-btn primary" disabled={busy}>
                  {busy ? "Applying…" : "Apply"}
                </button>
              </div>
            </fetcher.Form>
            {fetcher.data && "overrideSet" in fetcher.data && fetcher.data.overrideSet && (
              <p style={{ marginTop: 10, color: "#15803d" }}>
                Pinned to {PLAN_LIMITS[fetcher.data.overrideSet as PlanKey].name}.
              </p>
            )}
            {fetcher.data && "overrideCleared" in fetcher.data && fetcher.data.overrideCleared && (
              <p style={{ marginTop: 10, color: "#15803d" }}>Override cleared. Shopify billing decides again.</p>
            )}
          </div>
        )}
      </div>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
