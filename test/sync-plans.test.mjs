// Unit tests for the plan-limit side of the catalog sync and for reading the
// shop's plan under Shopify App Pricing.
//
// The bug these pin down: a Free shop with 865 published products synced
// exactly 100 and the dashboard called it a complete sync — the 100-product
// limit matched the 100-product write batch, so nothing was ever "trimmed" and
// the "upgrade to index the rest" message never appeared.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleModule } from "./_bundle.mjs";

const progress = await bundleModule("../app/lib/sync/progress", "syncprogress");
const plans = await bundleModule("../app/lib/plans", "plans-sync");
const partner = await bundleModule("../app/lib/partner-billing.server", "partnerbilling");

/* --------------------------------------------------------------- scope */

test("the sync exports only active products published to the Online Store", () => {
  // Drafts can carry an Online Store publication; without status:active they
  // were stored and counted against the plan's limit but never served.
  assert.match(progress.CATALOG_SCOPE_QUERY, /status:active/);
  assert.match(progress.CATALOG_SCOPE_QUERY, /published_status:published/);
});

/* ------------------------------------------------------------ truncation */

test("a limit that equals the batch size is still reported as truncated", () => {
  // 865 eligible, Free limit 100, 100 written: the regression.
  assert.equal(progress.isTruncated(100, 100, 865), true);
});

test("a catalog that fits the limit is not truncated", () => {
  assert.equal(progress.isTruncated(100, 100, 100), false);
  assert.equal(progress.isTruncated(40, 100, 40), false);
  assert.equal(progress.isTruncated(40, 100, null), false);
});

test("unlimited plans are never truncated", () => {
  assert.equal(progress.isTruncated(5000, Infinity, 9000), false);
});

test("reaching the limit with an unknown catalog size counts as truncated", () => {
  // Telling a 100-product shop to upgrade is the cheaper mistake.
  assert.equal(progress.isTruncated(100, 100, null), true);
});

test("expectedTotal caps the catalog by the plan and passes unknowns through", () => {
  assert.equal(progress.expectedTotal(865, 100), 100);
  assert.equal(progress.expectedTotal(40, 100), 40);
  assert.equal(progress.expectedTotal(865, Infinity), 865);
  assert.equal(progress.expectedTotal(null, 100), null);
  assert.equal(progress.expectedTotal(-1, 100), null);
});

test("the finished-sync message names the plan, the limit and the catalog", () => {
  const msg = progress.syncResultMessage({
    count: 100, truncated: true, eligible: 865, planName: "Free", productLimit: 100,
  });
  assert.match(msg, /100 of 865/);
  assert.match(msg, /Free plan indexes up to 100/);
  assert.match(msg, /Upgrade/);

  const full = progress.syncResultMessage({
    count: 865, truncated: false, eligible: 865, planName: "Pro", productLimit: Infinity, removed: 3,
  });
  assert.equal(full, "Indexed 865 products, removed 3 stale");
});

/* ------------------------------------------------------- dashboard notice */

test("the dashboard explains the limit when the catalog is bigger than the plan", () => {
  const n = progress.planLimitNotice({ planName: "Free", productLimit: 100, indexed: 100, eligible: 865 });
  assert.deepEqual(n, { planName: "Free", productLimit: 100, indexed: 100, eligible: 865 });
});

test("no notice when the plan holds the whole catalog, or is unlimited", () => {
  assert.equal(progress.planLimitNotice({ planName: "Free", productLimit: 100, indexed: 40, eligible: 40 }), null);
  assert.equal(progress.planLimitNotice({ planName: "Pro", productLimit: Infinity, indexed: 865, eligible: 865 }), null);
});

test("notice falls back to the index count while Shopify's count is loading", () => {
  assert.notEqual(progress.planLimitNotice({ planName: "Free", productLimit: 100, indexed: 100, eligible: null }), null);
  assert.equal(progress.planLimitNotice({ planName: "Free", productLimit: 100, indexed: 60, eligible: null }), null);
});

/* --------------------------------------------------- plans and upgrades */

