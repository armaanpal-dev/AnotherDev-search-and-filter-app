// Storefront widget settings — the single source of truth, stored on Shop.settings
// (JSON). The admin Settings page writes these; the storefront reads them live via
// the /apps/anotherdev-search/config proxy endpoint. Keeping them in the app (not
// the theme editor) means merchants configure everything in one place.

export interface WidgetSettings {
  /**
   * What the app does on the storefront at all.
   *
   * The three switches below (autoAttach, searchTakeover, collectionFilters)
   * are fine-grained, but nothing said what the app was FOR. A merchant who
   * only wants collection filters had to know that two unrelated-sounding
   * toggles were the search half.
   *
   *   both     search and filters (default)
   *   search   instant search only, collection pages untouched
   *   filters  collection filters only, the theme keeps its own search
   */
  mode: "both" | "search" | "filters";
  // Behaviour
  autoAttach: boolean;          // upgrade the theme's own search box
  searchTakeover: boolean;      // hijack the theme's /search page with our results
  showRecommendations: boolean; // recommendations when the box is empty
  recentSearches: boolean;      // remember this shopper's recent searches
  typoTolerance: boolean;
  // Offer a microphone beside the search box where the browser supports it.
  // Most storefront traffic is a phone, where typing is the slowest part of the
  // journey; the Web Speech API is built in, so this costs nothing to ship.
  voiceSearch: boolean;
  semanticSearch: boolean;      // blend embedding similarity into ranking (Pro)
  showOutOfStock: boolean;
  minChars: number;
  maxSuggestions: number;
  // Where the widget takes over
  collectionFilters: boolean;   // inject filters + grid on collection pages
  /**
   * Who draws the product cards on a collection page.
   *
   * These are not interchangeable, and the trade-off is forced on us by
   * Shopify: theme cards are re-rendered through the Section Rendering API,
   * which can only be filtered by Shopify’s native filter params, and those
   * are ignored unless the merchant enabled the matching filter under Search
   * & Discovery. Our own grid is filtered by our index, so every facet works
   * — but the cards are ours, not the theme’s.
   *
   *   auto   theme cards when every configured facet is natively supported,
   *          our grid when one is not, so filters always work (default)
   *   theme  always the theme’s cards; facets Shopify cannot apply are
   *          dropped rather than shown broken
   *   app    always our grid, so every facet works regardless of the theme
   */
  productCards: "auto" | "theme" | "app";
  /**
   * Override the column count of the THEME’s own collection grid.
   *
   * Off by default and off means untouched: a merchant who has not asked for
   * this keeps whatever their theme does, including any responsive steps the
   * theme defines between our two breakpoints. Turning it on replaces that
   * with exactly two numbers, which is a real trade — hence the switch
   * rather than a silent default.
   */
  /**
   * Override the width of the collection filters + grid area.
   *
   * Off means the app sits inside whatever container the theme already uses,
   * which is right for most stores. On lets a merchant widen or narrow it and
   * set the breathing room at the edges independently of the theme.
   */
  collectionWidthEnabled: boolean;
  collectionMaxWidth: number;    // px
  collectionSidePadding: number; // px
  collectionColumnsEnabled: boolean;
  collectionColumns: number;        // desktop
  collectionColumnsMobile: number;  // below 750px

