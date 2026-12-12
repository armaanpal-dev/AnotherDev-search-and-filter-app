import prisma from "../../db.server";
import type { SynonymRule } from "./normalize";
import { normalizeQuery } from "./normalize";
import { TtlCache } from "../cache.server";
import { resolveSettings, type WidgetSettings } from "../settings";
import { toTsConfig, type SearchLanguage } from "./languages";
import { limitsForPlanName } from "../plans";
import type { Banner, BlacklistRule, FilterGroupLite, MergeRule } from "./features";

import { sanitizeConditions, type MerchCondition } from "../merch/conditions";
export type { MerchCondition };

export interface MerchRule {
  id: string;
  name: string;
  triggerQuery: string | null;
  triggerCollection: string | null;
  pinnedProductIds: string[];
  boostedProductIds: string[];
  buriedProductIds: string[];
  hiddenProductIds: string[];
  conditions: MerchCondition[];
  priority: number;
  /** Scheduling window; null on either side means unbounded. */
  startsAt: Date | null;
  endsAt: Date | null;
  /** Which A/B bucket this rule serves: "all", "a" or "b". */
  variant: string;
}

/** A one-click filter shortcut rendered as a chip above the facets. */
export interface FilterPresetLite {
  label: string;
  params: string;
}

export interface FilterConfigLite {
  source: string;
  label: string;
  displayAs: "checkbox" | "range" | "swatch" | "list" | "button" | "dropdown";
  position: number;
  enabled: boolean;
}

export interface ShopConfig {
  planName: string;
  settings: WidgetSettings;
  /** Postgres text-search configuration for stemming; always allowlisted. */
  searchLanguage: SearchLanguage;
  synonyms: SynonymRule[];
  redirects: Map<string, string>;
  rules: MerchRule[];
  filters: FilterConfigLite[];
  presets: FilterPresetLite[];
  // handle -> title, so a collection facet can show "Summer Sale" instead of
  // "summer-sale".
  collectionTitles: Map<string, string>;
  // lowercased option value -> CSS colour or image URL, merchant-configurable.
  swatches: Map<string, string>;
  /** Active banners keyed by normalised query. */
  banners: Map<string, Banner[]>;
  blacklist: BlacklistRule[];
  /** lowercased size label -> merchant rank */
  sizeRanks: Map<string, number>;
  merges: MergeRule[];
  filterGroups: FilterGroupLite[];
  matchRule: (
    normalizedQuery: string,
    collection?: string,
    bucket?: string,
  ) => MerchRule | null;
}

// Storefront search is hot; config changes rarely.
const CACHE_TTL_MS = 30_000;
const cache = new TtlCache<ShopConfig>(CACHE_TTL_MS, 500);

/** Domain for a Shop.id; the reference-shaped tables are keyed by domain. */
async function shopDomain(shopId: string): Promise<string> {
  const row = await prisma.shop.findUnique({ where: { id: shopId }, select: { domain: true } });
  return row?.domain ?? "";
}

export function invalidateShopConfig(shopId: string) {
  cache.delete(shopId);
  // Facet counts are derived from this config (which facets are enabled), so a
  // config change has to drop them too or a disabled facet keeps rendering.
  facetCache.deletePrefix(`${shopId}:`);
}

/** Cached facet aggregates, keyed by shop + the exact predicate signature. */
export const facetCache = new TtlCache<unknown>(
  Number(process.env.FACET_CACHE_TTL_MS ?? 20_000),
  3000,
);

/** Sensible default facets when a merchant hasn't customised them yet. */
export const DEFAULT_FILTERS: FilterConfigLite[] = [
  { source: "price", label: "Price", displayAs: "range", position: 0, enabled: true },
  { source: "productType", label: "Product type", displayAs: "checkbox", position: 1, enabled: true },
  { source: "vendor", label: "Brand", displayAs: "checkbox", position: 2, enabled: true },
  { source: "option:Color", label: "Color", displayAs: "swatch", position: 3, enabled: true },
  { source: "option:Size", label: "Size", displayAs: "list", position: 4, enabled: true },
  { source: "tag", label: "Tag", displayAs: "checkbox", position: 5, enabled: false },
  { source: "availability", label: "Availability", displayAs: "checkbox", position: 6, enabled: false },
  { source: "collection", label: "Collection", displayAs: "checkbox", position: 7, enabled: false },
];