test("plan table mirrors the Partner Dashboard's public plans", () => {
  // Shopify charges from its own copy; these are what the Plans page shows.
  const p = plans.PLAN_LIMITS;
  assert.deepEqual([p.growth.price, p.growth.yearlyPrice, p.growth.trialDays], [21, 242, 7]);
  assert.deepEqual([p.pro.price, p.pro.yearlyPrice, p.pro.trialDays], [49, 560, 7]);
  assert.deepEqual([p.custom.price, p.custom.yearlyPrice, p.custom.trialDays], [70, 777, 0]);
  assert.equal(p.free.price, 0);
});

test("an upgrade that raises the product limit asks for a re-sync; others do not", () => {
  assert.equal(plans.productLimitRaised("free", "growth"), true);
  assert.equal(plans.productLimitRaised("growth", "pro"), true);
  assert.equal(plans.productLimitRaised("free", "custom"), true);
  assert.equal(plans.productLimitRaised("pro", "custom"), false, "both unlimited");
  assert.equal(plans.productLimitRaised("pro", "free"), false);
  assert.equal(plans.productLimitRaised("growth", "growth"), false);
  assert.equal(plans.productLimitRaised(null, "pro"), true, "unknown counts as Free");
});

test("the highest active subscription wins; an unknown name is never Free", () => {
  assert.equal(plans.planFromSubscriptionNames([]), "free");
  assert.equal(plans.planFromSubscriptionNames(["growth", "pro"]), "pro");
  assert.equal(plans.planFromSubscriptionNames(["pro", "growth"]), "pro");
  assert.equal(plans.planFromSubscriptionNames(["Mystery plan"]), "growth");
  assert.equal(plans.planFromSubscriptionNames(["free"]), "free");
});

test("a CANCELLED event for the old plan does not undo an upgrade", () => {
  // Growth → Pro sends "pro ACTIVE" and "growth CANCELLED" in either order.
  const cancelledOld = { app_subscription: { name: "growth", status: "CANCELLED" } };
  assert.equal(plans.planFromSubscriptionEvent(cancelledOld, "pro"), "pro");
  const activeNew = { app_subscription: { name: "pro", status: "ACTIVE" } };
  assert.equal(plans.planFromSubscriptionEvent(activeNew, "growth"), "pro");
});

test("cancelling the plan the shop is on drops it to Free", () => {
  const ev = { app_subscription: { name: "pro", status: "CANCELLED" } };
  assert.equal(plans.planFromSubscriptionEvent(ev, "pro"), "free");
  assert.equal(plans.planFromSubscriptionEvent({ app_subscription: { name: "??", status: "EXPIRED" } }, "growth"), "free");
  assert.equal(plans.planFromSubscriptionEvent(null, "growth"), "free");
});

/* ------------------------------------------- Partner API activeSubscription */

test("activeSubscription items map to tiers by handle", () => {
  const sub = (handle, description = "") => ({ cancelAtEndOfCycle: false, items: [{ handle, description }] });
  assert.equal(partner.planKeyFromActiveSubscription(sub("growth")), "growth");
  assert.equal(partner.planKeyFromActiveSubscription(sub("pro")), "pro");
  assert.equal(partner.planKeyFromActiveSubscription(sub("custom")), "custom");
  assert.equal(partner.planKeyFromActiveSubscription(sub("free")), "free");
  assert.equal(partner.planKeyFromActiveSubscription(sub("pro_plan", "Pro plan")), "pro");
});

test("no contract is Free; an unrecognised contract is the entry paid tier", () => {
  assert.equal(partner.planKeyFromActiveSubscription(null), "free");
  assert.equal(partner.planKeyFromActiveSubscription({ items: [{ handle: "enterprise_x" }] }), "growth");
  assert.equal(partner.planKeyFromActiveSubscription({ items: [] }), "growth");
});

test("Partner API is off until all three variables are set", () => {
  const keep = { ...process.env };
  try {
    delete process.env.SHOPIFY_PARTNER_ID;
    delete process.env.SHOPIFY_PARTNER_API_TOKEN;
    delete process.env.SHOPIFY_APP_GID;
    assert.equal(partner.partnerBillingConfigured(), false);
    process.env.SHOPIFY_PARTNER_ID = "123";
    process.env.SHOPIFY_PARTNER_API_TOKEN = "tok";
    assert.equal(partner.partnerBillingConfigured(), false);
    process.env.SHOPIFY_APP_GID = "gid://shopify/App/1";
    assert.equal(partner.partnerBillingConfigured(), true);
  } finally {
    process.env = keep;
  }
});