  /* ---- Product card appearance -------------------------------------------
   * Only reaches the page when this app draws the cards (productCards "app",
   * or "auto" falling back to our grid). Under "theme" none of it applies,
   * because the cards are not ours to style.
   *
   * Cards deliberately inherit the storefront font family, so these settings
   * cover the things inheritance cannot give us: proportions, chrome, and the
   * two text roles a product card actually has. */
  cardRatio: "square" | "portrait" | "landscape" | "wide" | "natural";
  /**
   * Fixed height in px for the image area, which is what actually decides
   * how tall a card is. 0 means "follow cardRatio instead" — the two are
   * alternatives, not a pair, so a height overrides the shape.
   */
  cardImageHeight: number;
  cardImageFit: "cover" | "contain";
  cardRadius: number;           // px, corners on image and card
  cardBorder: "none" | "line" | "shadow";
  cardBg: string;
  cardPadding: number;          // px of inset when the card has chrome
  cardGap: number;              // px between cards in the grid
  cardAlign: "left" | "center";
  cardHover: "none" | "zoom" | "lift";
  cardTitleSize: number;
  cardTitleWeight: string;
  cardTitleColor: string;
  cardTitleLines: number;       // clamp, so rows stay aligned
  cardPriceSize: number;
  cardPriceWeight: string;
  cardPriceColor: string;
  cardButtonLabel: string;
  cardButtonBg: string;
  cardButtonText: string;
  cardButtonRadius: number;
  cardButtonFullWidth: boolean;
  // How the facet UI is presented on results and collection pages.
  //   sidebar  column beside the grid, drawer on mobile (default)
  //   topbar   one horizontal row above the grid
  //   drawer   always behind a Filters button, at every width
  //   inline   always open, stacked above the grid
  filterLayout: "sidebar" | "topbar" | "drawer" | "inline";
  // Filter button appearance.
  filterButtonShape: "pill" | "rounded" | "square";
  filterButtonBg: string;
  filterButtonText: string;
  filterActiveBg: string;
  filterActiveText: string;
  /** Heading colour while the pointer is over a filter. */
  filterHoverText: string;
  filterHoverBg: string;
  showFacetCounts: boolean;
  // Layout / look
  panelStyle: "dropdown" | "spotlight";
  layout: "rich" | "list";      // two-pane hover preview vs simple list
  previewSide: "left" | "right";
  resultsPerPage: number;
  gridColumns: number;           // cards per row on desktop
  gridColumnsMobile: number;    // cards per row below 750px
  showVendor: boolean;
  quickAdd: boolean;            // add-to-cart straight from the results grid
  /**
   * What the button on a result card does.
   *   quick_add   add the product straight to the cart (single-variant products)
   *   quick_view  open a Quick View: variant picker, quantity, add to cart
   *   none        no button; the card links to the product
   * Shops saved before this existed derive it from `quickAdd`, so nothing
   * changes for them until the merchant picks something. `quickAdd` is kept in
   * step with it for the storefront code that still reads it.
   */
  cardAction: "quick_add" | "quick_view" | "none";
  /** Whose Quick View opens: the app's, or the theme's where it is supported (Dawn, Prestige 10.11). */
  quickViewSource: "app" | "theme";
  /** Products shown first when the search box is focused but empty (Shopify ids). */
  emptySearchProductIds: string[];
  /** Show prices/availability for the shopper's country (Shopify Markets). */
  marketPricing: boolean;
  /** Hide products that cannot be bought in the shopper's country. */
  countryAvailability: boolean;
  // ---- Filter display (ported from the source app's filter settings) ----
  filterSidebarWidth: number;   // px, sidebar layout
  filterDrawerWidth: number;    // px, drawer / mobile off-canvas
  priceFilterStyle: "both" | "slider" | "inputs";
  /** Show a facet even when it has a single value. */
  showSingleValueFacets: boolean;
  /** Scroll back to the top of the results when a filter changes. */
  scrollOnFilter: boolean;
  /** Fixed number of values per row in list/swatch facets; 0 = one per line. */
  facetColumns: number;
  /**
   * When an option filter (Size M) is selected, only match products whose
   * matching variant is in stock, not products that merely have the option.
   */
  variantAvailabilityFilter: boolean;
  // ---- Customization ----
  /** Merchant CSS appended to the storefront (bounded, cannot close the tag). */
  customCss: string;
  /** Merchant JavaScript run after the widget loads. */
  customJs: string;
  // ---- Integrations ----
  /** Wishlist Growth heart button on result cards. */
  wishlistGrowth: boolean;
  // Appearance
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  highlightColor: string;
  fontSize: number;
  fontWeight: string;
  // option value -> CSS colour or image URL, e.g. { "royal blue": "#4169e1" }
  swatches: Record<string, string>;
}