/** Defensive parse — `conditions` is merchant-authored JSON in a Json column. */
function parseConditions(raw: unknown): MerchCondition[] {
  return sanitizeConditions(raw);
}

/** Merchant swatch map lives in Shop.settings so it needs no extra table. */
function parseSwatches(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value) out.set(key.trim().toLowerCase(), value);
  }
  return out;
}

async function loadShopConfig(shopId: string): Promise<ShopConfig> {
  const [shop, synonyms, redirects, rules, filters, collections, presets, banners, blacklist, sizes, merges, groups] = await Promise.all([
    prisma.shop.findUnique({
      where: { id: shopId },
      select: { planName: true, settings: true, searchLanguage: true, domain: true },
    }),
    shopDomain(shopId).then((shop) =>
      prisma.synonym.findMany({ where: { shop, isActive: true }, take: 2000 }),
    ),
    // Search tools are keyed by shop domain (reference app shape).
    shopDomain(shopId).then((shop) =>
      prisma.searchRedirectQuery.findMany({
        where: { shop, redirect: { isActive: true } },
        select: { query: true, redirect: { select: { targetUrl: true } } },
        take: 2000,
      }),
    ),
    prisma.merchandisingRule.findMany({
      where: { shopId, active: true },
      orderBy: { priority: "desc" },
      take: 500,
    }),
    prisma.filterConfig.findMany({
      where: { shopId },
      orderBy: { position: "asc" },
    }),
    prisma.collection.findMany({
      where: { shopId },
      select: { handle: true, title: true },
    }),
    prisma.filterPreset.findMany({
      where: { shopId, enabled: true },
      orderBy: { position: "asc" },
      take: 12,
    }),
    shopDomain(shopId).then((shop) => prisma.searchBanner.findMany({
      where: { shop, isActive: true },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      take: 1000,
    })),
    shopDomain(shopId).then((shop) =>
      prisma.searchSuggestionBlacklist.findMany({ where: { shop, isActive: true }, take: 1000 }),
    ),
    prisma.sizeMapping.findMany({ where: { shopId }, take: 1000 }),
    prisma.mergedValue.findMany({ where: { shopId, active: true }, take: 1000 }),
    prisma.filterGroup.findMany({ where: { shopId, active: true }, orderBy: { createdAt: "asc" }, take: 200 }),
  ]);

  // Keyed the way the engine looks banners up (normalizeQuery strips accents).
  // The admin stores the query with accents kept, so a banner for "café" was
  // filed under "café" and looked up as "cafe" — it never showed.
  const bannerMap = new Map<string, Banner[]>();
  for (const b of banners) {
    const key = normalizeQuery(b.query);
    const list = bannerMap.get(key) ?? [];
    list.push({
      id: b.id,
      query: b.query,
      placement: b.placement === "grid" ? "grid" : "top",
      position: b.position,
      imageUrl: b.imageUrl,
      targetUrl: b.targetUrl,
      description: b.description,
      heading: b.heading,
      content: b.content,
      buttonLabel: b.buttonLabel,
      backgroundColor: b.backgroundColor,
      textColor: b.textColor,
    });
    bannerMap.set(key, list);
  }

  const settings = resolveSettings(shop?.settings);
  // Paid search tools are enforced here, where the storefront reads them, not
  // only in the admin. Otherwise a redirect created on Free (the redirects page
  // never checked the plan) went live, and a merchant who downgraded kept every
  // merchandising rule running — hidden products stayed hidden — with the admin
  // showing only a paywall. The rows are kept, so upgrading again restores them.
  const limits = limitsForPlanName(shop?.planName);

  const cfg: ShopConfig = {
    planName: shop?.planName ?? "free",
    settings,
    searchLanguage: toTsConfig(shop?.searchLanguage),
    // Reference rows: a word and its comma-separated synonyms, all interchangeable.
    synonyms: synonyms.map((s) => ({
      type: "multiway" as const,
      input: null,
      terms: [s.word, ...s.synonyms.split(",")].map((t) => t.trim()).filter(Boolean),
    })),
    redirects: limits.redirects
      ? new Map(redirects.map((r) => [normalizeQuery(r.query), r.redirect.targetUrl]))
      : new Map(),
    rules: (limits.merchandising ? rules : []).map((r) => ({
      id: r.id,
      name: r.name,
      triggerQuery: r.triggerQuery ? normalizeQuery(r.triggerQuery) : null,
      triggerCollection: r.triggerCollection,
      pinnedProductIds: r.pinnedProductIds,
      boostedProductIds: r.boostedProductIds,
      buriedProductIds: r.buriedProductIds,
      hiddenProductIds: r.hiddenProductIds,
      conditions: parseConditions(r.conditions),
      priority: r.priority,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      variant: r.variant === "a" || r.variant === "b" ? r.variant : "all",
    })),
    presets: presets.map((p) => ({ label: p.label, params: p.params })),
    // No fallback to DEFAULT_FILTERS: every shop is seeded with them when it is
    // created, so an empty list means the merchant removed every facet — and
    // the storefront must show none, not quietly bring the defaults back.
    filters: filters.map((f) => ({
          source: f.source,
          label: f.label,
          // Range is a price-only control on the storefront; a non-price facet
          // saved as "range" before that was enforced shows as a checkbox list.
          displayAs: (f.displayAs === "range" && f.source !== "price"
            ? "checkbox"
            : f.displayAs) as FilterConfigLite["displayAs"],
          position: f.position,
          enabled: f.enabled,
        })),
    collectionTitles: new Map(collections.map((c) => [c.handle, c.title])),
    swatches: parseSwatches((settings as any).swatches),
    banners: bannerMap,
    // Reference operators are "contains" and "exact".
    blacklist: blacklist.map((b) => ({ term: b.term, operator: b.operator === "exact" ? "equals" : "contains" })),
    sizeRanks: new Map(sizes.map((s) => [s.value.toLowerCase(), s.rank])),
    merges: merges.map((m) => ({ source: m.source, target: m.target, sourceValues: m.sourceValues })),
    filterGroups: groups.map((g) => ({ collections: g.collections, sources: g.sources })),
    matchRule(normalizedQuery: string, collection?: string, bucket?: string) {
      // Highest-priority rule whose trigger(s) match. A rule with no trigger at
      // all is a global rule — valid now that conditions exist, since it can
      // still target products by attribute rather than by query.
      //
      // The window and bucket checks are here rather than in the SQL `where`
      // above so that a rule which has simply not started yet stays visible to
      // the admin as "Scheduled" instead of vanishing from the list.
      const now = Date.now();
      for (const r of this.rules) {
        if (r.startsAt && r.startsAt.getTime() > now) continue;
        if (r.endsAt && r.endsAt.getTime() <= now) continue;
        // "all" serves everyone; a bucketed rule only serves its own bucket.
        if (r.variant !== "all" && r.variant !== bucket) continue;
        const qOk = !r.triggerQuery || r.triggerQuery === normalizedQuery;
        const cOk = !r.triggerCollection || r.triggerCollection === collection;
        if (!qOk || !cOk) continue;
        const hasTrigger = Boolean(r.triggerQuery || r.triggerCollection);
        if (hasTrigger || r.conditions.length) return r;
      }
      return null;
    },
  };

  return cfg;
}

export async function getShopConfig(shopId: string): Promise<ShopConfig> {
  return cache.wrap(shopId, () => loadShopConfig(shopId));
}