export const DEFAULT_SETTINGS: WidgetSettings = {
  mode: "both",
  autoAttach: true,
  searchTakeover: true,
  showRecommendations: true,
  recentSearches: true,
  typoTolerance: true,
  voiceSearch: true,
  semanticSearch: false,
  showOutOfStock: false,
  minChars: 2,
  maxSuggestions: 8,
  collectionFilters: true,
  productCards: "auto",
  collectionWidthEnabled: false,
  collectionMaxWidth: 1400,
  collectionSidePadding: 24,
  collectionColumnsEnabled: false,
  collectionColumns: 4,
  collectionColumnsMobile: 2,
  cardRatio: "square",
  cardImageHeight: 0,
  cardImageFit: "cover",
  cardRadius: 8,
  cardBorder: "none",
  cardBg: "transparent",
  cardPadding: 0,
  cardGap: 20,
  cardAlign: "left",
  cardHover: "none",
  cardTitleSize: 14,
  cardTitleWeight: "500",
  cardTitleColor: "#1a1a1a",
  cardTitleLines: 2,
  cardPriceSize: 14,
  cardPriceWeight: "600",
  cardPriceColor: "#1a1a1a",
  cardButtonLabel: "Add to cart",
  cardButtonBg: "#111111",
  cardButtonText: "#ffffff",
  cardButtonRadius: 8,
  cardButtonFullWidth: true,
  filterLayout: "sidebar",
  filterButtonShape: "pill",
  filterButtonBg: "transparent",
  filterButtonText: "#1a1a1a",
  filterActiveBg: "#111111",
  filterActiveText: "#ffffff",
  filterHoverText: "#1a1a1a",
  filterHoverBg: "transparent",
  showFacetCounts: true,
  panelStyle: "spotlight",
  layout: "rich",
  previewSide: "left",
  resultsPerPage: 24,
  gridColumns: 4,
  gridColumnsMobile: 2,
  showVendor: false,
  quickAdd: false,
  cardAction: "none",
  quickViewSource: "app",
  emptySearchProductIds: [],
  marketPricing: false,
  countryAvailability: false,
  filterSidebarWidth: 240,
  filterDrawerWidth: 340,
  priceFilterStyle: "both",
  showSingleValueFacets: true,
  scrollOnFilter: false,
  facetColumns: 0,
  variantAvailabilityFilter: false,
  customCss: "",
  customJs: "",
  wishlistGrowth: false,
  accentColor: "#111111",
  backgroundColor: "#ffffff",
  textColor: "#1a1a1a",
  highlightColor: "#4f46e5",
  fontSize: 14,
  fontWeight: "400",
  swatches: {},
};

/** Merge stored (partial) settings over defaults, coercing types safely. */
export function resolveSettings(stored: unknown): WidgetSettings {
  const s = (stored ?? {}) as Partial<WidgetSettings>;
  return {
    mode: oneOf(s.mode, ["both", "search", "filters"], DEFAULT_SETTINGS.mode),
    autoAttach: bool(s.autoAttach, DEFAULT_SETTINGS.autoAttach),
    searchTakeover: bool(s.searchTakeover, DEFAULT_SETTINGS.searchTakeover),
    showRecommendations: bool(s.showRecommendations, DEFAULT_SETTINGS.showRecommendations),
    recentSearches: bool(s.recentSearches, DEFAULT_SETTINGS.recentSearches),
    typoTolerance: bool(s.typoTolerance, DEFAULT_SETTINGS.typoTolerance),
    voiceSearch: bool(s.voiceSearch, DEFAULT_SETTINGS.voiceSearch),
    semanticSearch: bool(s.semanticSearch, DEFAULT_SETTINGS.semanticSearch),
    showOutOfStock: bool(s.showOutOfStock, DEFAULT_SETTINGS.showOutOfStock),
    minChars: num(s.minChars, DEFAULT_SETTINGS.minChars, 1, 4),
    maxSuggestions: num(s.maxSuggestions, DEFAULT_SETTINGS.maxSuggestions, 3, 12),
    collectionFilters: bool(s.collectionFilters, DEFAULT_SETTINGS.collectionFilters),
    productCards: oneOf(s.productCards, ["auto", "theme", "app"], DEFAULT_SETTINGS.productCards),
    collectionWidthEnabled: bool(s.collectionWidthEnabled, DEFAULT_SETTINGS.collectionWidthEnabled),
    collectionMaxWidth: num(s.collectionMaxWidth, DEFAULT_SETTINGS.collectionMaxWidth, 600, 2400),
    collectionSidePadding: num(s.collectionSidePadding, DEFAULT_SETTINGS.collectionSidePadding, 0, 120),
    collectionColumnsEnabled: bool(s.collectionColumnsEnabled, DEFAULT_SETTINGS.collectionColumnsEnabled),
    collectionColumns: num(s.collectionColumns, DEFAULT_SETTINGS.collectionColumns, 1, 6),
    collectionColumnsMobile: num(s.collectionColumnsMobile, DEFAULT_SETTINGS.collectionColumnsMobile, 1, 4),
    cardRatio: oneOf(s.cardRatio, ["square", "portrait", "landscape", "wide", "natural"], DEFAULT_SETTINGS.cardRatio),
    cardImageHeight: num(s.cardImageHeight, DEFAULT_SETTINGS.cardImageHeight, 0, 600),
    cardImageFit: oneOf(s.cardImageFit, ["cover", "contain"], DEFAULT_SETTINGS.cardImageFit),
    cardRadius: num(s.cardRadius, DEFAULT_SETTINGS.cardRadius, 0, 32),
    cardBorder: oneOf(s.cardBorder, ["none", "line", "shadow"], DEFAULT_SETTINGS.cardBorder),
    cardBg: color(s.cardBg, DEFAULT_SETTINGS.cardBg),
    cardPadding: num(s.cardPadding, DEFAULT_SETTINGS.cardPadding, 0, 24),
    cardGap: num(s.cardGap, DEFAULT_SETTINGS.cardGap, 4, 48),
    cardAlign: oneOf(s.cardAlign, ["left", "center"], DEFAULT_SETTINGS.cardAlign),
    cardHover: oneOf(s.cardHover, ["none", "zoom", "lift"], DEFAULT_SETTINGS.cardHover),
    cardTitleSize: num(s.cardTitleSize, DEFAULT_SETTINGS.cardTitleSize, 11, 24),
    cardTitleWeight: oneOf(String(s.cardTitleWeight), WEIGHTS, DEFAULT_SETTINGS.cardTitleWeight),
    cardTitleColor: color(s.cardTitleColor, DEFAULT_SETTINGS.cardTitleColor),
    cardTitleLines: num(s.cardTitleLines, DEFAULT_SETTINGS.cardTitleLines, 1, 4),
    cardPriceSize: num(s.cardPriceSize, DEFAULT_SETTINGS.cardPriceSize, 11, 24),
    cardPriceWeight: oneOf(String(s.cardPriceWeight), WEIGHTS, DEFAULT_SETTINGS.cardPriceWeight),
    cardPriceColor: color(s.cardPriceColor, DEFAULT_SETTINGS.cardPriceColor),
    cardButtonLabel: label(s.cardButtonLabel, DEFAULT_SETTINGS.cardButtonLabel),
    cardButtonBg: color(s.cardButtonBg, DEFAULT_SETTINGS.cardButtonBg),
    cardButtonText: color(s.cardButtonText, DEFAULT_SETTINGS.cardButtonText),
    cardButtonRadius: num(s.cardButtonRadius, DEFAULT_SETTINGS.cardButtonRadius, 0, 32),
    cardButtonFullWidth: bool(s.cardButtonFullWidth, DEFAULT_SETTINGS.cardButtonFullWidth),
    filterButtonShape: oneOf(s.filterButtonShape, ["pill", "rounded", "square"], DEFAULT_SETTINGS.filterButtonShape),
    filterButtonBg: color(s.filterButtonBg, DEFAULT_SETTINGS.filterButtonBg),
    filterButtonText: color(s.filterButtonText, DEFAULT_SETTINGS.filterButtonText),
    filterActiveBg: color(s.filterActiveBg, DEFAULT_SETTINGS.filterActiveBg),
    filterActiveText: color(s.filterActiveText, DEFAULT_SETTINGS.filterActiveText),
    filterHoverText: color(s.filterHoverText, DEFAULT_SETTINGS.filterHoverText),
    filterHoverBg: color(s.filterHoverBg, DEFAULT_SETTINGS.filterHoverBg),
    showFacetCounts: bool(s.showFacetCounts, DEFAULT_SETTINGS.showFacetCounts),
    filterLayout: oneOf(
      s.filterLayout,
      ["sidebar", "topbar", "drawer", "inline"],
      DEFAULT_SETTINGS.filterLayout,
    ),
    panelStyle: oneOf(s.panelStyle, ["spotlight", "dropdown"], DEFAULT_SETTINGS.panelStyle),
    layout: oneOf(s.layout, ["rich", "list"], DEFAULT_SETTINGS.layout),
    previewSide: oneOf(s.previewSide, ["left", "right"], DEFAULT_SETTINGS.previewSide),
    resultsPerPage: num(s.resultsPerPage, DEFAULT_SETTINGS.resultsPerPage, 12, 48),
    gridColumns: num(s.gridColumns, DEFAULT_SETTINGS.gridColumns, 2, 5),
    gridColumnsMobile: num(s.gridColumnsMobile, DEFAULT_SETTINGS.gridColumnsMobile, 1, 4),
    showVendor: bool(s.showVendor, DEFAULT_SETTINGS.showVendor),
    ...cardActionFields(s),
    quickViewSource: oneOf(s.quickViewSource, ["app", "theme"], DEFAULT_SETTINGS.quickViewSource),
    emptySearchProductIds: idList(s.emptySearchProductIds, 24),
    marketPricing: bool(s.marketPricing, DEFAULT_SETTINGS.marketPricing),
    countryAvailability: bool(s.countryAvailability, DEFAULT_SETTINGS.countryAvailability),
    filterSidebarWidth: num(s.filterSidebarWidth, DEFAULT_SETTINGS.filterSidebarWidth, 160, 420),
    filterDrawerWidth: num(s.filterDrawerWidth, DEFAULT_SETTINGS.filterDrawerWidth, 260, 560),
    priceFilterStyle: oneOf(s.priceFilterStyle, ["both", "slider", "inputs"], DEFAULT_SETTINGS.priceFilterStyle),
    showSingleValueFacets: bool(s.showSingleValueFacets, DEFAULT_SETTINGS.showSingleValueFacets),
    scrollOnFilter: bool(s.scrollOnFilter, DEFAULT_SETTINGS.scrollOnFilter),
    facetColumns: num(s.facetColumns, DEFAULT_SETTINGS.facetColumns, 0, 6),
    variantAvailabilityFilter: bool(s.variantAvailabilityFilter, DEFAULT_SETTINGS.variantAvailabilityFilter),
    customCss: code(s.customCss, 20000).replace(/<\/?style/gi, ""),
    customJs: code(s.customJs, 20000).replace(/<\/script/gi, ""),
    // The Wishlist Growth integration was removed from the admin (Dec 2026), so
    // nothing can switch it off any more. A value stored before that must not
    // keep the heart button on the storefront: always off.
    wishlistGrowth: false,
    accentColor: color(s.accentColor, DEFAULT_SETTINGS.accentColor),
    backgroundColor: color(s.backgroundColor, DEFAULT_SETTINGS.backgroundColor),
    textColor: color(s.textColor, DEFAULT_SETTINGS.textColor),
    highlightColor: color(s.highlightColor, DEFAULT_SETTINGS.highlightColor),
    fontSize: num(s.fontSize, DEFAULT_SETTINGS.fontSize, 12, 22),
    fontWeight: oneOf(String(s.fontWeight), WEIGHTS, DEFAULT_SETTINGS.fontWeight),
    swatches: swatchMap(s.swatches),
  };
}

/**
 * Apply a partial update on top of what is already stored.
 *
 * The Settings form only renders a subset of these fields. Rebuilding the whole
 * object from the form alone silently reset every setting the form does not
 * include (resultsPerPage, gridColumns, showVendor, recentSearches,
 * collectionFilters) back to its default on every save.
 */
export function mergeSettings(
  stored: unknown,
  patch: Partial<Record<keyof WidgetSettings, unknown>>,
): WidgetSettings {
  const current = resolveSettings(stored);
  const defined: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined && value !== null) defined[key] = value;
  }
  return resolveSettings({ ...current, ...defined });
}

function cardActionFields(s: Partial<WidgetSettings>) {
  const legacy = bool(s.quickAdd, DEFAULT_SETTINGS.quickAdd) ? "quick_add" : "none";
  const cardAction = oneOf(s.cardAction, ["quick_add", "quick_view", "none"], legacy);
  return { cardAction, quickAdd: cardAction === "quick_add" };
}

/** Numeric Shopify ids only, de-duplicated and bounded. */
function idList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => String(x).trim()).filter((x) => /^\d{1,20}$/.test(x)))].slice(0, max);
}

/** Merchant-authored code: a string, bounded in size. */
const code = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export const WEIGHTS = ["300", "400", "500", "600", "700"] as const;

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const num = (v: unknown, d: number, min: number, max: number) => {
  const n = typeof v === "number" ? v : parseInt(String(v), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], d: T): T =>
  allowed.includes(v as T) ? (v as T) : d;

/**
 * Colours are injected straight into a CSS custom property on the storefront, so
 * only accept shapes that cannot escape the declaration. Anything else falls back
 * to the default rather than becoming a style-injection vector.
 */
const COLOR_RE =
  /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\)|[a-z]{3,20})$/i;
const color = (v: unknown, d: string) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s && COLOR_RE.test(s) ? s : d;
};

/**
 * A short piece of merchant text that ends up as the label on a storefront
 * button. Angle brackets are stripped and the length is bounded before it ever
 * reaches the page, so a label can never carry markup into the DOM even if the
 * render path forgets to escape it.
 */
const label = (v: unknown, d: string) => {
  const t = typeof v === "string" ? v.replace(/[<>]/g, "").trim().slice(0, 24) : "";
  return t || d;
};

/** Merchant-defined swatches: option value -> colour or image URL. */
function swatchMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object") return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(v as Record<string, unknown>)) {
    if (count >= 300) break;
    if (typeof value !== "string") continue;
    const k = key.trim().toLowerCase();
    const val = value.trim();
    if (!k || !val) continue;
    // Either a safe colour token or an https image URL — nothing else reaches CSS.
    const ok = COLOR_RE.test(val) || /^https:\/\/[^\s'"()]+$/i.test(val);
    if (!ok) continue;
    out[k] = val;
    count++;
  }
  return out;
}
