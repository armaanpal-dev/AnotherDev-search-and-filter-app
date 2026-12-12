/* Cloud Search AI — storefront runtime.
   Zero dependencies. Behaviours auto-detected from the DOM:
     [data-adsf-searchbar]    -> instant autocomplete dropdown
     [data-adsf-results-app]  -> faceted results grid with URL-synced state
     [data-adsf-recommend]    -> recommendation rail
   Plus, from the app embed: auto-attach to the theme's own search box, takeover
   of the theme's /search page, and filters on collection pages.
*/
(function () {
  "use strict";

  // Load exactly once.
  //
  // Every block emits its own <script src> tag, so a merchant running the app
  // embed AND placing a search bar gets this file executed twice: two dropdowns
  // fighting over the same input, two `document` click handlers, two requests
  // per keystroke, and — worst — two `track` beacons per click, which silently
  // doubled every product's popularity score. The browser fetches the file once
  // and runs it per tag, so the guard has to be here rather than in the Liquid.
  if (window.__adsfLoaded) return;
  window.__adsfLoaded = true;

  // --- money -------------------------------------------------------------
  // Prices are indexed in the SHOP's currency. A shopper in another market sees
  // a converted, differently formatted price, so rendering the raw number with
  // the browser's locale showed the wrong amount in the wrong format. Shopify
  // publishes both pieces on the page; use them.
  function shopifyGlobal() {
    return (typeof window !== "undefined" && window.Shopify) || {};
  }
  function currencyRate() {
    var c = shopifyGlobal().currency || {};
    var r = parseFloat(c.rate);
    return isFinite(r) && r > 0 ? r : 1;
  }
  function activeCurrency(fallback) {
    var c = shopifyGlobal().currency || {};
    return c.active || fallback || "USD";
  }

  function withDelimiters(num, precision, thousands, decimal) {
    if (!isFinite(num)) num = 0;
    var fixed = Math.abs(num).toFixed(precision);
    var parts = fixed.split(".");
    var whole = parts[0].replace(/(\d)(?=(\d\d\d)+$)/g, "$1" + thousands);
    var frac = parts[1] ? decimal + parts[1] : "";
    return (num < 0 ? "-" : "") + whole + frac;
  }

  // Shopify money_format placeholders, e.g. "${{amount}}" or "{{amount_with_comma_separator}} €".
  var MONEY_PATTERNS = {
    amount: [2, ",", "."],
    amount_no_decimals: [0, ",", "."],
    amount_with_comma_separator: [2, ".", ","],
    amount_no_decimals_with_comma_separator: [0, ".", ","],
    amount_with_period_and_space_separator: [2, " ", "."],
    amount_with_space_separator: [2, " ", ","],
    amount_no_decimals_with_space_separator: [0, " ", ","],
    amount_with_apostrophe_separator: [2, "'", "."],
  };

  // `local` = the amount is already in the shopper's currency (it came from
  // Shopify's own /products/<handle>.js), so the conversion rate must not be
  // applied a second time.
  function formatMoney(amount, cfg, currencyCode, local) {
    var value = Number(amount) * (local ? 1 : currencyRate());
    var format = cfg && cfg.moneyFormat;
    if (format && /\{\{\s*\w+\s*\}\}/.test(format)) {
      return format.replace(/\{\{\s*(\w+)\s*\}\}/g, function (_, name) {
        var spec = MONEY_PATTERNS[name] || MONEY_PATTERNS.amount;
        return withDelimiters(value, spec[0], spec[1], spec[2]);
      });
    }
    // No money_format available (e.g. the results page rendered standalone):
    // fall back to Intl with the shopper's ACTIVE currency, not the shop's.
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: activeCurrency(currencyCode),
      }).format(value);
    } catch (e) {
      return (activeCurrency(currencyCode) || "") + " " + value.toFixed(2);
    }
  }

  // --- tiny helpers -------------------------------------------------------
  var el = function (tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var debounce = function (fn, ms) {
    var t;
    return function () {
      var a = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, a); }, ms);
    };
  };
  function rafThrottle(fn) {
    var queued = false;
    return function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; fn(); });
    };
  }

  /**
   * Anonymous shopper session id, used only to join a click or add-to-cart back
   * to the search that produced it. Kept in localStorage rather than a cookie so
   * it is never sent to the server on unrelated requests.
   */
  var sessionToken = (function () {
    var k = "adsf_st";
    var v = "";
    try {
      v = localStorage.getItem(k) || "";
    } catch (e) {
      // Private browsing or storage disabled.
    }
    if (!v) {
      // Fall back to the cookie, so a shopper who cleared localStorage but not
      // cookies keeps the same id — and so the two never disagree.
      v = readCookie(k);
    }
    if (!v) {
      v = Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    try {
      localStorage.setItem(k, v);
    } catch (e) {
      // Nothing to do; the cookie below still carries it.
    }
    // Also a first-party cookie, and this is not redundant.
    //
    // The Web Pixel that attributes completed orders runs in Shopify's sandbox
    // on a DIFFERENT origin, so it cannot see this page's localStorage at all.
    // A cookie on the shop's own domain is the only thing both halves can read,
    // which is what lets a purchase find the search that caused it.
    writeCookie(k, v);
    return v;
  })();

  function readCookie(name) {
    try {
      var m = new RegExp("(?:^|;\\s*)" + name + "=([^;]+)").exec(document.cookie || "");
      return m ? decodeURIComponent(m[1]) : "";
    } catch (e) {
      return "";
    }
  }

  function writeCookie(name, value) {
    try {
      // Lax, not None: this is only ever read first-party, and Lax survives the
      // top-level navigation into checkout, which is exactly when it is needed.
      document.cookie =
        name + "=" + encodeURIComponent(value) +
        ";path=/;max-age=31536000;SameSite=Lax" +
        (location.protocol === "https:" ? ";Secure" : "");
    } catch (e) {
      // Cookies blocked — attribution degrades, nothing else does.
    }
  }

  /**
   * Products this shopper has looked at, newest first.
   *
   * Local only, capped, and never sent anywhere except as the input to a
   * recommendation request — so there is no profile stored on the server and
   * nothing to reconcile when a shopper clears their browser.
   */
  var VIEWED_KEY = "adsf_viewed";
  function recentlyViewed() {
    try {
      var list = JSON.parse(localStorage.getItem(VIEWED_KEY) || "[]");
      return Array.isArray(list) ? list.filter(function (v) { return /^\d+$/.test(String(v)); }) : [];
    } catch (e) {
      return [];
    }
  }
  function rememberViewed(productId) {
    var id = String(productId || "").trim();
    if (!/^\d+$/.test(id)) return;
    try {
      var list = recentlyViewed().filter(function (v) { return String(v) !== id; });
      list.unshift(id);
      localStorage.setItem(VIEWED_KEY, JSON.stringify(list.slice(0, 20)));
    } catch (e) {
      // Storage disabled — the rail falls back to best sellers server-side.
    }
  }

  // Recent searches, per shopper, local only.
  var RECENT_KEY = "adsf_recent";
  /** Drop one term from this shopper’s recent list. */
  function forgetRecent(term) {
    try {
      var list = recentSearches().filter(function (t) { return t !== term; });
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch (e) {
      // Private mode: nothing was stored, so nothing to forget.
    }
  }

  /* Trending is the shop’s data, not the shopper’s, so there is nothing to
     delete — but a shopper who does not want it should not have to keep
     looking at it. Hiding it is per-browser and reversible by clearing site
     data, exactly like the recent list. */
  var HIDE_TRENDING_KEY = "adsf_hide_trending";
  function trendingHidden() {
    try { return localStorage.getItem(HIDE_TRENDING_KEY) === "1"; }
    catch (e) { return false; }
  }
  function hideTrending() {
    try {
      localStorage.setItem(HIDE_TRENDING_KEY, "1");
    } catch (e) {
      // Private mode: the panel still closes, it just reappears next visit.
    }
  }

  function recentSearches() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); }
    catch (e) { return []; }
  }
  function rememberSearch(term) {
    if (!term) return;
    try {
      var list = recentSearches().filter(function (t) { return t !== term; });
      list.unshift(term);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
    } catch (e) {
      // Private browsing or storage disabled — recent searches are a convenience.
    }
  }

  function priceRange(p, cfg) {
    if (p.priceMin === p.priceMax) return formatMoney(p.priceMin, cfg, p.currencyCode);
    return (
      formatMoney(p.priceMin, cfg, p.currencyCode) +
      " – " +
      formatMoney(p.priceMax, cfg, p.currencyCode)
    );
  }

  function track(proxy, type, query, productId) {
    try {
      var body = JSON.stringify({ type: type, query: query, productId: productId, st: sessionToken });
      if (navigator.sendBeacon) {
        navigator.sendBeacon(proxy + "/track", new Blob([body], { type: "application/json" }));
      } else {
        fetch(proxy + "/track", { method: "POST", body: body, headers: { "Content-Type": "application/json" }, keepalive: true });
      }
    } catch (e) {
      // Analytics must never break the storefront.
    }
  }

  function escapeRegex(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  // Monotonic id source for facet checkboxes. Deriving an id from the value
  // collided whenever two values normalised the same ("Red" / "Red!"), which
  // pointed a <label> at the wrong box.
  var facetUid = 0;

  // Bold the matched query words inside a label (like the reference apps).
  function highlight(text, term) {
    var safe = esc(text);
    var words = String(term || "").trim().split(/\s+/).filter(Boolean).map(escapeRegex);
    if (!words.length) return safe;
    try {
      return safe.replace(new RegExp("(" + words.join("|") + ")", "gi"), '<mark class="adsf-hl">$1</mark>');
    } catch (e) { return safe; }
  }

  /**
   * A fetch wrapper that guarantees the LAST request wins.
   *
   * Type-ahead fires a request per keystroke; without this, a slow response for
   * "sh" could land after the fast one for "shirt" and repaint the panel with
   * results for a query the shopper has already moved past.
   */
  function makeSequencer() {
    var seq = 0;
    var controller = null;
    return function (url, options) {
      var mine = ++seq;
      if (controller) controller.abort();
      controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      var opts = Object.assign({ headers: { Accept: "application/json" } }, options || {});
      if (controller) opts.signal = controller.signal;
      return fetch(url, opts)
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (mine !== seq) return null; // superseded
          return data;
        });
    };
  }

  var DEFAULT_SWATCHES = {
    red: "#d33", blue: "#26c", green: "#2a2", black: "#111", white: "#fff",
    yellow: "#ee0", pink: "#e79", purple: "#849", orange: "#e83", grey: "#999",
    gray: "#999", brown: "#853", navy: "#123", beige: "#e8dcc0", gold: "#ca0",
    silver: "#bbb", cream: "#fffdd0", tan: "#d2b48c", olive: "#808000",
    teal: "#008080", maroon: "#800000", charcoal: "#36454f", khaki: "#c3b091",
  };

  /**
   * Resolve a swatch for an option value. The merchant's own map wins, then a
   * built-in list of common colour names, then grey. Values can be a colour or
   * an image URL — real catalogs have "camo" and "floral" as well as "red".
   */
  function swatchStyle(value, facetValue, cfg) {
    var custom = facetValue && facetValue.swatch;
    var map = (cfg && cfg.swatches) || {};
    var resolved = custom || map[String(value).toLowerCase()] ||
      DEFAULT_SWATCHES[String(value).toLowerCase()] || "#ccc";
    if (/^https:\/\//i.test(resolved)) {
      return "background-image:url(" + esc(resolved) + ");background-size:cover";
    }
    return "background:" + esc(resolved);
  }

  // =======================================================================
  //  Shared dropdown renderer (search-bar block AND app-embed auto-attach)
  // =======================================================================
  function populateDropdown(dropdown, data, term, cfg) {
    dropdown.innerHTML = "";
    var items = [];
    // Empty query -> recommendation mode. A photo search also carries no term,
    // but it is a RESULT, not an idle panel, so it must not be labelled
    // "Popular products" or padded with this shopper's recent searches.
    var isVisual = !!data.visual;
    var isEmpty = !term && !isVisual;
    var hasProducts = data.products && data.products.length;
    var hasColl = data.collections && data.collections.length;
    var hasPages = data.pages && data.pages.length;
    var recent = isEmpty && cfg.recentSearches !== false ? recentSearches() : [];
    var suggestions = (data.suggestions || []).slice();
    // A shopper who dismissed trending should not see it again next time.
    // AFTER the declaration above, not before it: `var` hoists, so assigning
    // here first and declaring second silently threw the assignment away.
    if (isEmpty && trendingHidden()) suggestions = [];
    var hasSugg = suggestions.length || recent.length;

    if (!hasProducts && !hasColl && !hasPages && !hasSugg) {
      dropdown.classList.remove("adsf-dropdown--rich");
      dropdown.appendChild(el("div", "adsf-dropdown__empty",
        isVisual
          ? "Nothing in the catalog looks like that photo"
          : isEmpty
            ? "Start typing to search"
            : "No matches for “" + esc(term) + "”"));
      return items;
    }

    var useRich = (cfg.layout || "rich") !== "list";
    dropdown.classList.toggle("adsf-dropdown--rich", useRich);
    dropdown.classList.toggle("adsf-dropdown--preview-right", useRich && cfg.previewSide === "right");
    var preview = useRich ? el("div", "adsf-dropdown__preview") : null;
    var list = useRich ? el("div", "adsf-dropdown__list") : dropdown;

    function setPreview(p) {
      if (!preview) return;
      if (!p) { preview.innerHTML = ""; return; }
      preview.innerHTML =
        (p.imageUrl
          ? '<img class="adsf-preview__img" src="' + esc(p.imageUrl) + '" alt="">'
          : '<div class="adsf-preview__noimg"></div>') +
        '<div class="adsf-preview__title">' + esc(p.title) + "</div>" +
        '<div class="adsf-preview__price">' + esc(priceRange(p, cfg)) + "</div>" +
        (p.description ? '<div class="adsf-preview__desc">' + esc(p.description) + "</div>" : "") +
        '<a class="adsf-preview__link" href="/products/' + esc(p.handle) + '">See details</a>';
    }

    /** The small × that removes a row or a whole section. */
    function dismissButton(label, onDismiss) {
      var x = el("button", "adsf-dropdown__remove");
      x.type = "button";
      x.setAttribute("aria-label", label);
      x.innerHTML = "&times;";
      // mousedown, not click: the input’s blur handler closes the panel
      // before a click would ever land. preventDefault keeps focus where
      // it is so the dropdown stays open while the shopper prunes.
      x.addEventListener("mousedown", function (e) {
        e.preventDefault();
        e.stopPropagation();
        onDismiss();
      });
      return x;
    }

    function section(label, onDismiss) {
      var wrap = el("div", "adsf-dropdown__section");
      var head = el("div", "adsf-dropdown__label", esc(label));
      if (onDismiss) {
        head.classList.add("adsf-dropdown__label--dismissable");
        head.appendChild(
          dismissButton("Hide " + label, function () {
            onDismiss();
            wrap.remove();
          }),
        );
      }
      wrap.appendChild(head);
      list.appendChild(wrap);
      return wrap;
    }

    // Each focusable row is an ARIA option so a screen reader announces it as
    // part of the combobox rather than as loose links after the input.
    // `wrapper`, when given, is what gets appended, while `node` stays the
    // thing keyboard navigation moves between. A row with a remove button
    // needs both: a button inside an <a> is invalid, so the two are
    // siblings in a wrapper and only the anchor is the option.
    function addOption(container, node, wrapper) {
      node.setAttribute("role", "option");
      node.id = "adsf-opt-" + items.length;
      node.setAttribute("aria-selected", "false");
      container.appendChild(wrapper || node);
      items.push(node);
      return node;
    }

    if (recent.length) {
      var rg = section("Recent searches");
      recent.forEach(function (s) {
        var a = el("a", "adsf-dropdown__suggestion");
        a.href = cfg.resultsUrl + "?q=" + encodeURIComponent(s);
        a.innerHTML = '<svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="2"/><path d="M10 6v4l3 2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>' + esc(s) + "</span>";
        var row = el("div", "adsf-dropdown__row");
        row.appendChild(a);
        row.appendChild(
          dismissButton("Remove " + s + " from recent searches", function () {
            forgetRecent(s);
            row.remove();
            // An empty heading left behind reads as a bug.
            if (!rg.querySelector(".adsf-dropdown__row")) rg.remove();
          }),
        );
        addOption(rg, a, row);
      });
    }

    if (suggestions.length) {
      // Only the trending list is dismissable: "Suggestions" are a response
      // to what the shopper just typed, not a standing list.
      var sg = isEmpty
        ? section("Trending searches", hideTrending)
        : section("Suggestions");
      suggestions.forEach(function (s) {
        var a = el("a", "adsf-dropdown__suggestion");
        a.href = cfg.resultsUrl + "?q=" + encodeURIComponent(s);
        a.innerHTML = '<svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="2"/><path d="m14 14 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>' + highlight(s, term) + "</span>";
        addOption(sg, a);
      });
    }

    if (hasProducts) {
      var pg = section(isVisual ? "Closest matches" : isEmpty ? "Popular products" : "Products");
      data.products.forEach(function (p) {
        var a = el("a", "adsf-dropdown__product");
        a.href = "/products/" + encodeURIComponent(p.handle);
        a.addEventListener("mousedown", function () { track(cfg.proxy, "click", term, p.productId); });
        a.addEventListener("mouseenter", function () {
          setPreview(p);
          Array.prototype.forEach.call(pg.querySelectorAll(".adsf-dropdown__product"), function (n) { n.classList.remove("is-preview"); });
          a.classList.add("is-preview");
        });
        a.innerHTML =
          (p.imageUrl ? '<img src="' + esc(p.imageUrl) + '" alt="" loading="lazy">' : '<span class="adsf-dropdown__noimg"></span>') +
          '<span class="adsf-dropdown__pinfo"><span class="adsf-dropdown__ptitle">' + highlight(p.title, term) + "</span>" +
          (cfg.showVendor && p.vendor ? '<span class="adsf-dropdown__pvendor">' + esc(p.vendor) + "</span>" : "") +
          '<span class="adsf-dropdown__pprice">' + esc(priceRange(p, cfg)) + "</span></span>";
        addOption(pg, a);
      });
    }

    if (hasColl) {
      var cg = section(isEmpty ? "Popular choices" : "Collections");
      data.collections.forEach(function (c) {
        var a = el("a", "adsf-dropdown__collection");
        a.href = "/collections/" + encodeURIComponent(c.handle);
        a.innerHTML =
          (c.imageUrl ? '<img src="' + esc(c.imageUrl) + '" alt="" loading="lazy">' : '<span class="adsf-dropdown__noimg adsf-dropdown__noimg--sm"></span>') +
          '<span class="adsf-dropdown__ctitle">' + highlight(c.title, term) + "</span>" +
          (c.productCount ? '<span class="adsf-dropdown__count">' + c.productCount + "</span>" : "");
        addOption(cg, a);
      });
    }

    if (hasPages) {
      var pgs = section("Pages");
      data.pages.forEach(function (pageItem) {
        var a = el("a", "adsf-dropdown__page");
        a.href = "/pages/" + encodeURIComponent(pageItem.handle);
        a.innerHTML = highlight(pageItem.title, term);
        addOption(pgs, a);
      });
    }

    if (!isEmpty && !isVisual) {
      var all = el("a", "adsf-dropdown__all");
      all.href = cfg.resultsUrl + "?q=" + encodeURIComponent(term);
      all.textContent = "See all results";
      addOption(list, all);
    }

    if (useRich) {
      dropdown.appendChild(preview);
      dropdown.appendChild(list);
      if (hasProducts) {
        setPreview(data.products[0]);
        var firstRow = list.querySelector(".adsf-dropdown__product");
        if (firstRow) firstRow.classList.add("is-preview");
      }
    }

    return items;
  }

  /**
   * Keyboard + ARIA wiring shared by both autocomplete paths.
   *
   * The block-based search bar had arrow-key navigation and the auto-attached
   * theme input did not, so the same widget behaved differently depending on
   * which box the shopper used.
   */
  /**
   * Go to the results page for a term.
   *
   * Shared by the Enter key and the form submit so the two can never disagree
   * about where a search goes.
   */
  function goToResults(cfg, term) {
    var q = String(term || "").trim();
    if (!q) return false;
    rememberSearch(q);
    var base = (cfg && cfg.resultsUrl) || "/apps/anotherdev-search/results";
    location.assign(base + "?q=" + encodeURIComponent(q));
    return true;
  }

  function bindCombobox(input, dropdown, ctx) {
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("autocomplete", "off");
    if (!dropdown.id) dropdown.id = "adsf-listbox-" + Math.random().toString(36).slice(2);
    input.setAttribute("aria-controls", dropdown.id);
    dropdown.setAttribute("role", "listbox");

    var status = el("div", "adsf-visually-hidden");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("role", "status");
    dropdown.parentNode.insertBefore(status, dropdown);

    ctx.activeIndex = -1;

    ctx.announce = function (n, term) {
      status.textContent = !term
        ? ""
        : n
          ? n + " suggestion" + (n === 1 ? "" : "s") + " for " + term
          : "No results for " + term;
    };

    ctx.markActive = function () {
      (ctx.items || []).forEach(function (it, i) {
        var on = i === ctx.activeIndex;
        it.classList.toggle("is-active", on);
        it.setAttribute("aria-selected", on ? "true" : "false");
      });
      var current = (ctx.items || [])[ctx.activeIndex];
      if (current) {
        input.setAttribute("aria-activedescendant", current.id);
        if (current.scrollIntoView) current.scrollIntoView({ block: "nearest" });
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    };

    input.addEventListener("keydown", function (e) {
      if (dropdown.hidden) return;
      var items = ctx.items || [];
      if (e.key === "ArrowDown") {
        e.preventDefault();
        ctx.activeIndex = Math.min(ctx.activeIndex + 1, items.length - 1);
        ctx.markActive();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        ctx.activeIndex = Math.max(ctx.activeIndex - 1, -1);
        ctx.markActive();
      } else if (e.key === "Home" && items.length) {
        e.preventDefault(); ctx.activeIndex = 0; ctx.markActive();
      } else if (e.key === "End" && items.length) {
        e.preventDefault(); ctx.activeIndex = items.length - 1; ctx.markActive();
      } else if (e.key === "Enter") {
        if (ctx.activeIndex >= 0 && items[ctx.activeIndex]) {
          e.preventDefault();
          items[ctx.activeIndex].click();
        } else if (ctx.cfg && ctx.cfg.searchTakeover !== false) {
          // Navigate from here rather than relying on the form submitting:
          // themes routinely intercept submit on their own search component,
          // which left the shopper sitting on the page they were already on.
          if (goToResults(ctx.cfg, input.value)) e.preventDefault();
        } else {
          rememberSearch(input.value.trim());
        }
      } else if (e.key === "Escape") {
        ctx.close();
        input.focus();
      } else if (e.key === "Tab") {
        ctx.close();
      }
    });
  }

  // =======================================================================
  //  1. Autocomplete search bar (theme block)
  // =======================================================================
  /** Has this element already been wired up? Guards every init entry point. */
  function claim(node) {
    if (node.getAttribute("data-adsf-init")) return false;
    node.setAttribute("data-adsf-init", "1");
    return true;
  }

  function initSearchBar(root, globalCfg) {
    if (!claim(root)) return;
    var input = root.querySelector("[data-adsf-input]");
    var dropdown = root.querySelector("[data-adsf-dropdown]");
    if (!input || !dropdown) return;

    var cfg = Object.assign({}, globalCfg || {}, {
      proxy: root.getAttribute("data-proxy") || (globalCfg && globalCfg.proxy) || "/apps/anotherdev-search",
      resultsUrl: root.getAttribute("data-results-url") || "/apps/anotherdev-search/results",
      moneyFormat: root.getAttribute("data-money-format") || (globalCfg && globalCfg.moneyFormat),
    });
    var minChars = parseInt(root.getAttribute("data-min-chars") || cfg.minChars || "2", 10);
    var limit = parseInt(root.getAttribute("data-max-suggestions") || cfg.maxSuggestions || "6", 10);
    // From the merchant's setting, not from an attribute nothing ever writes.
    // `data-recommendations` is not rendered by search-bar.liquid, so this was
    // permanently true and "Show recommendations when the box is empty" did
    // nothing at all for the block — only for the auto-attached theme input.
    var showRecs = cfg.showRecs !== false;

    var request = makeSequencer();
    var ctx = { items: [] };
    ctx.close = function () {
      dropdown.hidden = true;
      dropdown.innerHTML = "";
      ctx.activeIndex = -1;
      ctx.items = [];
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    };
    ctx.cfg = cfg;
    bindCombobox(input, dropdown, ctx);

    function render(data, term) {
      if (!data) return; // superseded by a newer keystroke
      ctx.items = populateDropdown(dropdown, data, term, cfg);
      ctx.activeIndex = -1;
      dropdown.hidden = false;
      input.setAttribute("aria-expanded", "true");
      ctx.announce(ctx.items.length, term);
    }

    var run = debounce(function () {
      var term = input.value.trim();
      if (term.length < minChars) {
        if (!term && showRecs) fetchRecs();
        else ctx.close();
        return;
      }
      request(cfg.proxy + "/autocomplete?q=" + encodeURIComponent(term) + "&limit=" + limit)
        .then(function (d) { render(d, term); })
        .catch(function () {});
    }, 150);

    function fetchRecs() {
      request(cfg.proxy + "/autocomplete?q=&limit=8")
        .then(function (d) { render(d, ""); })
        .catch(function () {});
    }

    input.addEventListener("input", run);
    input.addEventListener("focus", function () {
      var term = input.value.trim();
      if (term.length >= minChars && ctx.items.length) {
        dropdown.hidden = false;
        input.setAttribute("aria-expanded", "true");
      } else if (!term && showRecs) fetchRecs();
    });

    // Remember what was actually searched, for the "Recent searches" section.
    var form = root.querySelector("form");
    if (form) {
      form.addEventListener("submit", function () {
        rememberSearch(input.value.trim());
      });
    }

    attachVoiceSearch(input, "inline", cfg, function () {
      run();
    });
    attachImageSearch(input, "inline", cfg, function (data) {
      render(data, "");
    });

    document.addEventListener("click", function (e) {
      if (!root.contains(e.target)) ctx.close();
    });
  }

  /**
   * Speak instead of type.
   *
   * More than half of storefront traffic is a phone, where typing "merino wool
   * crew neck" is the slowest part of the whole journey. The Web Speech API is
   * built into the browser, so this costs nothing and ships no dependency —
   * and when the browser does not have it, no button is rendered at all rather
   * than one that does nothing.
   */
  function attachVoiceSearch(input, mode, cfg, onResult) {
    var Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition || input.getAttribute("data-adsf-voice")) return;
    if (cfg && cfg.voiceSearch === false) return;
    input.setAttribute("data-adsf-voice", "1");

    var btn = el("button", "adsf-voice");
    btn.type = "button";
    btn.setAttribute("aria-label", "Search by voice");
    btn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">' +
      '<rect x="7" y="2" width="6" height="10" rx="3" stroke="currentColor" stroke-width="2"/>' +
      '<path d="M4 9a6 6 0 0 0 12 0M10 15v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

    if (mode === "inline") {
      // Our own block: the markup is ours, so the button can sit in the flow.
      var mount = input.parentNode;
      if (!mount) return;
      mount.insertBefore(btn, input.nextSibling);
    } else {
      // The theme's own search box. Injecting into a theme's markup is how you
      // break someone's header, so the button floats over the input instead:
      // fixed position, placed from the input's rect, kept there by the same
      // scroll/resize handling the dropdown already uses. Nothing in the
      // theme's DOM is touched.
      btn.classList.add("adsf-voice--floating");
      document.body.appendChild(btn);
      var place = function () {
        var r = input.getBoundingClientRect();
        // A box too small to have spared the room, or scrolled out of view.
        var visible = r.width > 120 && r.height > 20 && r.bottom > 0 && r.top < window.innerHeight;
        btn.hidden = !visible;
        if (!visible) return;
        btn.style.top = r.top + (r.height - 28) / 2 + "px";
        btn.style.left = r.right - 34 + "px";
      };
      place();
      var reposition = rafThrottle(place);
      window.addEventListener("resize", reposition);
      window.addEventListener("scroll", reposition, true);
    }

    var recognition = null;
    var listening = false;

    btn.addEventListener("click", function () {
      if (listening && recognition) {
        recognition.stop();
        return;
      }
      try {
        recognition = new Recognition();
      } catch (e) {
        btn.remove();
        return;
      }
      recognition.lang = document.documentElement.lang || "en";
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = function () {
        listening = true;
        btn.classList.add("is-listening");
        btn.setAttribute("aria-label", "Stop listening");
      };
      recognition.onresult = function (event) {
        var text = "";
        for (var i = event.resultIndex; i < event.results.length; i++) {
          text += event.results[i][0].transcript;
        }
        input.value = text.trim();
        // Let the theme's own listeners see the change too.
        input.dispatchEvent(new Event("input", { bubbles: true }));
        if (event.results[event.results.length - 1].isFinal) onResult();
      };
      var stop = function () {
        listening = false;
        btn.classList.remove("is-listening");
        btn.setAttribute("aria-label", "Search by voice");
      };
      recognition.onend = stop;
      // A denied microphone permission must leave the box usable, not stuck.
      recognition.onerror = stop;

      try {
        recognition.start();
      } catch (e) {
        stop();
      }
    });
  }

  // =======================================================================
  //  2. Faceted results application
  // =======================================================================
  /* ==========================================================================
     Universal "Add to cart" for result cards.

     Ported from the same implementation used by our Shoppable Video app, so
     both apps behave identically in a merchant's theme. Goal: behave EXACTLY
     like the theme's own Add to Cart button — respect the merchant's cart
     setting (drawer / popup notification / cart page), render the real cart
     contents, update the bubble, and keep third-party cart apps working.

     Two rules this section is built around:

     1. ONCE /cart/add.js RESOLVES, THE ADD IS COMMITTED AND IRREVERSIBLE.
        Nothing after that point may ever surface as an error — a shopper told
        "Error" after a successful add will click again and buy two.

     2. THE THEME'S renderContents() IS NOT A BLACK BOX. It half-works: Dawn
        removes `is-empty` from `.drawer__inner`, but Liquid stamps that class
        on the <cart-drawer> HOST, so on the 0->1 add the drawer opens with the
        line items hidden. We hand off to the theme, then repair what it misses.

     Tiers (capability detection, never theme-name sniffing):
       1. NATIVE   — <cart-notification>/<cart-drawer> with renderContents():
                     which element exists already mirrors cart_type.
       2. SECTION  — a <cart-drawer> inside a Shopify section but with no
                     renderContents (Symmetry / Clean Canvas family).
       3. LEGACY   — the theme's own ajax cart.
       4. FALLBACK — our own confirmation, so feedback is never absent.

     Third-party carts (GoKwik, Shiprocket, Rebuy…) patch window.fetch/XHR on
     /cart/add.js, so using the official endpoint is what keeps them working.
     ======================================================================== */

  var CART_TIMEOUT_MS = 15000;

  /** The merchant’s add-to-cart wording, falling back to the default. */
  function addLabel(cfg) {
    return (cfg && cfg.cardButtonLabel) || "Add to cart";
  }

  /** Variant ids arrive numeric, but a GID would break the Ajax API silently. */
  function variantIdOf(raw) {
    if (!raw) return null;
    return String(raw).split("/").pop();
  }

  /* Locale/market-aware base path. Stores with multiple markets serve the
     storefront under a prefix (e.g. "/en-ca/"), where a hardcoded
     "/cart/add.js" can redirect and silently fail. */
  function shopRoot() {
    var root =
      (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || "/";
    return root.charAt(root.length - 1) === "/" ? root : root + "/";
  }

  function shopUrl(path) {
    return shopRoot() + String(path).replace(/^\//, "");
  }

  /* A patched fetch (cart apps) can leave a promise pending forever, which
     would strand the button on "Adding…" until reload. Always time out. */
  function fetchWithTimeout(url, options) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, CART_TIMEOUT_MS);
    var opts = Object.assign({}, options || {}, { signal: controller.signal });
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }

  /* ---- capability detection --------------------------------------------- */

  /* The theme's own cart UI. Which one exists reflects the merchant's setting:
     <cart-notification> = popup, <cart-drawer> = drawer, neither = cart page. */
  function findNativeCartUI() {
    var el =
      document.querySelector("cart-notification") ||
      document.querySelector("cart-drawer");
    if (
      el &&
      typeof el.renderContents === "function" &&
      typeof el.getSectionsToRender === "function"
    ) {
      return el;
    }
    return null;
  }

  /* Apps that REPLACE the cart and patch fetch to open their own side cart when
     they see a /cart/add.js request. When one is present we must NOT also drive
     the theme's (now-hidden) cart element.

     Over-detecting here is safe: if a "detected" app does not actually open its
     cart, the verify-then-confirm step below still confirms the add. So we can
     be generous rather than risk missing one. */
  function findThirdPartyCart() {
    var w = window;
    if (w.gokwik || w.gokwikSdk || w.openGokwikSideCart || w.kwikCartActive) return "gokwik";
    if (w.shiprocketCheckoutEvents || w.srCustomCheckoutCallBackFn || w.shiprocketCheckoutChannel) return "shiprocket";
    if (w.Rebuy || w.rebuy) return "rebuy";
    if (w.swymCart || w._SwymAJAXCart) return "swym";
    return null;
  }

  /** Actually rendered on screen (not display:none / zero-size / transparent). */
  function isVisibleEl(el) {
    if (!el || !el.isConnected) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    var cs = window.getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  }

  var OPEN_CART_SELECTORS = [
    "cart-drawer.active", "cart-drawer.animate", "cart-drawer.is-open",
    "cart-notification.active", "cart-notification[open]",
    ".drawer.active", ".drawer.is-open", ".cart-drawer.open", ".mini-cart.open",
    ".ajaxcart-content.open",
    '[class*="side-cart"]', '[class*="sidecart"]', '[class*="slide-cart"]',
    '[class*="cart"][class*="open"]', '[class*="cart"][class*="active"]',
    '[class*="Cart"][class*="visible"]',
  ];

  /* Is ANY cart drawer / side cart / notification currently open on screen?
     Used to decide whether we still need our own confirmation — if the store's
     own cart opened, we stay out of the way. */
  function anyCartVisible() {
    for (var i = 0; i < OPEN_CART_SELECTORS.length; i++) {
      var list;
      try { list = document.querySelectorAll(OPEN_CART_SELECTORS[i]); } catch (e) { continue; }
      for (var j = 0; j < list.length; j++) {
        if (isVisibleEl(list[j])) return true;
      }
    }
    return false;
  }

  /* ---- confirmation toast (fallback + error surface) --------------------- */

  function toastStyles() {
    if (document.getElementById("adsf-cart-toast-styles")) return;
    var s = document.createElement("style");
    s.id = "adsf-cart-toast-styles";
    s.textContent =
      "@keyframes adsf-toast-in{from{opacity:0;transform:translate(-50%,12px)}" +
      "to{opacity:1;transform:translate(-50%,0)}}";
    document.head.appendChild(s);
  }

  function showCartToast(opts) {
    var ok = opts.ok !== false;
    var cart = opts.cart || null;
    toastStyles();

    var existing = document.getElementById("adsf-cart-toast");
    if (existing) existing.remove();

    var count = (cart && cart.item_count) || 0;
    var pill =
      "display:inline-block;padding:8px 14px;border-radius:999px;font-weight:600;" +
      "font-size:13px;text-decoration:none;white-space:nowrap;line-height:1;";

    var el = document.createElement("div");
    el.id = "adsf-cart-toast";
    // Sits above common chat widgets (Intercom/Tidio use ~2147483000+).
    el.style.cssText =
      "position:fixed;z-index:2147483647;left:50%;bottom:24px;transform:translate(-50%,0);" +
      "background:#111;color:#fff;border-radius:14px;padding:12px 14px;display:flex;" +
      "align-items:center;gap:10px;box-shadow:0 10px 30px rgba(0,0,0,.35);" +
      "font-size:14px;line-height:1.2;max-width:92vw;animation:adsf-toast-in .25s ease;";

    var body = ok
      ? '<span style="width:20px;height:20px;border-radius:50%;background:#22c55e;color:#fff;' +
        'display:flex;align-items:center;justify-content:center;font-size:12px;flex-shrink:0;">&#10003;</span>' +
        '<span style="margin-right:4px;">Added to cart' +
        (count ? " &middot; " + count + " item" + (count > 1 ? "s" : "") : "") + "</span>" +
        '<a href="' + esc(shopUrl("cart")) + '" style="' + pill + 'background:#fff;color:#111;">View cart</a>' +
        '<a href="' + esc(shopUrl("checkout")) + '" style="' + pill + 'background:#22c55e;color:#fff;">Checkout</a>'
      : '<span style="width:20px;height:20px;border-radius:50%;background:#ef4444;color:#fff;' +
        'display:flex;align-items:center;justify-content:center;font-size:13px;flex-shrink:0;">!</span>' +
        "<span>" + esc(opts.message || "Couldn’t add to cart") + "</span>";

    el.innerHTML =
      body +
      '<button type="button" aria-label="Close" style="background:none;border:none;color:#aaa;' +
      'font-size:18px;cursor:pointer;padding:0 2px;line-height:1;">&times;</button>';

    document.body.appendChild(el);

    // A live region only announces mutations that happen AFTER it is in the
    // a11y tree — so insert first, then label it.
    requestAnimationFrame(function () { el.setAttribute("role", "status"); });

    el.querySelector("button").addEventListener("click", function () { el.remove(); });

    // Don't yank links out from under a keyboard/mouse user.
    var timer = setTimeout(function () { if (el.isConnected) el.remove(); }, 6000);
    var hold = function () { clearTimeout(timer); };
    var resume = function () {
      timer = setTimeout(function () { if (el.isConnected) el.remove(); }, 3000);
    };
    el.addEventListener("mouseenter", hold);
    el.addEventListener("focusin", hold);
    el.addEventListener("mouseleave", resume);
    el.addEventListener("focusout", resume);
  }

  /* ---- cart helpers ------------------------------------------------------ */

  function updateCartBubble(count) {
    var nodes = document.querySelectorAll(
      "[data-cart-count], .cart-count, #CartCount, .cart-link__bubble, " +
      ".header__cart-count, .cart__count, [data-header-cart-count], " +
      ".cart-count-bubble, #cart-icon-bubble, .Header__CartCount",
    );
    Array.prototype.forEach.call(nodes, function (el) {
      // NEVER clobber an element that wraps markup: Dawn's #cart-icon-bubble
      // contains the cart <svg>, and .cart-count-bubble holds a visually-hidden
      // label. textContent on those destroys the header icon / a11y text.
      if (el.firstElementChild) return;
      el.textContent = count;
      if (count > 0) {
        el.classList.remove("hidden", "hide");
        el.style.display = "";
      }
    });
  }

  /* Ask themes/apps to re-read the cart. Refresh signals only — none of these
     can cause another add. Because we add via a direct fetch (bypassing the
     theme's own add-to-cart code), the theme does not know the cart changed, so
     we fire the events themes actually listen for. */
  function broadcastCartUpdate(cart) {
    ["cart:refresh", "cart:updated", "cart:build", "ajaxProduct:added"].forEach(function (name) {
      document.documentElement.dispatchEvent(
        new CustomEvent(name, { bubbles: true, detail: { cart: cart } }),
      );
    });
    // Clean Canvas namespace (Symmetry, Expanse, Impulse, Prestige, Streamline…)
    // — their drawer's updateFromCartChange listens for these to re-render.
    ["on:cart:add", "on:cart:after-merge"].forEach(function (name) {
      document.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: { cart: cart } }));
    });
    if (typeof window.jQuery !== "undefined") {
      try {
        window.jQuery(document).trigger("cart.requestComplete", [cart]);
      } catch (e) {
        // A theme's jQuery handler throwing must not fail the add.
      }
    }
  }

  function postAdd(payload) {
    return fetchWithTimeout(shopUrl("cart/add.js"), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          // Shopify explains WHY (sold out, quantity rules) — surface it.
          throw new Error(data.description || data.message || "Couldn’t add to cart");
        }
        return data;
      });
    });
  }

  function getCart() {
    return fetchWithTimeout(shopUrl("cart.js"), { headers: { Accept: "application/json" } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .catch(function () { return null; }); // presentation only — never fail the add
  }

  /* Dawn's renderContents() removes `is-empty` from `.drawer__inner`, but the
     class is stamped on the <cart-drawer> HOST — so on the first add (0->1) the
     drawer opens with the line items hidden by CSS. Forks vary in where they put
     it, so clear it wherever it actually lives. Idempotent and harmless. */
  function clearEmptyState(cartUI) {
    try {
      cartUI.classList.remove("is-empty");
      Array.prototype.forEach.call(cartUI.querySelectorAll(".is-empty"), function (el) {
        el.classList.remove("is-empty");
      });
      var host = cartUI.closest(".drawer, .cart-drawer");
      if (host) host.classList.remove("is-empty");
    } catch (e) {
      // Best-effort repair of the theme's own empty-state class.
    }
  }

  /* Reveal the theme's own cart drawer by clicking its cart icon — themes with
     a JS drawer intercept this so it opens in place. Only called once we have
     populated the drawer, and only when a drawer element exists, so it will not
     navigate on a page-cart theme. */
  function openThemeDrawer() {
    var link = document.querySelector(
      'a[href$="/cart"]:not([href*="checkout"]), a[href*="/cart?"]:not([href*="checkout"])',
    );
    if (link) setTimeout(function () { link.click(); }, 60);
  }

  /* Section-rendered cart drawers (Symmetry / Clean Canvas and other OS-2.0
     themes) do not expose Dawn's renderContents(), but their drawer lives in a
     Shopify section. So we add with that section requested, get its freshly
     rendered HTML back, inject it into the live drawer, then open it. The
     section id is read from the DOM, so this adapts to any theme. */
  function addViaSectionDrawer(variantId, drawerEl, qty) {
    var section = drawerEl.closest('[id^="shopify-section-"]');
    if (!section) return Promise.resolve({ added: false, handled: false });
    var sectionId = section.id.replace("shopify-section-", "");

    return postAdd({
      id: variantId,
      quantity: qty || 1,
      sections: [sectionId],
      sections_url: window.location.pathname,
    }).then(function (data) {
      // ===== COMMITTED from here: item is added; never throw =====
      var html = data && data.sections && data.sections[sectionId];
      if (!html) return { added: true, handled: false };
      try {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var fresh = doc.querySelector("cart-drawer") || doc.querySelector("cart-notification");
        if (fresh) drawerEl.innerHTML = fresh.innerHTML;
        else section.innerHTML = html;
        clearEmptyState(drawerEl);
        getCart().then(function (c) { if (c) broadcastCartUpdate(c); });
        openThemeDrawer();
      } catch (e) {
        showCartToast({ ok: true });
      }
      return { added: true, handled: true };
    });
  }

  /* Open the theme's own ajax cart, ONLY when we can populate it ourselves.

     We deliberately do NOT blindly click a theme's cart trigger: many themes
     build their drawer from section HTML their OWN add-to-cart fetched, which
     we cannot reproduce from cart JSON — so opening it shows an EMPTY drawer.
     An empty drawer reads as broken; our "Added to cart" confirmation does not.
     Anything we cannot populate falls through to the toast. */
  function openLegacyDrawer() {
    var marmetoCart = document.querySelector(".ajaxcart-content");
    if (!marmetoCart) return false;

    marmetoCart.setAttribute("open", "");
    marmetoCart.classList.add("open");
    var overlay = document.querySelector(".ajaxcart-overlay");
    if (overlay) overlay.classList.add("open");

    fetchWithTimeout(shopUrl("cart?view=ajax"))
      .then(function (res) { return res.text(); })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var fresh = doc.querySelector(".ajaxcart-container, ajax-cart");
        var container = marmetoCart.querySelector(".ajaxcart-container, .ajax-cart");
        if (fresh && container) container.innerHTML = fresh.innerHTML;
      })
      .catch(function () {});
    return true;
  }

  /* ---- the button -------------------------------------------------------- */

  /* Serialise adds across ALL buttons. Without this, two concurrent adds race
     and the later-rendered (stale) sections can paint a drawer showing qty 1
     while the cart actually holds 2. */
  var cartAddInFlight = false;


  /* ------------------------------------------------------------------------
     Quick View (cardAction "quick_view"): a modal with the product's options,
     a quantity and add-to-cart. It reads Shopify's own /products/<handle>.js,
     so prices and stock are the shopper's market's, and it adds through
     addToCartFromButton so every cart integration the cards support works here.
     ------------------------------------------------------------------------ */
  /** Merchant custom CSS / JS from Settings > Customization. Runs once. */
  var customInjected = false;
  function injectCustomCode(s) {
    if (customInjected) return;
    customInjected = true;
    if (s.customCss) {
      var st = document.createElement("style");
      st.setAttribute("data-adsf-custom", "");
      st.textContent = s.customCss;
      document.head.appendChild(st);
    }
    if (s.customJs) {
      try {
        // eslint-disable-next-line no-new-func
        new Function(s.customJs)();
      } catch (e) {
        if (window.console) console.warn("[Cloud Search AI] custom JavaScript failed:", e);
      }
    }
  }

  /**
   * Wishlist Growth: the app reads window.pageDataMap[handle] and binds its own
   * click handler to .wishlist-btn-container. We render the container and feed
   * the map; the wishlist app does the rest.
   */
  function wishlistReady(cfg) {
    return !!(cfg.wishlistGrowth && typeof window.pageDataMap !== "undefined");
  }
  function wishlistButton(p) {
    return '<div class="wishlist-btn-container adsf-wishlist" data-product-id="' + esc(p.handle) + '">' +
      '<button type="button" class="wishlist-toggle-btn" aria-label="Add to wishlist">' +
      '<svg class="wishlist-icon-svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M19.67 5.47c-1.99-1.64-4.95-1.35-6.78.48L12 6.84l-.89-.89C9.29 4.13 6.32 3.83 4.33 5.47c-2.28 1.88-2.4 5.27-.36 7.31l7.67 7.67c.2.2.51.2.71 0l7.67-7.67c2.05-2.04 1.93-5.42-.35-7.31z"/></svg>' +
      "</button></div>";
  }
  function wishlistFeed(hits) {
    if (typeof window.pageDataMap === "undefined") return;
    hits.forEach(function (p) {
      window.pageDataMap[p.handle] = {
        id: p.variantId || "",
        title: "Default Title",
        price: Math.round((p.priceMin || 0) * 100),
        compare_at_price: null,
        available: !!p.available,
        product_id: p.productId,
        product_handle: p.handle,
        product_image: p.imageUrl,
        product_title: p.title,
      };
    });
    try { document.dispatchEvent(new CustomEvent("wishlist:refresh")); } catch (e) { /* old browser */ }
  }


  /* ------------------------------------------------------------------------
     Theme Quick View adapters (setting quickViewSource: "theme").
     Only explicit, verified component contracts are used; anything else falls
     back to the app's own Quick View. Ported from the source app:
       - Dawn (and Dawn-based themes): <quick-add-modal> + HTMLUpdateUtility
       - Prestige 10.11.0: <quick-buy-modal> / x-modal + template#quick-buy-content
     ------------------------------------------------------------------------ */
  function productPageUrl(handle) {
    var root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || "/";
    var url = new URL(root + "products/" + encodeURIComponent(handle), location.origin);
    var t = window.Shopify && window.Shopify.theme;
    if (t && t.role === "unpublished") url.searchParams.set("preview_theme_id", t.id);
    return url.toString();
  }

  function dawnModal() {
    var Ctor = window.customElements && customElements.get("quick-add-modal");
    var Dialog = window.customElements && customElements.get("modal-dialog");
    if (!Ctor || typeof Ctor.prototype.preprocessHTML !== "function") return null;
    if (!Dialog || typeof Dialog.prototype.show !== "function") return null;
    if (typeof window.HTMLUpdateUtility === "undefined" || typeof window.HTMLUpdateUtility.setInnerHTML !== "function") return null;
    var modal = document.querySelector("quick-add-modal");
    var built = false;
    if (!modal) {
      built = true;
      // A grid of single-variant products loads Quick Add's scripts without
      // rendering a modal; build Dawn's documented empty shell.
      var tpl = document.createElement("template");
      tpl.innerHTML = '<quick-add-modal id="QuickAdd-adsf" class="quick-add-modal"><div role="dialog" aria-modal="true" aria-label="Product quick view" tabindex="-1" class="quick-add-modal__content global-settings-popup"><button type="button" id="ModalClose-adsf" class="quick-add-modal__toggle" aria-label="Close">&times;</button><div id="QuickAddInfo-adsf" class="quick-add-modal__content-info"></div></div></quick-add-modal>';
      modal = tpl.content.firstElementChild;
      modal.moved = true;
      modal.dataset.section = "adsf";
      document.body.appendChild(modal);
    }
    var ok = typeof modal.preprocessHTML === "function" && typeof modal.hide === "function" &&
      modal.querySelector('[id^="QuickAddInfo-"]') && modal.querySelector('[role="dialog"]');
    if (!ok && built) modal.remove();
    return ok ? modal : null;
  }

  function openDawn(modal, handle, trigger) {
    return fetch(productPageUrl(handle), { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error("load"); return r.text(); })
      .then(function (html) {
        var page = new DOMParser().parseFromString(html, "text/html");
        var product = page.querySelector("product-info[data-section]");
        if (!product || !product.querySelector("product-form")) throw new Error("unsupported");
        // Dawn's own Quick Add preprocessing: strips the rest of the page and
        // keeps the theme's variant, price, media and cart components.
        modal.preprocessHTML(product);
        var content = modal.querySelector('[id^="QuickAddInfo-"]');
        window.HTMLUpdateUtility.setInnerHTML(content, product.outerHTML);
        var names = ["product-info", "product-form", "variant-selects"].filter(function (n) { return content.querySelector(n); });
        return Promise.all(names.map(function (n) { return customElements.whenDefined(n); }));
      })
      .then(function () {
        customElements.get("modal-dialog").prototype.show.call(modal, trigger);
        return true;
      });
  }

  function prestigeBase() {
    var t = window.Shopify && window.Shopify.theme;
    var QuickBuy = window.customElements && customElements.get("quick-buy-modal");
    var XModal = window.customElements && customElements.get("x-modal");
    if (!t || t.schema_name !== "Prestige" || t.schema_version !== "10.11.0" || !QuickBuy || !XModal) return null;
    if (Object.getPrototypeOf(QuickBuy.prototype) !== XModal.prototype) return null;
    if (typeof XModal.prototype.show !== "function" || !document.querySelector("template#modal-default-template")) return null;
    return XModal.prototype;
  }

  function openPrestige(base, handle) {
    // One instance: Prestige adds a document cart listener in its constructor.
    var modal = document.getElementById("adsf-prestige-quick-buy");
    if (!modal) {
      modal = document.createElement("quick-buy-modal");
      modal.id = "adsf-prestige-quick-buy";
      modal.className = "quick-buy-modal modal";
      document.body.appendChild(modal);
    }
    return fetch(productPageUrl(handle), { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error("load"); return r.text(); })
      .then(function (html) {
        var page = new DOMParser().parseFromString(html, "text/html");
        var tpl = page.querySelector("template#quick-buy-content");
        var content = tpl && tpl.content;
        var formId = content && content.querySelector("product-rerender") &&
          content.querySelector("product-rerender").getAttribute("observe-form");
        var form = formId && content.getElementById(formId);
        if (!form || !form.querySelector('input[name="id"]') || !form.querySelector("buy-buttons")) throw new Error("unsupported");
        Array.prototype.forEach.call(content.querySelectorAll("noscript"), function (n) { n.remove(); });
        modal.setAttribute("handle", handle);
        modal.replaceChildren(content);
        if (window.Shopify.PaymentButton) window.Shopify.PaymentButton.init();
        // The base x-modal lifecycle; QuickBuyModal.show() would fetch again.
        return Promise.resolve(base.show.call(modal)).then(function () { return true; });
      });
  }

  /** Resolve true when a theme Quick View opened; false means use the app's. */
  function openThemeQuickView(handle, trigger) {
    try {
      var base = prestigeBase();
      if (base) return openPrestige(base, handle).catch(function () { return false; });
      var modal = dawnModal();
      if (modal) return openDawn(modal, handle, trigger).catch(function () { return false; });
    } catch (e) { /* fall through */ }
    return Promise.resolve(false);
  }

  var qvEl = null;
  var qvReturnFocus = null;

  function qvOptionNames(product) {
    return (product.options || []).map(function (o) { return typeof o === "string" ? o : o.name; });
  }
  function qvVariantOptions(v) {
    if (Array.isArray(v.options)) return v.options;
    return [v.option1, v.option2, v.option3].filter(function (x) { return x != null; });
  }
  function qvResolve(product, selected) {
    for (var i = 0; i < product.variants.length; i++) {
      var opts = qvVariantOptions(product.variants[i]);
      var ok = true;
      for (var j = 0; j < selected.length; j++) if (opts[j] !== selected[j]) { ok = false; break; }
      if (ok) return product.variants[i];
    }
    return null;
  }
  function qvFirstAvailable(product) {
    for (var i = 0; i < product.variants.length; i++) if (product.variants[i].available) return product.variants[i];
    return product.variants[0] || null;
  }

  function closeQuickView() {
    if (!qvEl) return;
    qvEl.remove();
    qvEl = null;
    document.documentElement.classList.remove("adsf-qv-open");
    if (qvReturnFocus && qvReturnFocus.focus) qvReturnFocus.focus();
  }

  function openQuickView(handle, cfg, onAdded) {
    closeQuickView();
    qvReturnFocus = document.activeElement;
    qvEl = document.createElement("div");
    qvEl.className = "adsf-qv";
    qvEl.setAttribute("role", "dialog");
    qvEl.setAttribute("aria-modal", "true");
    qvEl.setAttribute("aria-label", "Quick view");
    qvEl.innerHTML = '<div class="adsf-qv__backdrop" data-adsf-qv-close></div>' +
      '<div class="adsf-qv__panel"><button type="button" class="adsf-qv__close" data-adsf-qv-close aria-label="Close">×</button>' +
      '<div class="adsf-qv__body"><div class="adsf-skel adsf-skel--img"></div></div></div>';
    document.body.appendChild(qvEl);
    document.documentElement.classList.add("adsf-qv-open");
    qvEl.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest("[data-adsf-qv-close]")) closeQuickView();
    });
    qvEl.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeQuickView();
      if (e.key !== "Tab") return;
      var f = qvEl.querySelectorAll("button, select, input, a[href]");
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    qvEl.querySelector(".adsf-qv__close").focus();

    fetch(shopUrl("products/" + encodeURIComponent(handle) + ".js"), { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error("load"); return r.json(); })
      .then(function (product) { if (qvEl) renderQuickView(product, cfg, onAdded); })
      .catch(function () {
        if (!qvEl) return;
        qvEl.querySelector(".adsf-qv__body").innerHTML =
          '<p class="adsf-error">This product could not be loaded.</p><a href="' +
          esc(shopUrl("products/" + handle)) + '">View product</a>';
      });
  }

  function renderQuickView(product, cfg, onAdded) {
    var names = qvOptionNames(product);
    var current = qvFirstAvailable(product);
    var selected = current ? qvVariantOptions(current).slice() : [];
    var single = product.variants.length === 1 && /default title/i.test(product.variants[0].title || "");
    var body = qvEl.querySelector(".adsf-qv__body");

    var pickers = single ? "" : names.map(function (name, i) {
      var values = [];
      product.variants.forEach(function (v) {
        var val = qvVariantOptions(v)[i];
        if (val != null && values.indexOf(val) < 0) values.push(val);
      });
      return '<label class="adsf-qv__opt"><span>' + esc(name) + '</span><select data-adsf-qv-opt="' + i + '">' +
        values.map(function (val) {
          return '<option value="' + esc(val) + '"' + (val === selected[i] ? " selected" : "") + ">" + esc(val) + "</option>";
        }).join("") + "</select></label>";
    }).join("");

    var img = (current && current.featured_image && current.featured_image.src) || product.featured_image || "";
    body.innerHTML =
      '<div class="adsf-qv__media">' + (img ? '<img src="' + esc(img) + '" alt="' + esc(product.title) + '">' : "") + "</div>" +
      '<div class="adsf-qv__info"><h2 class="adsf-qv__title">' + esc(product.title) + "</h2>" +
      (cfg.showVendor && product.vendor ? '<div class="adsf-card__vendor">' + esc(product.vendor) + "</div>" : "") +
      '<div class="adsf-qv__price" data-adsf-qv-price></div>' + pickers +
      '<label class="adsf-qv__opt"><span>Quantity</span><input type="number" min="1" max="999" value="1" data-adsf-qv-qty></label>' +
      '<button type="button" class="adsf-card__add adsf-card__add--full" data-adsf-qv-add data-adsf-add-product="' + esc(product.id) + '"></button>' +
      '<a class="adsf-qv__more" href="' + esc(shopUrl("products/" + product.handle)) + '">View full details</a></div>';

    var addBtn = body.querySelector("[data-adsf-qv-add]");
    var priceEl = body.querySelector("[data-adsf-qv-price]");
    var qtyEl = body.querySelector("[data-adsf-qv-qty]");

    function sync() {
      var v = qvResolve(product, selected);
      if (v) {
        priceEl.innerHTML = esc(formatMoney(v.price / 100, cfg, null, true)) +
          (v.compare_at_price > v.price ? " <s>" + esc(formatMoney(v.compare_at_price / 100, cfg, null, true)) + "</s>" : "");
        if (v.featured_image && v.featured_image.src) {
          var im = body.querySelector(".adsf-qv__media img");
          if (im) im.src = v.featured_image.src;
        }
      }
      var can = !!(v && v.available);
      addBtn.disabled = !can;
      addBtn.textContent = !v ? "Unavailable" : can ? addLabel(cfg) : "Sold out";
      addBtn.setAttribute("data-adsf-add", v ? String(v.id) : "");
    }

    Array.prototype.forEach.call(body.querySelectorAll("[data-adsf-qv-opt]"), function (sel) {
      sel.addEventListener("change", function () {
        selected[Number(sel.getAttribute("data-adsf-qv-opt"))] = sel.value;
        sync();
      });
    });
    addBtn.addEventListener("click", function () {
      addBtn.setAttribute("data-adsf-qty", String(qtyEl.value || 1));
      addToCartFromButton(addBtn, cfg, function () {
        if (onAdded) onAdded();
        setTimeout(closeQuickView, 600);
      });
    });
    sync();
  }

  /* ------------------------------------------------------------------------
     Market pricing: the index stores the primary market's prices. When the
     merchant turns this on, visible cards are re-read from /products/<handle>.js,
     which Shopify answers in the shopper's market (currency, price list,
     availability). Cached per country+currency for 10 minutes.
     ------------------------------------------------------------------------ */
  var MARKET_TTL = 10 * 60 * 1000;
  function marketKey(handle) {
    var S = window.Shopify || {};
    return "adsf:mp:" + (S.country || "") + ":" + ((S.currency && S.currency.active) || "") + ":" + handle;
  }
  function marketRead(handle) {
    try {
      var raw = sessionStorage.getItem(marketKey(handle));
      if (!raw) return null;
      var hit = JSON.parse(raw);
      return Date.now() - hit.at < MARKET_TTL ? hit.v : null;
    } catch (e) { return null; }
  }
  function marketWrite(handle, v) {
    try { sessionStorage.setItem(marketKey(handle), JSON.stringify({ at: Date.now(), v: v })); } catch (e) { /* storage full or blocked */ }
  }
  function marketProduct(handle) {
    var hit = marketRead(handle);
    if (hit) return Promise.resolve(hit);
    return fetch(shopUrl("products/" + encodeURIComponent(handle) + ".js"), { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) {
        if (!p) return null;
        var v = { min: p.price_min / 100, max: p.price_max / 100, available: !!p.available };
        marketWrite(handle, v);
        return v;
      })
      .catch(function () { return null; });
  }
  function applyMarketPricing(root, cfg) {
    if (!cfg.marketPricing || !root) return;
    var cards = Array.prototype.slice.call(root.querySelectorAll("[data-adsf-mp]"));
    var i = 0;
    function next() {
      var el = cards[i++];
      if (!el) return Promise.resolve();
      return marketProduct(el.getAttribute("data-adsf-mp")).then(function (v) {
        if (v && el.isConnected) {
          var price = el.querySelector(".adsf-card__price");
          if (price) {
            price.textContent = v.min === v.max
              ? formatMoney(v.min, cfg, null, true)
              : formatMoney(v.min, cfg, null, true) + " – " + formatMoney(v.max, cfg, null, true);
          }
          if (!v.available && !el.querySelector(".adsf-card__soldout")) {
            var a = el.querySelector("a");
            if (a) a.insertAdjacentHTML("beforeend", '<span class="adsf-card__soldout">Sold out</span>');
            var btn = el.querySelector("[data-adsf-add]");
            if (btn) btn.remove();
          }
        }
        return next();
      });
    }
    // Six at a time: enough to fill a page quickly without a request storm.
    for (var k = 0; k < 6; k++) next();
  }

  /** Search banners: "top" above the grid, "grid" inserted as a card. */
  function bannerHtml(b, inGrid) {
    var inner =
      // The merchant's "Description / image alternative text" field is the alt
      // text; the heading is only a fallback for banners saved without one.
      (b.imageUrl ? '<img src="' + esc(b.imageUrl) + '" alt="' + esc(b.description || b.heading || "") + '" loading="lazy">' : "") +
      (b.heading || b.content || b.buttonLabel
        ? '<div class="adsf-banner__text">' +
          (b.heading ? '<strong class="adsf-banner__heading">' + esc(b.heading) + "</strong>" : "") +
          (b.content ? '<p class="adsf-banner__content">' + esc(b.content) + "</p>" : "") +
          (b.buttonLabel ? '<span class="adsf-banner__button">' + esc(b.buttonLabel) + "</span>" : "") +
          "</div>"
        : "");
    var style = ' style="background:' + esc(b.backgroundColor) + ";color:" + esc(b.textColor) + '"';
    var cls = "adsf-banner" + (inGrid ? " adsf-banner--grid adsf-card" : " adsf-banner--top");
    return b.targetUrl
      ? '<a class="' + cls + '" href="' + esc(b.targetUrl) + '"' + style + ">" + inner + "</a>"
      : '<div class="' + cls + '"' + style + ">" + inner + "</div>";
  }

  /**
   * Add the button's variant, then present the result the way this theme does.
   *
   * `onAdded` is called only after a genuinely successful add, so analytics
   * never counts a sold-out failure as an add-to-cart.
   */
  function addToCartFromButton(button, cfg, onAdded) {
    /* Everything that runs AFTER the add is committed goes through here.
       onAdded is a caller-supplied callback and done() touches the DOM; either
       throwing would reject the chain and land in failed(), painting "Unavailable"
       over a successful add — the exact double-purchase bug rule 1 forbids. */
    function settle(label, notify) {
      if (notify && onAdded) {
        try { onAdded(); } catch (e) { /* analytics must not break the cart */ }
      }
      try { done(label); } catch (e) { /* the button may already be gone */ }
    }
    if (!button || cartAddInFlight) return;

    var variantId = variantIdOf(button.getAttribute("data-adsf-add"));
    // Quick View sets a quantity; result-card buttons always add one.
    var qty = Math.max(1, Math.min(999, parseInt(button.getAttribute("data-adsf-qty") || "1", 10) || 1));
    if (!variantId) {
      showCartToast({ ok: false, message: "This product is unavailable" });
      return;
    }

    cartAddInFlight = true;
    var label = addLabel(cfg);
    button.disabled = true;
    button.textContent = "Adding…";

    function done(text) {
      button.textContent = text;
      cartAddInFlight = false;
      setTimeout(function () {
        button.disabled = false;
        button.textContent = label;
      }, 2000);
    }

    // A cart app that patches fetch owns the cart — we must not also drive the
    // theme's now-hidden cart element.
    var thirdParty = findThirdPartyCart();
    // Only elements that actually implement renderContents count: a custom
    // theme can expose a <cart-drawer> with no such method.
    var cartUI = thirdParty ? null : findNativeCartUI();

    /* ---- NATIVE: fetch with sections, theme renders and opens ------------ */
    if (cartUI) {
      // Single-item shape on purpose: the response is the LINE ITEM (with
      // `key`/`id`) plus `sections`, which is what renderContents() expects. An
      // {items:[…]} payload has no top-level `key` and throws.
      postAdd({
        id: variantId,
        quantity: qty,
        sections: cartUI.getSectionsToRender().map(function (s) { return s.id; }),
        sections_url: window.location.pathname,
      })
        .then(function (data) {
          // ===== COMMITTED: presentation only from here, never throw =====
          try {
            cartUI.renderContents(data); // theme re-renders its sections AND opens
            clearEmptyState(cartUI);     // repair the 0->1 empty-drawer bug
          } catch (renderErr) {
            showCartToast({ ok: true }); // theme threw, but the item IS added
          }
          getCart().then(function (cart) { if (cart) broadcastCartUpdate(cart); });
          settle("Added", true);
        })
        .catch(function (err) { failed(err); });
      return;
    }

    /* ---- SECTION-RENDERED DRAWER (Symmetry / Clean Canvas etc.) ---------- */
    var drawerEl = thirdParty ? null : document.querySelector("cart-drawer");
    var sectionFirst =
      drawerEl && drawerEl.closest('[id^="shopify-section-"]')
        ? addViaSectionDrawer(variantId, drawerEl, qty)
        : Promise.resolve({ added: false, handled: false });

    sectionFirst
      .then(function (res) {
        if (res.handled || res.added) return res;
        /* ---- EVERYTHING ELSE: add, then VERIFY a cart actually opened ---- */
        // The fetch itself triggers any fetch-patching cart app to open its own
        // side cart. Then we check: if nothing is visibly open, we confirm with
        // our own toast. "Verify, don't assume" is what makes unknown themes
        // degrade gracefully — and we never navigate away from the results.
        return postAdd({ id: variantId, quantity: qty }).then(function () {
          return { added: true, handled: false };
        });
      })
      // ===== COMMITTED past this point: presentation only, never throw =====
      .then(function (res) {
        if (res.handled) {
          settle("Added", true);
          return;
        }
        return getCart().then(function (cart) {
          try {
            if (cart) {
              updateCartBubble(cart.item_count);
              broadcastCartUpdate(cart);
            }
            var handedOff = thirdParty ? true : openLegacyDrawer();
            setTimeout(function () {
              if (!handedOff && !anyCartVisible()) {
                showCartToast({ ok: true, cart: cart });
              }
            }, 800);
          } catch (presentErr) {
            // Already in the cart; a presentation hiccup must not read as error.
          }
          settle("Added", true);
        });
      })
      .catch(function (err) { failed(err); });

    /* Only reachable while the add itself failed. */
    function failed(err) {
      // A variant with a quantity rule (B2B minimums, increments) can never be
      // satisfied by a fixed quantity:1 add, and the Ajax API does not expose
      // the rule — so send the shopper to the product page, where the theme's
      // own quantity selector enforces it. Nothing was added, so this is safe.
      var handle = button.getAttribute("data-adsf-handle");
      if (handle && /quantity|minimum|increment/i.test(String(err && err.message))) {
        window.location.href = shopUrl("products/" + handle);
        return;
      }
      showCartToast({ ok: false, message: err && err.message });
      done("Unavailable");
    }
  }

  function initResultsApp(root, globalCfg) {
    if (!claim(root)) return;
    // The facet UI is presented four ways; the stylesheet does the work, so
    // switching layout is one class rather than four render paths.
    var layout = (globalCfg && globalCfg.filterLayout) || "sidebar";
    root.classList.add("adsf-app--filters-" + layout);

    // A dropdown that only closes by clicking its own button is a trap on a
    // phone, where the button may have scrolled out of view.
    if (layout === "topbar") {
      document.addEventListener("click", function (e) {
        // e.target is an Element for any real click, but a synthetic event can
        // carry a document or a text node, and closest() does not exist there.
        var t = e.target && e.target.nodeType === 1 ? e.target : null;
        if (!t || !root.contains(t) || !t.closest(".adsf-facet")) closeAllFacets();
      });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") closeAllFacets();
      });
    }
    var cfg = Object.assign({}, globalCfg || {}, {
      proxy: root.getAttribute("data-proxy") || (globalCfg && globalCfg.proxy) || "/apps/anotherdev-search",
      moneyFormat: root.getAttribute("data-money-format") || (globalCfg && globalCfg.moneyFormat),
    });
    var perPage = parseInt(root.getAttribute("data-per-page") || "24", 10);
    var collection = root.getAttribute("data-collection") || "";
    var grid = root.querySelector("[data-adsf-grid]");
    var facetsInner = root.querySelector("[data-adsf-facets-inner]");
    var meta = root.querySelector("[data-adsf-meta]");
    var chips = root.querySelector("[data-adsf-chips]");
    var pagination = root.querySelector("[data-adsf-pagination]");
    var sortSel = root.querySelector("[data-adsf-sort]");
    var filterToggle = root.querySelector("[data-adsf-filter-toggle]");
    var facetsPanel = root.querySelector("[data-adsf-facets]");
    var backdrop = root.querySelector("[data-adsf-backdrop]");

    var request = makeSequencer();
    var state = readState();
    var lastFacets = [];

    function readState() {
      var sp = new URLSearchParams(location.search);
      var filters = {};
      sp.forEach(function (v, k) {
        if (k.indexOf("f.") === 0) { (filters[k.slice(2)] = filters[k.slice(2)] || []).push(v); }
      });
      return {
        term: sp.get("q") || "",
        page: Math.max(1, parseInt(sp.get("page") || "1", 10)),
        sort: sp.get("sort") || "relevance",
        filters: filters,
        priceMin: sp.get("price.min"),
        priceMax: sp.get("price.max"),
      };
    }

    function toParams(s) {
      var sp = new URLSearchParams();
      if (s.term) sp.set("q", s.term);
      if (s.page > 1) sp.set("page", s.page);
      if (s.sort && s.sort !== "relevance") sp.set("sort", s.sort);
      if (s.priceMin) sp.set("price.min", s.priceMin);
      if (s.priceMax) sp.set("price.max", s.priceMax);
      Object.keys(s.filters).forEach(function (src) {
        s.filters[src].forEach(function (v) { sp.append("f." + src, v); });
      });
      return sp;
    }

    /**
     * Filter changes are navigation: each one becomes a history entry so Back
     * returns to the previous refinement. `replaceState` overwrote the single
     * entry instead, so Back left the results page entirely — losing everything
     * the shopper had narrowed down.
     */
    function syncUrl(push) {
      var sp = toParams(state);
      var url = location.pathname + (sp.toString() ? "?" + sp.toString() : "");
      if (push) history.pushState({ adsf: true }, "", url);
      else history.replaceState({ adsf: true }, "", url);
    }

    function skeleton() {
      var cells = "";
      for (var i = 0; i < Math.min(perPage, 8); i++) {
        cells += '<div class="adsf-card adsf-card--skeleton"><div class="adsf-skel adsf-skel--img"></div><div class="adsf-skel adsf-skel--line"></div><div class="adsf-skel adsf-skel--line adsf-skel--short"></div></div>';
      }
      grid.innerHTML = cells;
    }

    function fetchResults() {
      grid.setAttribute("aria-busy", "true");
      var sp = toParams(state);
      sp.set("perPage", perPage);
      if (collection) sp.set("collection", collection);
      sp.set("st", sessionToken);
      if (window.Shopify && window.Shopify.country) sp.set("country", window.Shopify.country);

      // First load of a collection page: the app embed may already have asked
      // for exactly this page while the page was loading. Its request is this
      // one without perPage, which the server filled in from the store's page
      // size — so it is only reused when that setting is known and matches.
      // One use only: later refinements always ask again.
      var early = root.adsfEarly;
      root.adsfEarly = null;
      if (early && cfg.configLoaded && perPage === cfg.resultsPerPage) {
        var key = new URLSearchParams(sp);
        key.delete("perPage");
        if (key.toString() === early.key) {
          show(early.data);
          return;
        }
      }

      if (!grid.children.length) skeleton();
      request(cfg.proxy + "/search?" + sp.toString())
        .then(function (data) {
          if (!data) return;
          show(data);
        })
        .catch(function () {
          grid.setAttribute("aria-busy", "false");
          grid.innerHTML = '<p class="adsf-error">Search is temporarily unavailable.</p>';
        });
    }

    function show(data) {
      if (data.redirect) { location.href = data.redirect; return; }
      render(data);
    }

    function render(data) {
      grid.setAttribute("aria-busy", "false");
      lastFacets = data.facets || [];

      var m = data.total + " result" + (data.total === 1 ? "" : "s");
      if (state.term) m += ' for “' + esc(state.term) + '”';
      meta.innerHTML = m + (data.suggestion && data.total < 3
        ? ' — did you mean <a href="#" data-adsf-suggest="' + esc(data.suggestion) + '">' + esc(data.suggestion) + "</a>?"
        : "");
      var sug = meta.querySelector("[data-adsf-suggest]");
      if (sug) sug.addEventListener("click", function (e) {
        e.preventDefault();
        state.term = sug.getAttribute("data-adsf-suggest");
        state.page = 1;
        apply(true);
      });

      if (!data.hits.length) {
        grid.innerHTML = '<div class="adsf-empty"><p>No products found.</p>' +
          (hasActiveFilters() ? '<button type="button" data-adsf-clear>Clear all filters</button>' : "") + "</div>";
        var cl = grid.querySelector("[data-adsf-clear]");
        if (cl) cl.addEventListener("click", clearAll);
      } else {
        var cards = data.hits.map(function (p) { return card(p); });
        // Grid banners take a card slot at their 1-based position (page 1 only).
        if (state.page === 1 || !state.page) {
          (data.banners || [])
            .filter(function (b) { return b.placement === "grid"; })
            .sort(function (a, b) { return a.position - b.position; })
            .forEach(function (b) { cards.splice(Math.min(cards.length, b.position - 1), 0, bannerHtml(b, true)); });
        }
        grid.innerHTML = cards.join("");
        Array.prototype.forEach.call(grid.querySelectorAll("[data-adsf-hit]"), function (a) {
          a.addEventListener("click", function () { track(cfg.proxy, "click", state.term, a.getAttribute("data-adsf-hit")); });
        });
        if (cfg.quickAdd) bindQuickAdd();
        if (cfg.cardAction === "quick_view") bindQuickView();
        if (wishlistReady(cfg)) wishlistFeed(data.hits);
        applyMarketPricing(grid, cfg);
      }
      renderTopBanners(data.banners || []);

      renderChips();
      renderFacets(lastFacets);
      renderPagination(data.total);
      if (sortSel) sortSel.value = state.sort;
    }

    function card(p) {
      var canQuickAdd = cfg.quickAdd && p.available && p.variantCount === 1 && p.variantId;
      var canQuickView = cfg.cardAction === "quick_view";
      return '<article class="adsf-card' + (p.pinned ? " adsf-card--pinned" : "") + '" data-adsf-mp="' + esc(p.handle) + '">' +
        (wishlistReady(cfg) ? wishlistButton(p) : "") +
        '<a href="' + esc(shopUrl("products/" + p.handle)) + '" data-adsf-hit="' + esc(p.productId) + '">' +
        '<span class="adsf-card__media">' +
        (p.imageUrl
          ? '<img class="adsf-card__img" src="' + esc(p.imageUrl) + '" alt="' + esc(p.imageAlt || p.title) + '" loading="lazy" width="300" height="300">'
          : '<span class="adsf-card__noimg"></span>') +
        "</span>" +
        '<h3 class="adsf-card__title">' + esc(p.title) + "</h3>" +
        (cfg.showVendor && p.vendor ? '<div class="adsf-card__vendor">' + esc(p.vendor) + "</div>" : "") +
        '<div class="adsf-card__price">' + esc(priceRange(p, cfg)) + "</div>" +
        (p.available ? "" : '<span class="adsf-card__soldout">Sold out</span>') +
        "</a>" +
        (canQuickAdd
          ? '<button type="button" class="adsf-card__add' +
            (cfg.cardButtonFullWidth === false ? "" : " adsf-card__add--full") +
            '" data-adsf-add="' + esc(p.variantId) +
            '" data-adsf-add-product="' + esc(p.productId) +
            '" data-adsf-handle="' + esc(p.handle) + '">' +
            esc(addLabel(cfg)) + "</button>"
          : "") +
        (canQuickView
          ? '<button type="button" class="adsf-card__add adsf-card__qv' +
            (cfg.cardButtonFullWidth === false ? "" : " adsf-card__add--full") +
            '" data-adsf-qv="' + esc(p.handle) + '" data-adsf-qv-product="' + esc(p.productId) + '">' +
            (p.available ? "Quick view" : "View") + "</button>"
          : "") +
        "</article>";
    }

    function bindQuickView() {
      Array.prototype.forEach.call(grid.querySelectorAll("[data-adsf-qv]"), function (btn) {
        btn.addEventListener("click", function () {
          var productId = btn.getAttribute("data-adsf-qv-product");
          track(cfg.proxy, "click", state.term, productId);
          var handle = btn.getAttribute("data-adsf-qv");
          var openApp = function () {
            openQuickView(handle, cfg, function () {
              track(cfg.proxy, "add_to_cart", state.term, productId);
            });
          };
          if (cfg.quickViewSource !== "theme") return openApp();
          btn.disabled = true;
          openThemeQuickView(handle, btn).then(function (opened) {
            btn.disabled = false;
            if (!opened) openApp();
          });
        });
      });
    }

    var topBanner = null;
    function renderTopBanners(banners) {
      var top = (state.page === 1 || !state.page)
        ? banners.filter(function (b) { return b.placement === "top"; })
        : [];
      if (!top.length) {
        if (topBanner) { topBanner.remove(); topBanner = null; }
        return;
      }
      if (!topBanner) {
        topBanner = document.createElement("div");
        topBanner.className = "adsf-banners";
        grid.parentNode.insertBefore(topBanner, grid);
      }
      topBanner.innerHTML = top.map(function (b) { return bannerHtml(b, false); }).join("");
    }

    /**
     * Add to cart without leaving the results, by making the same request the
     * theme’s own product form makes — see the cart helpers at the top of this
     * file for why the shape of the request matters.
     */
    function bindQuickAdd() {
      Array.prototype.forEach.call(grid.querySelectorAll("[data-adsf-add]"), function (btn) {
        btn.addEventListener("click", function () {
          // Bound per button rather than delegated because the grid replaces its
          // buttons on every render, so there is nothing to leak.
          addToCartFromButton(btn, cfg, function () {
            track(cfg.proxy, "add_to_cart", state.term, btn.getAttribute("data-adsf-add-product"));
          });
        });
      });
    }

    function hasActiveFilters() {
      return Object.keys(state.filters).length > 0 || !!state.priceMin || !!state.priceMax;
    }

    function clearAll() {
      state.filters = {};
      state.priceMin = state.priceMax = null;
      state.page = 1;
      apply(true);
    }

    /**
     * One-click shortcuts the merchant defined ("Under 50", "New in").
     *
     * Rendered above the removable chips and only while nothing is narrowed:
     * once a shopper is filtering, the chips below are the controls that matter
     * and a second row of them is just noise.
     */
    function renderPresets() {
      if (!chips || hasActiveFilters()) return;
      var presets = (cfg.presets || []).slice(0, 12);
      if (!presets.length) return;
      presets.forEach(function (preset) {
        if (!preset || !preset.label || !preset.params) return;
        var b = el("button", "adsf-chip adsf-chip--preset");
        b.type = "button";
        b.textContent = preset.label;
        b.addEventListener("click", function () {
          var sp;
          try {
            sp = new URLSearchParams(String(preset.params).replace(/^[?&]/, ""));
          } catch (e) {
            return;
          }
          var filters = {};
          var min = null;
          var max = null;
          var sort = state.sort;
          sp.forEach(function (v, k) {
            if (k.indexOf("f.") === 0) (filters[k.slice(2)] = filters[k.slice(2)] || []).push(v);
            else if (k === "price.min") min = v;
            else if (k === "price.max") max = v;
            else if (k === "sort") sort = v;
          });
          state.filters = filters;
          state.priceMin = min;
          state.priceMax = max;
          state.sort = sort;
          state.page = 1;
          apply(true);
        });
        chips.appendChild(b);
      });
    }

    /** Removable chips for everything currently applied. */
    function renderChips() {
      if (!chips) return;
      chips.innerHTML = "";
      if (!hasActiveFilters()) {
        renderPresets();
        return;
      }

      // Reads as words rather than symbols: an open-ended range rendered as
      // "10-∞", which means nothing to a shopper.
      function priceChipLabel(min, max) {
        if (min && max) return "Price " + min + " to " + max;
        if (min) return "Price " + min + " and up";
        if (max) return "Price up to " + max;
        return "Price";
      }

      function chip(label, onRemove) {
        var b = el("button", "adsf-chip");
        b.type = "button";
        b.innerHTML = esc(label) + ' <span aria-hidden="true">×</span>';
        b.setAttribute("aria-label", "Remove filter " + label);
        b.addEventListener("click", onRemove);
        chips.appendChild(b);
      }

      Object.keys(state.filters).forEach(function (source) {
        var facet = lastFacets.filter(function (f) { return f.source === source; })[0];
        state.filters[source].forEach(function (value) {
          var labelled = facet && facet.values.filter(function (v) { return v.value === value; })[0];
          chip((facet ? facet.label + ": " : "") + (labelled ? labelled.label : value), function () {
            toggleFilter(source, value, false);
          });
        });
      });

      if (state.priceMin || state.priceMax) {
        chip(priceChipLabel(state.priceMin, state.priceMax), function () {
          state.priceMin = state.priceMax = null;
          state.page = 1;
          apply(true);
        });
      }

      var clear = el("button", "adsf-chip adsf-chip--clear");
      clear.type = "button";
      clear.textContent = "Clear all";
      clear.addEventListener("click", clearAll);
      chips.appendChild(clear);
    }

    function renderFacets(facets) {
      facetsInner.innerHTML = "";

      // Two separate questions, which used to be conflated into one.
      //
      // asDropdown: does the open panel FLOAT over the products? Only the
      //   toolbar does, and only there does opening one need to close the
      //   rest, because floating panels on one row cover each other.
      // startClosed: does a group begin collapsed? Everything except the
      //   layout whose entire promise is "always open". A sidebar that opens
      //   every group at once is a wall of every value in the catalog, which
      //   is exactly what it looked like.
      var asDropdown = layout === "topbar";
      var startClosed = layout !== "inline";

      facets.forEach(function (f) {
        // A facet with one value cannot narrow anything; hide it unless the
        // merchant asked to keep it (or a value of it is already selected).
        if (!cfg.showSingleValueFacets && f.displayAs !== "range" && f.values.length < 2 &&
            !(state.filters[f.source] || []).length) return;
        var group = el("div", "adsf-facet adsf-facet--" + (f.displayAs || "checkbox"));
        var heading = el("h4", "adsf-facet__title");
        var btn = el("button", "adsf-facet__toggle");
        btn.type = "button";
        btn.setAttribute("aria-expanded", startClosed ? "false" : "true");
        btn.textContent = f.label;
        heading.appendChild(btn);
        group.appendChild(heading);

        var bodyWrap = el("div", "adsf-facet__body");
        bodyWrap.hidden = startClosed;
        btn.addEventListener("click", function () {
          var open = btn.getAttribute("aria-expanded") === "true";
          // One open at a time in the toolbar: two overlapping panels on the
          // same row cover each other.
          if (asDropdown && !open) closeAllFacets();
          btn.setAttribute("aria-expanded", String(!open));
          bodyWrap.hidden = open;
        });

        if (f.displayAs === "range") {
          bodyWrap.appendChild(rangeFacet(f));
        } else if (f.displayAs === "dropdown") {
          bodyWrap.appendChild(dropdownFacet(f));
        } else {
          bodyWrap.appendChild(listFacet(f));
        }
        group.appendChild(bodyWrap);
        facetsInner.appendChild(group);
      });
    }

    /** Collapse every open facet panel. Only meaningful in the toolbar. */
    function closeAllFacets() {
      var open = facetsInner.querySelectorAll(
        '.adsf-facet__toggle[aria-expanded="true"]',
      );
      Array.prototype.forEach.call(open, function (b) {
        b.setAttribute("aria-expanded", "false");
        var body = b.closest(".adsf-facet");
        body = body && body.querySelector(".adsf-facet__body");
        if (body) body.hidden = true;
      });
    }

    function rangeFacet(f) {
      var wrap = el("div", "adsf-facet__range");
      var lo = Math.floor(f.min != null ? f.min : 0);
      var hi = Math.ceil(f.max != null ? f.max : 0);

      var min = el("input", "adsf-facet__num");
      min.type = "number"; min.min = lo; min.max = hi;
      min.placeholder = String(lo);
      min.value = state.priceMin || "";
      min.setAttribute("aria-label", f.label + " minimum");

      var max = el("input", "adsf-facet__num");
      max.type = "number"; max.min = lo; max.max = hi;
      max.placeholder = String(hi);
      max.value = state.priceMax || "";
      max.setAttribute("aria-label", f.label + " maximum");

      // A slider for the upper bound: most price filtering is "under X", and
      // dragging beats typing on a phone.
      var slider = el("input", "adsf-facet__slider");
      slider.type = "range";
      slider.min = String(lo); slider.max = String(hi);
      slider.value = String(state.priceMax || hi);
      slider.setAttribute("aria-label", f.label + " maximum");
      slider.addEventListener("input", function () { max.value = slider.value; });
      slider.addEventListener("change", function () {
        state.priceMax = slider.value === String(hi) ? null : slider.value;
        state.page = 1;
        apply(true);
      });

      // "change" rather than "input": it fires on blur and on Enter, so a
      // half-typed number never triggers a request, and the merchant never
      // needed a button to say "I meant it".
      function commitRange() {
        var nextMin = min.value || null;
        var nextMax = max.value || null;
        if (nextMin === state.priceMin && nextMax === state.priceMax) return;
        state.priceMin = nextMin;
        state.priceMax = nextMax;
        state.page = 1;
        apply(true);
      }
      min.addEventListener("change", commitRange);
      max.addEventListener("change", commitRange);
      // Enter inside a number field submits the surrounding form in some
      // themes, which would reload the page and lose the filter state.
      function onKey(e) {
        if (e.key !== "Enter") return;
        e.preventDefault();
        commitRange();
      }
      min.addEventListener("keydown", onKey);
      max.addEventListener("keydown", onKey);

      var row = el("div", "adsf-facet__rangerow");
      row.appendChild(min);
      row.appendChild(el("span", "adsf-facet__dash", "–"));
      row.appendChild(max);
      var style = cfg.priceFilterStyle || "both";
      if (style !== "slider" || hi <= lo) wrap.appendChild(row);
      if (hi > lo && style !== "inputs") wrap.appendChild(slider);
      return wrap;
    }

    /** One select per facet: compact, single choice. */
    function dropdownFacet(f) {
      var wrap = el("div", "adsf-facet__values");
      var sel = el("select", "adsf-facet__select");
      sel.setAttribute("aria-label", f.label);
      var current = (state.filters[f.source] || [])[0] || "";
      sel.innerHTML = '<option value="">All</option>' + f.values.map(function (v) {
        return '<option value="' + esc(v.value) + '"' + (v.value === current ? " selected" : "") + ">" +
          esc(v.label) + (cfg.showFacetCounts === false ? "" : " (" + v.count + ")") + "</option>";
      }).join("");
      sel.addEventListener("change", function () {
        if (sel.value) state.filters[f.source] = [sel.value];
        else delete state.filters[f.source];
        state.page = 1;
        apply(true);
      });
      wrap.appendChild(sel);
      return wrap;
    }

    // How many values a facet shows before it needs "show more". Fifty open
    // checkboxes per facet, six facets deep, is a sidebar nobody reads.
    var FACET_VISIBLE = 8;
    // Above this, scanning the list is slower than typing what you want.
    var FACET_SEARCHABLE = 12;

    function listFacet(f) {
      var wrap = el("div", "adsf-facet__values");
      var list = el("ul", "adsf-facet__list");
      var selected = state.filters[f.source] || [];
      var rows = [];

      // Selected values first: after narrowing, what you chose must not be
      // hidden behind "show more".
      var ordered = f.values.slice().sort(function (a, b) {
        var aSel = selected.indexOf(a.value) >= 0 ? 0 : 1;
        var bSel = selected.indexOf(b.value) >= 0 ? 0 : 1;
        return aSel - bSel;
      });

      ordered.forEach(function (v, index) {
        var li = el("li", "adsf-facet__item" + (f.displayAs === "swatch" ? " adsf-facet__item--swatch" : "") +
          (f.displayAs === "button" ? " adsf-facet__item--button" : ""));
        // Unique per row, not derived from the value.
        //
        // Stripping non-alphanumerics collapsed "Red" and "Red!" (and "X L" and
        // "XL") to the same id, so the <label> pointed at the wrong checkbox and
        // clicking one toggled the other.
        var id = "adsf_" + facetUid++;
        var checked = selected.indexOf(v.value) >= 0;
        var cb = el("input");
        cb.type = "checkbox"; cb.id = id; cb.checked = checked; cb.value = v.value;
        cb.addEventListener("change", function () { toggleFilter(f.source, v.value, cb.checked); });
        var lbl = el("label");
        lbl.setAttribute("for", id);
        if (f.displayAs === "swatch") {
          lbl.innerHTML = '<span class="adsf-swatch" style="' + swatchStyle(v.value, v, cfg) + '" title="' + esc(v.label) + '"></span>';
        }
        var count = cfg.showFacetCounts === false
          ? ""
          : ' <span class="adsf-facet__count">' + v.count + "</span>";
        lbl.insertAdjacentHTML("beforeend", '<span class="adsf-facet__label">' + esc(v.label) + "</span>" + count);
        li.appendChild(cb); li.appendChild(lbl);
        list.appendChild(li);
        rows.push({ li: li, text: String(v.label || v.value).toLowerCase(), index: index });
      });

      // Type to narrow the list. Only where it earns its space: on a facet with
      // five values a search box is noise.
      var query = "";
      var expanded = false;

      if (f.values.length > FACET_SEARCHABLE) {
        var finder = el("input", "adsf-facet__find");
        finder.type = "search";
        finder.placeholder = "Filter " + f.label.toLowerCase();
        finder.setAttribute("aria-label", "Filter " + f.label + " options");
        finder.addEventListener("input", function () {
          query = finder.value.trim().toLowerCase();
          // Typing is an explicit request to see everything that matches.
          if (query) expanded = true;
          applyVisibility();
        });
        wrap.appendChild(finder);
      }

      wrap.appendChild(list);

      var more = null;
      if (f.values.length > FACET_VISIBLE) {
        more = el("button", "adsf-facet__more");
        more.type = "button";
        more.addEventListener("click", function () {
          expanded = !expanded;
          applyVisibility();
        });
        wrap.appendChild(more);
      }

      function applyVisibility() {
        var shown = 0;
        rows.forEach(function (row) {
          var matches = !query || row.text.indexOf(query) >= 0;
          var withinLimit = expanded || shown < FACET_VISIBLE;
          var visible = matches && withinLimit;
          row.li.hidden = !visible;
          if (matches) shown++;
        });
        if (more) {
          var hiddenCount = Math.max(0, shown - FACET_VISIBLE);
          more.hidden = !expanded && hiddenCount === 0;
          more.textContent = expanded ? "Show less" : "Show " + hiddenCount + " more";
          more.setAttribute("aria-expanded", String(expanded));
        }
      }

      applyVisibility();
      return wrap;
    }

    /**
     * Pagination as real links.
     *
     * Buttons cannot be crawled, opened in a new tab, or middle-clicked. The
     * click handler still keeps navigation in-page for anyone using a mouse.
     */
    function renderPagination(total) {
      var pages = Math.max(1, Math.ceil(total / perPage));
      if (pages <= 1) { pagination.innerHTML = ""; return; }

      function href(p) {
        var s = Object.assign({}, state, { page: p });
        var sp = toParams(s);
        return location.pathname + (sp.toString() ? "?" + sp.toString() : "");
      }

      var html = "";
      if (state.page > 1) html += '<a href="' + esc(href(state.page - 1)) + '" rel="prev" data-p="' + (state.page - 1) + '">‹ Prev</a>';
      for (var p = Math.max(1, state.page - 2); p <= Math.min(pages, state.page + 2); p++) {
        html += '<a href="' + esc(href(p)) + '" data-p="' + p + '"' + (p === state.page ? ' aria-current="page"' : "") + ">" + p + "</a>";
      }
      if (state.page < pages) html += '<a href="' + esc(href(state.page + 1)) + '" rel="next" data-p="' + (state.page + 1) + '">Next ›</a>';
      pagination.innerHTML = html;

      Array.prototype.forEach.call(pagination.querySelectorAll("[data-p]"), function (a) {
        a.addEventListener("click", function (e) {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // let the browser do it
          e.preventDefault();
          state.page = parseInt(a.getAttribute("data-p"), 10);
          apply(true);
          root.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
    }

    function toggleFilter(source, value, on) {
      var arr = (state.filters[source] || []).slice();
      if (on) { if (arr.indexOf(value) < 0) arr.push(value); }
      else { arr = arr.filter(function (v) { return v !== value; }); }
      if (arr.length) state.filters[source] = arr; else delete state.filters[source];
      state.page = 1;
      apply(true);
    }

    function apply(push) {
      syncUrl(push);
      fetchResults();
      if (cfg.scrollOnFilter && grid && grid.getBoundingClientRect().top < 0) {
        try { grid.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (e) { grid.scrollIntoView(); }
      }
    }

    // --- mobile drawer, with a focus trap ---------------------------------
    var lastFocused = null;
    function focusables() {
      return facetsPanel.querySelectorAll(
        'button, input, select, a[href], [tabindex]:not([tabindex="-1"])',
      );
    }
    function openDrawer(open) {
      facetsPanel.classList.toggle("is-open", open);
      if (backdrop) backdrop.hidden = !open;
      if (filterToggle) filterToggle.setAttribute("aria-expanded", String(open));
      facetsPanel.setAttribute("aria-modal", String(open));
      document.body.style.overflow = open ? "hidden" : "";
      if (open) {
        lastFocused = document.activeElement;
        var f = focusables();
        if (f.length) f[0].focus();
      } else if (lastFocused && lastFocused.focus) {
        lastFocused.focus();
      }
    }
    if (filterToggle) filterToggle.addEventListener("click", function () { openDrawer(!facetsPanel.classList.contains("is-open")); });
    if (backdrop) backdrop.addEventListener("click", function () { openDrawer(false); });
    var facetsClose = facetsPanel.querySelector("[data-adsf-facets-close]");
    if (facetsClose) facetsClose.addEventListener("click", function () { openDrawer(false); });
    // The backdrop already closes the drawer, but it only exists while the
    // drawer is open and it does not cover a theme header pinned above it.
    // This catches every other outside click.
    document.addEventListener("click", function (e) {
      if (!facetsPanel.classList.contains("is-open")) return;
      var t = e.target && e.target.nodeType === 1 ? e.target : null;
      if (!t || facetsPanel.contains(t)) return;
      if (filterToggle && filterToggle.contains(t)) return;
      openDrawer(false);
    });

    // Keyboard users must be able to leave the drawer, and must not tab out of
    // it into the page behind while it is covering the screen.
    facetsPanel.addEventListener("keydown", function (e) {
      if (!facetsPanel.classList.contains("is-open")) return;
      if (e.key === "Escape") { openDrawer(false); return; }
      if (e.key !== "Tab") return;
      var f = focusables();
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    if (sortSel) sortSel.addEventListener("change", function () { state.sort = sortSel.value; state.page = 1; apply(true); });

    window.addEventListener("popstate", function () {
      state = readState();
      if (sortSel) sortSel.value = state.sort;
      fetchResults();
    });

    fetchResults();
  }

  // =======================================================================
  //  3. Recommendation rail
  // =======================================================================
  function initRecommendations(root, globalCfg) {
    if (!claim(root)) return;
    var cfg = Object.assign({}, globalCfg || {}, {
      proxy: root.getAttribute("data-proxy") || (globalCfg && globalCfg.proxy) || "/apps/anotherdev-search",
      moneyFormat: root.getAttribute("data-money-format") || (globalCfg && globalCfg.moneyFormat),
    });
    var kind = root.getAttribute("data-kind") || "related";
    var productId = root.getAttribute("data-product-id") || "";
    var collection = root.getAttribute("data-collection") || "";
    var limit = parseInt(root.getAttribute("data-limit") || "8", 10);
    var track_ = root.querySelector("[data-adsf-rec-track]") || root;

    // A product page is where "recently viewed" is worth recording: it is the
    // strongest statement of interest a shopper makes without buying.
    if (productId) rememberViewed(productId);

    var qs = "kind=" + encodeURIComponent(kind) + "&limit=" + limit +
      (productId ? "&productId=" + encodeURIComponent(productId) : "") +
      (collection ? "&collection=" + encodeURIComponent(collection) : "");

    // The personalised rail is built from what THIS shopper has looked at, so
    // the ids travel with the request. Nothing is stored server-side.
    if (kind === "personalized") {
      var seen = recentlyViewed();
      if (seen.length) qs += "&seen=" + encodeURIComponent(seen.join(","));
    }

    fetch(cfg.proxy + "/recommend?" + qs, { headers: { Accept: "application/json" } })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var products = (data && data.products) || [];
        // An empty rail should collapse, not leave a titled empty box.
        if (!products.length) { root.hidden = true; return; }
        track_.innerHTML = products.map(function (p) {
          return '<a class="adsf-rec__card" href="/products/' + esc(p.handle) + '" data-adsf-rec-hit="' + esc(p.productId) + '">' +
            (p.imageUrl ? '<img src="' + esc(p.imageUrl) + '" alt="" loading="lazy">' : '<span class="adsf-card__noimg"></span>') +
            '<span class="adsf-rec__title">' + esc(p.title) + "</span>" +
            '<span class="adsf-rec__price">' + esc(priceRange(p, cfg)) + "</span>" +
            "</a>";
        }).join("");
        Array.prototype.forEach.call(track_.querySelectorAll("[data-adsf-rec-hit]"), function (a) {
          a.addEventListener("click", function () {
            track(cfg.proxy, "click", "", a.getAttribute("data-adsf-rec-hit"));
          });
        });
      })
      .catch(function () { root.hidden = true; });
  }

  // =======================================================================
  //  4. Auto-attach to the theme's existing search box
  // =======================================================================
  function attachAutocomplete(input, cfg) {
    if (input.getAttribute("data-adsf-attached")) return;
    input.setAttribute("data-adsf-attached", "1");

    var spotlight = cfg.panelStyle === "spotlight";
    var request = makeSequencer();

    var backdrop = null;
    if (spotlight) {
      backdrop = el("div", "adsf-backdrop");
      backdrop.hidden = true;
      document.body.appendChild(backdrop);
      // No click handler: the backdrop is pointer-events:none so the input
      // underneath stays usable. Clicking away is handled on document below.
    }

    var dropdown = el("div", "adsf-dropdown" + (spotlight ? " adsf-dropdown--spotlight" : ""));
    dropdown.hidden = true;
    dropdown.style.position = "fixed";
    dropdown.style.zIndex = "100000";
    document.body.appendChild(dropdown);

    var ctx = { items: [] };
    ctx.close = function () {
      dropdown.hidden = true;
      dropdown.innerHTML = "";
      ctx.items = [];
      ctx.activeIndex = -1;
      if (backdrop) backdrop.hidden = true;
      input.classList.remove("adsf-input-raised");
      document.body.classList.remove("adsf-active");
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    };
    ctx.cfg = cfg;
    bindCombobox(input, dropdown, ctx);

    // Viewport coordinates only. Adding scrollX/scrollY to a fixed-position
    // element would double-count the scroll offset and walk the panel off
    // screen; with position:fixed the rect alone is already correct, and the
    // scroll listener keeps it glued to a header that moves or reflows.
    function place() {
      var r = input.getBoundingClientRect();
      var isRich = dropdown.classList.contains("adsf-dropdown--rich");
      var w = isRich ? Math.min(640, window.innerWidth * 0.92) : Math.max(300, r.width);
      dropdown.style.width = w + "px";
      var left = Math.min(r.left, window.innerWidth - w - 8);
      dropdown.style.left = Math.max(8, left) + "px";
      dropdown.style.top = (r.bottom + 6) + "px";
      // Never run past the bottom of the window; the panel scrolls instead.
      dropdown.style.maxHeight = Math.max(220, window.innerHeight - r.bottom - 24) + "px";
    }

    function open() {
      if (backdrop) backdrop.hidden = false;
      dropdown.hidden = false;
      // Best effort at lifting the input above the dim layer so it reads as
      // focused. If an ancestor creates a stacking context this has no
      // effect, which is why the backdrop is also pointer-events:none.
      input.classList.add("adsf-input-raised");
      input.setAttribute("aria-expanded", "true");
      // Hide the theme's OWN predictive-search results so the two panels don't
      // stack/overlap (CSS in the stylesheet targets common theme containers).
      document.body.classList.add("adsf-active");
    }

    function render(data, term) {
      if (!data) return;
      ctx.items = populateDropdown(dropdown, data, term, cfg);
      ctx.activeIndex = -1;
      place();
      open();
      ctx.announce(ctx.items.length, term);
    }

    function fetchTerm(term) {
      var q = term ? encodeURIComponent(term) : "";
      request(cfg.proxy + "/autocomplete?q=" + q + "&limit=" + (term ? cfg.maxSuggestions : 8))
        .then(function (d) { render(d, term); })
        .catch(function () {});
    }

    var run = debounce(function () {
      var term = input.value.trim();
      if (term.length < cfg.minChars) {
        if (!term && cfg.showRecs) fetchTerm("");
        else ctx.close();
        return;
      }
      fetchTerm(term);
    }, 150);

    input.addEventListener("input", run);
    input.addEventListener("focus", function () {
      if (!input.value.trim() && cfg.showRecs) fetchTerm("");
    });

    /**
     * Send Enter to OUR results page.
     *
     * Without this, submitting the theme's search form went to the theme's own
     * /search — so a shopper who pressed Enter left the app's search entirely
     * and saw the basic results the app exists to replace.
     */
    var form = input.form || input.closest("form");
    // Bind once per FORM, not once per input. A theme with a desktop and a
    // mobile box in one form got a handler per input, each closing over its own
    // value, so a stale box could win and search for something never typed.
    if (form && !form.getAttribute("data-adsf-form")) {
      form.setAttribute("data-adsf-form", "1");
      form.addEventListener("submit", function (e) {
        var boxes = form.querySelectorAll(ADSF_SEARCH_SELECTOR);
        var chosen = null;
        for (var i = 0; i < boxes.length; i++) {
          if (boxes[i] === document.activeElement) { chosen = boxes[i]; break; }
          if (!chosen && String(boxes[i].value || "").trim()) chosen = boxes[i];
        }
        var term = String((chosen || input).value || "").trim();
        if (cfg.searchTakeover === false) { rememberSearch(term); return; }
        if (goToResults(cfg, term)) e.preventDefault();
      });
    }

    attachVoiceSearch(input, "floating", cfg, function () {
      run();
    });
    attachImageSearch(input, "floating", cfg, function (data) {
      render(data, "");
    });

    var reposition = rafThrottle(function () { if (!dropdown.hidden) place(); });
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    document.addEventListener("click", function (e) {
      // The mic sits over the theme's input, so a click on it must not be read
      // as a click away from the panel.
      if (e.target !== input && !dropdown.contains(e.target) &&
          !(e.target.closest && e.target.closest(".adsf-voice"))) ctx.close();
    });
  }

  /**
   * Search by photo.
   *
   * A shopper who has seen something and cannot name it has no way to search for
   * it — this gives them one. The button is only rendered once the server has
   * confirmed the shop can actually serve it (Pro, a multimodal provider, and
   * pgvector), so it never appears as a control that does nothing.
   *
   * The photo is downscaled in the browser before it is sent: a modern phone
   * camera produces several megabytes, the model uses a fraction of that, and
   * the shopper is on mobile data.
   */
  var visualAvailable = null;
  function checkVisualSearch(cfg) {
    // Tri-state on purpose: null means "not asked yet", so an explicit false is
    // remembered and the shop is not probed again on every focus.
    if (visualAvailable === true || visualAvailable === false) {
      return Promise.resolve(visualAvailable);
    }
    return fetch(cfg.proxy + "/visual", { headers: { Accept: "application/json" } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        visualAvailable = !!(d && d.available);
        return visualAvailable;
      })
      .catch(function () {
        visualAvailable = false;
        return false;
      });
  }

  /** Downscale to at most `max` on the long edge and re-encode as JPEG. */
  function shrinkImage(file, max) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var scale = Math.min(1, max / Math.max(img.width, img.height));
          var canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        } catch (e) {
          reject(e);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("unreadable image"));
      };
      img.src = url;
    });
  }

  function attachImageSearch(input, mode, cfg, render) {
    if (input.getAttribute("data-adsf-visual")) return;
    input.setAttribute("data-adsf-visual", "1");

    checkVisualSearch(cfg).then(function (ok) {
      if (!ok) return;

      var file = el("input");
      file.type = "file";
      file.accept = "image/*";
      // `capture` opens the camera directly on a phone, which is where this is
      // used; on a desktop the attribute is ignored and it is a file picker.
      file.setAttribute("capture", "environment");
      file.className = "adsf-visually-hidden";

      var btn = el("button", "adsf-camera" + (mode === "floating" ? " adsf-camera--floating" : ""));
      btn.type = "button";
      btn.setAttribute("aria-label", "Search with a photo");
      btn.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">' +
        '<rect x="2" y="5" width="16" height="12" rx="2" stroke="currentColor" stroke-width="2"/>' +
        '<circle cx="10" cy="11" r="3" stroke="currentColor" stroke-width="2"/>' +
        '<path d="M7 5l1.2-2h3.6L13 5" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';

      if (mode === "floating") {
        document.body.appendChild(btn);
        var place = function () {
          var r = input.getBoundingClientRect();
          var visible = r.width > 150 && r.height > 20 && r.bottom > 0 && r.top < window.innerHeight;
          btn.hidden = !visible;
          if (!visible) return;
          btn.style.top = r.top + (r.height - 28) / 2 + "px";
          // Sits inboard of the microphone, which claims the rightmost slot.
          btn.style.left = r.right - 66 + "px";
        };
        place();
        var reposition = rafThrottle(place);
        window.addEventListener("resize", reposition);
        window.addEventListener("scroll", reposition, true);
      } else if (input.parentNode) {
        input.parentNode.insertBefore(btn, input.nextSibling);
      } else {
        return;
      }
      document.body.appendChild(file);

      btn.addEventListener("click", function () { file.click(); });

      file.addEventListener("change", function () {
        var chosen = file.files && file.files[0];
        if (!chosen) return;
        btn.classList.add("is-busy");
        shrinkImage(chosen, 640)
          .then(function (dataUrl) {
            return fetch(cfg.proxy + "/visual", {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({ image: dataUrl, limit: cfg.maxSuggestions || 8 }),
            });
          })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            render({
              products: (d && d.products) || [],
              suggestions: [],
              collections: [],
              pages: [],
              // Tells the panel this is a photo result, so it does not label an
              // empty term as "Popular products" and offer recent searches.
              visual: true,
            });
          })
          .catch(function () {
            // Nothing to show and nothing to explain — the shopper still has the
            // box they were typing in.
          })
          .then(function () {
            btn.classList.remove("is-busy");
            // Let the same photo be picked twice in a row.
            file.value = "";
          });
      });
    });
  }

  var ADSF_SEARCH_SELECTOR =
    'input[type="search"], input[name="q"], form[action*="/search"] input[type="text"], form[action$="/search"] input, [role="search"] input, [class*="earch"] input[type="text"]';

  function scanAndAttach(cfg, rootEl) {
    var inputs = (rootEl || document).querySelectorAll(ADSF_SEARCH_SELECTOR);
    Array.prototype.forEach.call(inputs, function (input) {
      if (input.closest("[data-adsf-searchbar]")) return; // our own bar
      if (input.getAttribute("data-adsf-input") != null) return;
      if (input.getAttribute("data-adsf-attached")) return;
      attachAutocomplete(input, cfg);
    });
  }

  function autoAttachSearch(cfg) {
    scanAndAttach(cfg);

    // Many themes render the search input only when the header search ICON is
    // clicked (a drawer/modal opens). Watch the DOM and attach the moment a
    // search box appears, so instant search "just works" from the search icon.
    if (window.MutationObserver && !window.__adsfObserving) {
      window.__adsfObserving = true;
      var pending = false;
      var mo = new MutationObserver(function () {
        // Themes mutate constantly; coalesce into one scan per frame rather than
        // scanning per mutation record.
        if (pending) return;
        pending = true;
        requestAnimationFrame(function () {
          pending = false;
          scanAndAttach(cfg, document);
        });
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }

    document.addEventListener(
      "focusin",
      function (e) {
        if (e.target && e.target.matches && e.target.matches(ADSF_SEARCH_SELECTOR)) {
          scanAndAttach(cfg, document);
        }
      },
      true,
    );
  }

  // =======================================================================
  //  Collection facets over the THEME’s own grid
  // =======================================================================
  //
  // Renders our facet UI and lets the theme keep rendering its product cards.
  //
  // How: facet values and counts come from our index, but a selection is
  // expressed as Shopify’s native storefront filter params and handed back to
  // the theme through the Section Rendering API. The theme re-renders its own
  // section, with its own cards, in its own Liquid context.
  //
  // The trade-off is real: this path can only express what Shopify’s native
  // filtering understands, and those params are ignored unless the merchant has
  // enabled the matching filters under Storefront filters. It also cannot apply
  // synonyms, typo tolerance or merchandising — none of which matter here,
  // because a collection page has no search term to be relevant to.

  // The Shopify param a facet maps to, or null when there is no equivalent.
  function paramForSource(source) {
    if (source === "vendor") return "filter.p.vendor";
    if (source === "productType") return "filter.p.product_type";
    if (source === "tag") return "filter.p.tag";
    if (source === "availability") return "filter.v.availability";
    if (source === "price") return "filter.v.price.gte";
    if (source.indexOf("option:") === 0) {
      return "filter.v.option." + source.slice(7).toLowerCase();
    }
    if (source.indexOf("metafield:") === 0) return "filter.p.m." + source.slice(10);
    return null;
  }

  /**
   * The filter params this storefront actually supports.
   *
   * Section Rendering only applies filters the merchant has enabled under
   * Storefront filters; anything else is silently ignored, so a facet we render
   * for it looks broken. The theme prints its own enabled filters as inputs
   * named filter.*, so reading those tells us exactly what will work.
   *
   * Returns null when the theme exposes none, which means "cannot tell" rather
   * than "none supported" — we show everything rather than hide the whole bar.
   */
  function themeFilterParams() {
    var found = {};
    var n = 0;
    var nodes = document.querySelectorAll('[name^="filter."]');
    Array.prototype.forEach.call(nodes, function (el) {
      var name = el.getAttribute("name") || "";
      // Price arrives as filter.v.price.gte / .lte; treat them as one.
      var key = name.indexOf("filter.v.price") === 0 ? "filter.v.price.gte" : name;
      if (!found[key]) { found[key] = true; n++; }
    });
    return n ? found : null;
  }

  // Our facet source -> Shopify storefront filter parameter.
  function shopifyFilterParams(state) {
    var sp = new URLSearchParams();
    Object.keys(state.filters).forEach(function (source) {
      (state.filters[source] || []).forEach(function (v) {
        if (source === "vendor") sp.append("filter.p.vendor", v);
        else if (source === "productType") sp.append("filter.p.product_type", v);
        else if (source === "tag") sp.append("filter.p.tag", v);
        else if (source === "availability") {
          sp.append("filter.v.availability", v === "in_stock" ? "1" : "0");
        } else if (source.indexOf("option:") === 0) {
          sp.append("filter.v.option." + source.slice(7).toLowerCase(), v);
        } else if (source.indexOf("metafield:") === 0) {
          sp.append("filter.p.m." + source.slice(10), v);
        }
      });
    });
    if (state.priceMin) sp.set("filter.v.price.gte", state.priceMin);
    if (state.priceMax) sp.set("filter.v.price.lte", state.priceMax);
    if (state.sort) sp.set("sort_by", state.sort);
    return sp;
  }

  // The theme section wrapping the grid, e.g. shopify-section-template--1__grid.
  function sectionIdFor(node) {
    var wrap = node && node.closest ? node.closest("[id^='shopify-section-']") : null;
    if (!wrap) return null;
    return { id: wrap.id.replace(/^shopify-section-/, ""), el: wrap };
  }

  /**
   * How many products a rendered grid contains.
   *
   * Counted structurally rather than by class name: a product is commonly an
   * <li class="grid__item"> wrapping a .card-wrapper, and a combined class
   * selector counted the same product two or three times.
   */
  function countProducts(root) {
    if (!root) return 0;
    // Direct children holding a product link. Counting by class name matched
    // nested wrappers and reported two or three per product.
    var n = productChildCount(root);
    if (n) return n;
    // Some themes wrap the items one level deeper than the node we swapped.
    for (var i = 0; i < root.children.length; i++) {
      n = productChildCount(root.children[i]);
      if (n > 1) return n;
    }
    return root.querySelectorAll(PRODUCT_LINK).length ? 1 : 0;
  }

  /**
   * Hide the theme’s own filter UI, whatever it is called.
   *
   * The CSS list of known containers (.facets-container, #FacetFiltersForm …)
   * only covers themes someone tested. Every theme that supports storefront
   * filtering renders inputs named filter.*, so the smallest element wrapping
   * those is the filter UI. Guarded so it can never hide the grid itself —
   * that mistake is what made the search box disappear once already.
   */
  function hideThemeFacets(grid) {
    var inputs = document.querySelectorAll('[name^="filter."]');
    Array.prototype.forEach.call(inputs, function (input) {
      var node = input.closest("form") || input.parentNode;
      if (!node || node.nodeType !== 1) return;
      if (node.hasAttribute && node.hasAttribute("data-adsf-themegrid")) return;
      if (node.contains && grid && node.contains(grid)) return; // holds the products
      if (node.querySelector && node.querySelector("[data-adsf-themegrid]")) return;
      node.setAttribute("data-adsf-hidden-facets", "");
    });
  }

  /**
   * Force the theme’s collection grid to a column count, when asked to.
   *
   * Re-applied after every swap, not just once: the grid element is replaced
   * wholesale by the Section Rendering response, so a class set on the
   * original node is gone the first time a filter is used.
   */
  function applyCollectionColumns(cfg, node) {
    if (!node) return;
    // The shell places its children explicitly, so the grid needs a hook of
    // its own. Set here rather than once at init because the Section
    // Rendering response replaces this element outright.
    node.classList.add("adsf-themegrid__products");
    if (!cfg || !cfg.collectionColumnsEnabled) return;
    node.classList.add("adsf-collection-cols");
    node.style.setProperty("--adsf-coll-cols", String(cfg.collectionColumns || 4));
    node.style.setProperty(
      "--adsf-coll-cols-mobile",
      String(cfg.collectionColumnsMobile || 2),
    );
  }

  function initThemeGridFacets(cfg, handle, grid, preloadedFacets) {
    var section = sectionIdFor(grid);
    if (!section) return false;
    if (document.querySelector("[data-adsf-themegrid]")) return false;

    // Honour the merchant's Filter layout choice instead of always going
    // horizontal. "sidebar" wraps the theme's grid in two columns so the
    // filters sit beside it, open, the way most storefronts present them.
    var layout = cfg.filterLayout || "sidebar";
    applyCollectionColumns(cfg, grid);
    var panel = el(
      "div",
      "adsf-app adsf-themegrid adsf-app--filters-" + layout,
    );
    panel.setAttribute("data-adsf-themegrid", "");
    panel.innerHTML =
      '<div class="adsf-app__topbar">' +
      '<button type="button" class="adsf-app__filter-toggle" data-adsf-filter-toggle aria-expanded="false">Filters</button>' +
      '<div class="adsf-app__meta" data-adsf-meta aria-live="polite"></div>' +
      '<label class="adsf-app__sort"><span class="adsf-visually-hidden">Sort by</span>' +
      '<select data-adsf-sort>' +
      '<option value="">Featured</option>' +
      '<option value="best-selling">Best selling</option>' +
      '<option value="title-ascending">Alphabetically, A-Z</option>' +
      '<option value="title-descending">Alphabetically, Z-A</option>' +
      '<option value="price-ascending">Price, low to high</option>' +
      '<option value="price-descending">Price, high to low</option>' +
      '<option value="created-descending">Date, new to old</option>' +
      '<option value="created-ascending">Date, old to new</option>' +
      "</select></label>" +
      "</div>" +
      '<div class="adsf-app__chips" data-adsf-chips></div>' +
      '<aside class="adsf-facets" data-adsf-facets aria-label="Filters">' +
      '<div class="adsf-facets__head"><span class="adsf-facets__heading">Filters</span><button type="button" class="adsf-facets__close" data-adsf-facets-close aria-label="Close filters">&times;</button></div>' +
      '<div class="adsf-facets__inner" data-adsf-facets-inner></div></aside>';
    // Mounted inside the theme's page container, next to the grid, so it
    // inherits page width and padding. Inserting before the whole section
    // put it outside that container and it ran full-bleed.
    if (layout === "sidebar") {
      // Wrap the grid so filters can sit in their own column beside it.
      // Sidebar only: "inline" promises facets stacked ABOVE the grid, and
      // sharing this branch made it a second, identical sidebar.
      var shell = el("div", "adsf-themegrid__shell");
      if (cfg.collectionWidthEnabled) {
        // Overriding the theme’s container rather than living inside it.
        shell.classList.add("adsf-themegrid__shell--width");
        shell.style.setProperty(
          "--adsf-coll-max",
          (cfg.collectionMaxWidth || 1400) + "px",
        );
        shell.style.setProperty(
          "--adsf-coll-pad",
          (cfg.collectionSidePadding == null ? 24 : cfg.collectionSidePadding) + "px",
        );
      }
      grid.parentNode.insertBefore(shell, grid);
      shell.appendChild(panel);
      shell.appendChild(grid);
    } else {
      grid.parentNode.insertBefore(panel, grid);
    }
    document.body.classList.add("adsf-collection-active");

    var facetsInner = panel.querySelector("[data-adsf-facets-inner]");
    var meta = panel.querySelector("[data-adsf-meta]");
    var state = { filters: {}, priceMin: null, priceMax: null, sort: "" };

    // Seed from the URL so a shared or reloaded filtered page stays filtered.
    var current = new URLSearchParams(location.search);
    current.forEach(function (v, k) {
      if (k.indexOf("f.") === 0) {
        var src = k.slice(2);
        (state.filters[src] = state.filters[src] || []).push(v);
      }
    });
    state.priceMin = current.get("price.min");
    state.priceMax = current.get("price.max");

    function renderTheme() {
      var shop = shopifyFilterParams(state);
      // Our own params go in the address bar so the facet state survives a
      // reload; Shopify’s go to the section request.
      var mine = new URLSearchParams();
      Object.keys(state.filters).forEach(function (src) {
        state.filters[src].forEach(function (v) { mine.append("f." + src, v); });
      });
      if (state.priceMin) mine.set("price.min", state.priceMin);
      if (state.priceMax) mine.set("price.max", state.priceMax);
      var merged = new URLSearchParams(shop.toString());
      mine.forEach(function (v, k) { merged.append(k, v); });
      history.replaceState(null, "", location.pathname + (merged.toString() ? "?" + merged : ""));

      grid.setAttribute("aria-busy", "true");
      fetch(location.pathname + "?section_id=" + encodeURIComponent(section.id) + (shop.toString() ? "&" + shop : ""))
        .then(function (r) { return r.text(); })
        .then(function (html) {
          var tmp = document.createElement("div");
          tmp.innerHTML = html;
          // Pull just the grid out of the returned section and swap it in
          // place. Replacing the whole section would take our own filter bar
          // with it, since the bar now lives inside that section.
          var fresh = tmp.querySelector(GRID_SELECTORS.join(","));
          if (fresh && grid.parentNode) {
            grid.parentNode.replaceChild(fresh, grid);
            grid = fresh;
            applyCollectionColumns(cfg, grid);
          }
          grid.setAttribute("aria-busy", "false");
          if (meta) {
            // The theme knows the real filtered count; ours only knows the
            // unfiltered one, so read it back rather than assert a number.
            var n = countProducts(fresh);
            meta.textContent = n + " product" + (n === 1 ? "" : "s");
          }
        })
        .catch(function () { grid.setAttribute("aria-busy", "false"); });
    }

    function loadFacets() {
      if (preloadedFacets) {
        renderFacetList(preloadedFacets);
        return;
      }
      var q =
        cfg.proxy +
        "/search?perPage=1" +
        (handle ? "&collection=" + encodeURIComponent(handle) : "");
      fetch(q, { headers: { Accept: "application/json" } })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.facets) return;
          if (meta) meta.textContent = d.total + " product" + (d.total === 1 ? "" : "s");
          renderFacetList(d.facets);
        })
        .catch(function () {});
    }

    // Facets render as dropdown buttons: a compact row of labels that open a
    // panel of options, rather than every value stacked open at once. A shop
    // with six facets and forty values is unreadable as open lists.
    function renderFacetList(facets) {
      facetsInner.innerHTML = "";
      var supported = themeFilterParams();
      var usable = facets.filter(function (fct) {
        var p = paramForSource(fct.source);
        if (!p) return false;
        // No signal from the theme: show everything rather than an empty bar.
        return !supported || supported[p];
      });
      if (!usable.length) { panel.hidden = true; return; }
      panel.hidden = false;

      usable.forEach(function (fct) {
        var chosen = (state.filters[fct.source] || []).length;
        var wrap = el("div", "adsf-fdd");
        var btn = el("button", "adsf-fdd__btn");
        btn.type = "button";
        btn.setAttribute("aria-expanded", "false");
        if (chosen) btn.classList.add("is-active");

        var caret = '<span class="adsf-fdd__caret" aria-hidden="true"></span>';
        btn.innerHTML =
          "<span>" + esc(fct.label) + (chosen ? " (" + chosen + ")" : "") + "</span>" + caret;

        var pop = el("div", "adsf-fdd__pop");
        pop.hidden = true;

        if (fct.displayAs === "range") {
          var rw = el("div", "adsf-facet__range");
          var min = el("input", "adsf-facet__num"); min.type = "number";
          min.placeholder = fct.min != null ? String(Math.floor(fct.min)) : "Min";
          min.value = state.priceMin || "";
          var max = el("input", "adsf-facet__num"); max.type = "number";
          max.placeholder = fct.max != null ? String(Math.ceil(fct.max)) : "Max";
          max.value = state.priceMax || "";
          // Same rule as the app grid: commit on change, no Apply button.
          // Function EXPRESSIONS, not declarations: this is a block, and a
          // declaration inside one is hoisted differently across engines.
          var commitRange = function () {
            var nextMin = min.value || null;
            var nextMax = max.value || null;
            if (nextMin === state.priceMin && nextMax === state.priceMax) return;
            state.priceMin = nextMin;
            state.priceMax = nextMax;
            renderTheme();
          };
          var onKey = function (e) {
            if (e.key !== "Enter") return;
            e.preventDefault();
            commitRange();
          };
          min.addEventListener("change", commitRange);
          max.addEventListener("change", commitRange);
          min.addEventListener("keydown", onKey);
          max.addEventListener("keydown", onKey);
          rw.appendChild(min);
          rw.appendChild(el("span", "adsf-facet__dash", "to"));
          rw.appendChild(max);
          pop.appendChild(rw);
        } else {
          var list = el("ul", "adsf-facet__list");
          var selected = state.filters[fct.source] || [];
          fct.values.forEach(function (v) {
            var li = el("li", "adsf-facet__item");
            var id = "adsfx_" + fct.source.replace(/[^a-z0-9]/gi, "") + "_" +
              String(v.value).replace(/[^a-z0-9]/gi, "");
            var cb = el("input"); cb.type = "checkbox"; cb.id = id;
            cb.checked = selected.indexOf(v.value) >= 0;
            cb.addEventListener("change", function () {
              var arr = (state.filters[fct.source] || []).slice();
              if (cb.checked) { if (arr.indexOf(v.value) < 0) arr.push(v.value); }
              else arr = arr.filter(function (x) { return x !== v.value; });
              if (arr.length) state.filters[fct.source] = arr;
              else delete state.filters[fct.source];
              renderTheme();
            });
            var lbl = el("label");
            lbl.setAttribute("for", id);
            var count = cfg.showFacetCounts === false
              ? ""
              : ' <span class="adsf-facet__count">' + v.count + "</span>";
            lbl.insertAdjacentHTML("beforeend",
              '<span class="adsf-facet__label">' + esc(v.label) + "</span>" + count);
            li.appendChild(cb); li.appendChild(lbl);
            list.appendChild(li);
          });
          pop.appendChild(list);
        }

        btn.addEventListener("click", function (e) {
          e.stopPropagation();
          var open = pop.hidden;
          // In a column the panels stack, so several can be open at once and
          // closing the others would fight the merchant. Only the floating
          // layouts, where panels overlap, are exclusive.
          if (layout !== "sidebar" && layout !== "inline") closeAllPops();
          pop.hidden = !open;
          btn.setAttribute("aria-expanded", String(open));
        });
        pop.addEventListener("click", function (e) { e.stopPropagation(); });

        wrap.appendChild(btn);
        wrap.appendChild(pop);
        facetsInner.appendChild(wrap);
      });

      if (chosenCount()) {
        var clear = el("button", "adsf-fdd__clear", "Clear all");
        clear.type = "button";
        clear.addEventListener("click", function () {
          state.filters = {};
          state.priceMin = state.priceMax = null;
          renderTheme();
        });
        facetsInner.appendChild(clear);
      }
    }

    function chosenCount() {
      var n = state.priceMin || state.priceMax ? 1 : 0;
      Object.keys(state.filters).forEach(function (k) {
        n += (state.filters[k] || []).length;
      });
      return n;
    }

    function closeAllPops() {
      Array.prototype.forEach.call(
        panel.querySelectorAll(".adsf-fdd__pop"),
        function (p) { p.hidden = true; },
      );
      Array.prototype.forEach.call(
        panel.querySelectorAll(".adsf-fdd__btn"),
        function (b) { b.setAttribute("aria-expanded", "false"); },
      );
    }

    document.addEventListener("click", closeAllPops);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeAllPops();
    });
    var sortSel = panel.querySelector("[data-adsf-sort]");
    if (sortSel) {
      // Seed from the URL so a sorted page survives a reload.
      sortSel.value = current.get("sort_by") || "";
      state.sort = sortSel.value;
      sortSel.addEventListener("change", function () {
        state.sort = sortSel.value;
        renderTheme();
      });
    }

    var toggle = panel.querySelector("[data-adsf-filter-toggle]");
    var facetsEl = panel.querySelector("[data-adsf-facets]");
    if (toggle && facetsEl) {
      // The drawer this opens on a phone covers the page, so it needs the same
      // treatment the results-app drawer already had: a backdrop to click, the
      // page behind locked, focus moved in and trapped, and Escape to leave.
      // Without those it was a panel a keyboard user could tab out of, behind,
      // and never find their way back from.
      var backdrop = el("div", "adsf-drawer-backdrop");
      backdrop.hidden = true;
      panel.appendChild(backdrop);
      var lastFocused = null;

      var focusables = function () {
        return facetsEl.querySelectorAll(
          'button, input, select, a[href], [tabindex]:not([tabindex="-1"])',
        );
      };

      var openDrawer = function (open) {
        facetsEl.classList.toggle("is-open", open);
        backdrop.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
        facetsEl.setAttribute("aria-modal", String(open));
        document.body.style.overflow = open ? "hidden" : "";
        if (open) {
          lastFocused = document.activeElement;
          var f = focusables();
          if (f.length) f[0].focus();
        } else if (lastFocused && lastFocused.focus) {
          lastFocused.focus();
        }
      };

      toggle.addEventListener("click", function () {
        openDrawer(!facetsEl.classList.contains("is-open"));
      });
      backdrop.addEventListener("click", function () { openDrawer(false); });
      var facetsClose = facetsEl.querySelector("[data-adsf-facets-close]");
      if (facetsClose) {
        facetsClose.addEventListener("click", function () { openDrawer(false); });
      }
      document.addEventListener("click", function (e) {
        if (!facetsEl.classList.contains("is-open")) return;
        var t = e.target && e.target.nodeType === 1 ? e.target : null;
        if (!t || facetsEl.contains(t) || toggle.contains(t)) return;
        openDrawer(false);
      });

      facetsEl.addEventListener("keydown", function (e) {
        if (!facetsEl.classList.contains("is-open")) return;
        if (e.key === "Escape") { openDrawer(false); return; }
        if (e.key !== "Tab") return;
        var f = focusables();
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
    }

    loadFacets();
    return true;
  }

  // =======================================================================
  //  5. Page takeover — /search and collection pages
  // =======================================================================

  // Markets and locales prefix the path (/en-gb/search, /fr-ca/collections/x),
  // so an anchored "^/search" matched nothing on any internationalised store
  // and takeover silently never ran there.
  var LOCALE = "(?:/[a-z]{2}(?:-[a-z0-9]{2,})?)?";
  var SEARCH_PATH_RE = new RegExp("^" + LOCALE + "/search\\b", "i");
  var COLLECTION_PATH_RE = new RegExp("^" + LOCALE + "/collections/[^/]+/?$", "i");

  // Where themes put the product grid on search / collection templates, most
  // specific first. Dawn and the OS 2.0 family use the first few.
  var GRID_SELECTORS = [
    "[data-adsf-collection-mount]",
    "#ProductGridContainer",
    "#product-grid",
    "[id^='product-grid']",
    "#main-collection-product-grid",
    ".collection__products",
    ".collection-grid",
    "ul.product-grid",
    "#search-results",
    ".search__results",
  ];

  var PRODUCT_LINK = 'a[href*="/products/"]';

  /** Does this element contain (or is it) a link to a product page? */
  function holdsProduct(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.matches && node.matches(PRODUCT_LINK)) return true;
    return !!(node.querySelector && node.querySelector(PRODUCT_LINK));
  }

  /** How many direct children of `node` are separate products. */
  function productChildCount(node) {
    if (!node || !node.children) return 0;
    var n = 0;
    for (var i = 0; i < node.children.length; i++) {
      if (holdsProduct(node.children[i])) n++;
    }
    return n;
  }

  /**
   * Find the product grid without knowing the theme.
   *
   * A named-selector list only ever covers the themes someone thought to add,
   * and every other shop silently gets no filters at all. Structure is the same
   * everywhere though: a grid is the element with the most direct children that
   * each contain a product link. Walk up from the product links and keep the
   * best candidate.
   */
  function detectGrid(scopeEl) {
    var links = (scopeEl || document).querySelectorAll(PRODUCT_LINK);
    if (links.length < 2) return null;
    var best = null;
    var bestCount = 1;
    var seen = [];
    Array.prototype.forEach.call(links, function (a) {
      var node = a;
      while (node && node.parentNode && node.parentNode.nodeType === 1) {
        var parent = node.parentNode;
        if (parent === document.body || parent === document.documentElement) break;
        if (seen.indexOf(parent) < 0) {
          seen.push(parent);
          var count = productChildCount(parent);
          // Prefer the container holding the most products. Ties go to the
          // deepest one, which is the grid rather than a page wrapper.
          if (count > bestCount) { best = parent; bestCount = count; }
        }
        node = parent;
      }
    });
    return best;
  }

  /**
   * The grid container, and nothing above it.
   *
   * Two earlier versions of this were too greedy. Emptying #MainContent took
   * the whole template; climbing to the enclosing .shopify-section took the
   * banner and description with it, because plenty of themes put those in the
   * same section as the grid. The grid element itself is the only node we can
   * replace and be certain we are not deleting the merchant’s content.
   *
   * The cost is that the theme's own facet UI survives; it is hidden by CSS
   * (body.adsf-collection-active) rather than removed, which is reversible.
   */
  function findGridHost() {
    for (var i = 0; i < GRID_SELECTORS.length; i++) {
      var node = document.querySelector(GRID_SELECTORS[i]);
      // A named match still has to look like a grid: some themes reuse these
      // class names on a single-product block.
      if (node && productChildCount(node) >= 2) return node;
    }
    // Nothing recognised: work it out from the page structure instead.
    var main =
      document.querySelector("#MainContent") ||
      document.querySelector("main") ||
      document.querySelector('[role="main"]') ||
      document.body;
    return detectGrid(main);
  }

  /**
   * Replace the theme's own search results with ours.
   *
   * The app previously only rendered results where a merchant had manually
   * placed the results block. Shoppers who used the theme's search form still
   * landed on the theme's basic results page — the exact page this app replaces.
   */
  function takeoverSearchPage(cfg) {
    if (!SEARCH_PATH_RE.test(location.pathname)) return false;
    if (document.querySelector("[data-adsf-results-app]")) return false; // block already present

    // Same rule as collection pages: replace the grid, never a container that
    // might hold anything else. The old #MainContent fallback was how the
    // whole template got wiped on themes we did not recognise, and no amount
    // of takeover is worth deleting a merchant's page.
    var host = findGridHost();
    if (!host) return false;

    var sp = new URLSearchParams(location.search);
    var mount = el("div", "adsf-app");
    mount.setAttribute("data-adsf-results-app", "");
    mount.setAttribute("data-proxy", cfg.proxy);
    mount.setAttribute("data-per-page", String(cfg.resultsPerPage || 24));
    if (cfg.moneyFormat) mount.setAttribute("data-money-format", cfg.moneyFormat);
    mount.style.setProperty("--adsf-cols", String(cfg.gridColumns || 4));
    mount.innerHTML = RESULTS_MARKUP;
    host.innerHTML = "";
    host.appendChild(mount);
    document.body.classList.add("adsf-collection-active");

    // The theme's URL uses ?q=, which our state reader already understands.
    if (!sp.get("q") && sp.get("query")) {
      history.replaceState(null, "", location.pathname + "?q=" + encodeURIComponent(sp.get("query")));
    }
    initResultsApp(mount, cfg);
    return true;
  }

  /**
   * Show the collection page again, once its fate is decided.
   *
   * The app embed hides the theme's grid and filters on collection pages
   * (html.adsf-pending) so the theme's version never flashes up before ours.
   * Every path through the takeover ends here: our grid mounted ("app"), the
   * theme's grid kept ("skip"), or nothing to decide (no outcome). "skip" is
   * remembered so the next page load does not hide a grid we will not replace.
   */
  function revealCollection(outcome) {
    document.documentElement.classList.remove("adsf-pending");
    if (!outcome) return;
    try { localStorage.setItem("adsf_coll", outcome); } catch (e) { /* storage off */ }
  }

  /**
   * Filters + instant results on collection pages.
   *
   * The collection handle is read from Shopify's own page globals, so one theme
   * block works on every collection. Previously the handle had to be typed into
   * the block's settings, which cannot work on a shared collection template.
   */
  function takeoverCollectionPage(cfg) {
    if (!COLLECTION_PATH_RE.test(location.pathname)) return false;
    // The merchant placed our results block: it is the grid already.
    if (document.querySelector("[data-adsf-results-app]")) { revealCollection(); return false; }

    // Read the handle out of the path rather than by segment index, which was
    // off by one on any locale-prefixed URL (/en-gb/collections/summer).
    var fromPath = location.pathname.match(/\/collections\/([^/?#]+)/);
    var handle =
      (window.ShopifyAnalytics &&
        window.ShopifyAnalytics.meta &&
        window.ShopifyAnalytics.meta.page &&
        window.ShopifyAnalytics.meta.page.resourceType === "collection" &&
        window.ShopifyAnalytics.meta.page.handle) ||
      decodeURIComponent((fromPath && fromPath[1]) || "");
    if (!handle) { revealCollection(); return false; }

    // /collections/all is Shopify’s virtual "everything" collection. No product
    // is actually a member of it, so scoping a search to the handle "all" can
    // only ever return nothing. Treat it as an unscoped browse instead.
    var scope = handle === "all" ? "" : handle;

    // Only ever touch the grid. If this theme lays its collection out in a way
    // we do not recognise, leave the page completely alone: silently rendering
    // nothing beats deleting the merchant's content.
    var host = findGridHost();
    if (!host) { revealCollection("skip"); return false; }

    // Ask before replacing anything.
    //
    // If our index has no products for this collection, the theme is showing a
    // perfectly good grid and we would swap it for "No products found" — which
    // is exactly what happened when collection membership was missing from the
    // index. An unfiltered collection that we believe is empty means OUR data
    // is wrong, not the store, so we leave the page alone.
    var probe =
      cfg.proxy +
      "/search?perPage=1" +
      (scope ? "&collection=" + encodeURIComponent(scope) : "");

    // The app embed already asked for this page's first page of results while
    // the page was loading. The grid reuses it for its first render, and with
    // no filters in the URL it serves as the probe too — it carries the total
    // and the facets. Filters could explain an empty result or a missing
    // facet, so with filters the unfiltered probe still decides.
    var early = window.ADSF_EARLY && window.ADSF_EARLY.collection;
    if (!early || early.scope !== scope) early = null;
    var earlyData = null;
    // Stays unset for anything particular to this collection (nothing indexed
    // for it, Shopify not answering): those say nothing about the next page.
    var outcome = null;
    (early ? early.results : Promise.resolve(null))
      .then(function (d) {
        if (d && !d.redirect && typeof d.total === "number") earlyData = d;
        if (earlyData && !early.filtered) return earlyData;
        return fetch(probe, { headers: { Accept: "application/json" } })
          .then(function (r) { return r.json(); });
      })
      .then(function (d) {
        if (!d || !d.total) return;

        // Which path can serve this collection?
        //
        // Theme cards are better looking, but they can only be filtered through
        // Shopify’s native params, and those are ignored unless the merchant
        // enabled the matching filter under Storefront filters. Rather than
        // show a filter that silently does nothing, we check first: if every
        // configured facet is supported natively, the theme draws the cards; if
        // even one is not, we draw the grid ourselves so that ALL of them work.
        var mode = cfg.productCards || "auto";

        if (mode !== "app") {
          var supported = themeFilterParams();
          var wanted = (d.facets || []).filter(function (fc) {
            return paramForSource(fc.source);
          });
          var missing = supported
            ? wanted.filter(function (fc) { return !supported[paramForSource(fc.source)]; })
            : wanted; // theme exposes no filters at all
          // "theme" is a promise the merchant made about their cards, so we keep
          // it even when some facets cannot be applied: those are dropped by
          // initThemeGridFacets rather than rendered as buttons that do nothing.
          if (mode === "theme" || (!missing.length && wanted.length)) {
            if (initThemeGridFacets(cfg, scope, host, d.facets)) { outcome = "app"; return; }
          }
          // Only "auto" is allowed to fall through to our own grid. Under
          // "theme" the merchant asked us not to touch their cards, so an
          // unrecognised theme means we leave the page exactly as it was.
          if (mode === "theme") { outcome = "skip"; return; }
        }

        var mount = el("div", "adsf-app");
        mount.setAttribute("data-adsf-results-app", "");
        mount.setAttribute("data-proxy", cfg.proxy);
        if (scope) mount.setAttribute("data-collection", scope);
        mount.setAttribute("data-per-page", String(cfg.resultsPerPage || 24));
        if (cfg.moneyFormat) mount.setAttribute("data-money-format", cfg.moneyFormat);
        mount.style.setProperty("--adsf-cols", String(cfg.gridColumns || 4));
        mount.innerHTML = RESULTS_MARKUP;
        // Hand the early answer to the grid so its first render needs no
        // request of its own. It checks the request matches before using it.
        if (earlyData) mount.adsfEarly = { key: early.key, data: earlyData };
        host.innerHTML = "";
        host.appendChild(mount);
        // The theme's own facet form now drives a grid that is gone. Hide it
        // rather than delete it.
        document.body.classList.add("adsf-collection-active");
        hideThemeFacets(host);
        initResultsApp(mount, cfg);
        outcome = "app";
      })
      .catch(function () {
        // Proxy unreachable: the theme keeps its own grid. Nothing to undo.
      })
      .then(function () { revealCollection(outcome); });
    return true;
  }

  // Kept in JS (not Liquid) because takeover mounts it into themes that never
  // included our block.
  var RESULTS_MARKUP = [
    '<div class="adsf-app__topbar">',
    '  <button type="button" class="adsf-app__filter-toggle" data-adsf-filter-toggle aria-expanded="false">Filters</button>',
    '  <div class="adsf-app__meta" data-adsf-meta aria-live="polite"></div>',
    '  <label class="adsf-app__sort"><span class="adsf-visually-hidden">Sort by</span>',
    '    <select data-adsf-sort>',
    '      <option value="relevance">Relevance</option>',
    '      <option value="price_asc">Price: Low to High</option>',
    '      <option value="price_desc">Price: High to Low</option>',
    '      <option value="newest">Newest</option>',
    '      <option value="bestselling">Best selling</option>',
    '      <option value="title_asc">Alphabetical</option>',
    '    </select>',
    '  </label>',
    "</div>",
    '<div class="adsf-app__chips" data-adsf-chips></div>',
    '<div class="adsf-app__body">',
    '  <aside class="adsf-facets" data-adsf-facets aria-label="Filters">',
    '    <div class="adsf-facets__head"><span class="adsf-facets__heading">Filters</span><button type="button" class="adsf-facets__close" data-adsf-facets-close aria-label="Close filters">&times;</button></div>',
    '    <div class="adsf-facets__inner" data-adsf-facets-inner></div>',
    '  </aside>',
    '  <div class="adsf-app__main">',
    '    <div class="adsf-grid" data-adsf-grid aria-busy="true"></div>',
    '    <nav class="adsf-pagination" data-adsf-pagination aria-label="Search results pages"></nav>',
    "  </div>",
    "</div>",
    '<div class="adsf-drawer-backdrop" data-adsf-backdrop hidden></div>',
  ].join("");

  function applySettings(cfg, s) {
    // Behaviour
    cfg.minChars = s.minChars || cfg.minChars;
    cfg.maxSuggestions = s.maxSuggestions || cfg.maxSuggestions;
    cfg.showRecs = s.showRecommendations !== false;
    cfg.recentSearches = s.recentSearches !== false;
    cfg.panelStyle = s.panelStyle || cfg.panelStyle || "dropdown";
    cfg.layout = s.layout || "rich";
    cfg.previewSide = s.previewSide || "left";
    cfg.mode = s.mode || "both";
    // The mode decides which halves may run; the individual switches then
    // tune the half that is on. A switch can never re-enable a half the
    // merchant turned off.
    cfg.searchOn = cfg.mode !== "filters";
    cfg.filtersOn = cfg.mode !== "search";
    cfg.autoAttach = s.autoAttach !== false;
    cfg.searchTakeover = s.searchTakeover !== false;
    cfg.collectionFilters = s.collectionFilters !== false;
    cfg.filterLayout = s.filterLayout || "sidebar";
    cfg.collectionColumnsEnabled = s.collectionColumnsEnabled === true;
    cfg.collectionWidthEnabled = s.collectionWidthEnabled === true;
    cfg.collectionMaxWidth = s.collectionMaxWidth || 1400;
    cfg.collectionSidePadding =
      s.collectionSidePadding == null ? 24 : s.collectionSidePadding;
    cfg.collectionColumns = s.collectionColumns || 4;
    cfg.collectionColumnsMobile = s.collectionColumnsMobile || 2;
    cfg.productCards = s.productCards || "auto";
    cfg.cardButtonLabel = s.cardButtonLabel || "";
    cfg.cardButtonFullWidth = s.cardButtonFullWidth !== false;
    cfg.showFacetCounts = s.showFacetCounts !== false;
    cfg.resultsPerPage = s.resultsPerPage || 24;
    cfg.gridColumns = s.gridColumns || 4;
    cfg.showVendor = !!s.showVendor;
    cfg.quickAdd = !!s.quickAdd;
    cfg.cardAction = s.cardAction || (s.quickAdd ? "quick_add" : "none");
    cfg.marketPricing = !!s.marketPricing;
    cfg.priceFilterStyle = s.priceFilterStyle || "both";
    cfg.showSingleValueFacets = s.showSingleValueFacets !== false;
    cfg.scrollOnFilter = !!s.scrollOnFilter;
    cfg.facetColumns = s.facetColumns || 0;
    cfg.wishlistGrowth = !!s.wishlistGrowth;
    cfg.quickViewSource = s.quickViewSource === "theme" ? "theme" : "app";
    if (s.filterSidebarWidth) document.documentElement.style.setProperty("--adsf-sidebar-w", s.filterSidebarWidth + "px");
    if (s.filterDrawerWidth) document.documentElement.style.setProperty("--adsf-drawer-w", s.filterDrawerWidth + "px");
    if (cfg.facetColumns) {
      document.documentElement.style.setProperty("--adsf-facet-cols", String(cfg.facetColumns));
      document.documentElement.classList.add("adsf-has-facet-cols");
    }
    injectCustomCode(s);
    cfg.swatches = s.swatches || {};
    cfg.presets = Array.isArray(s.presets) ? s.presets : [];
    cfg.voiceSearch = s.voiceSearch !== false;
    if (s.proxy) {
      cfg.proxy = s.proxy;
      // resultsUrl is DERIVED from the proxy base. The app embed hardcodes the
      // default subpath, so a merchant who changed it got working autocomplete
      // and a 404 from both "See all results" and the Enter key.
      cfg.resultsUrl = s.proxy.replace(/\/+$/, "") + "/results";
    }
    // Appearance → CSS variables
    var rs = document.documentElement.style;
    // Filter button appearance, applied as CSS variables so the stylesheet
    // stays free of merchant-specific values.
    var shape = s.filterButtonShape || "pill";
    var radius = shape === "square" ? "0" : shape === "rounded" ? "8px" : "999px";
    rs.setProperty("--adsf-filter-radius", radius);
    if (s.filterButtonBg) rs.setProperty("--adsf-filter-bg", s.filterButtonBg);
    if (s.filterButtonText) rs.setProperty("--adsf-filter-text", s.filterButtonText);
    if (s.filterActiveBg) rs.setProperty("--adsf-filter-active-bg", s.filterActiveBg);
    if (s.filterActiveText) rs.setProperty("--adsf-filter-active-text", s.filterActiveText);
    if (s.filterHoverText) rs.setProperty("--adsf-filter-hover-text", s.filterHoverText);
    if (s.filterHoverBg) rs.setProperty("--adsf-filter-hover-bg", s.filterHoverBg);
    if (s.accentColor) rs.setProperty("--adsf-accent", s.accentColor);
    if (s.backgroundColor) rs.setProperty("--adsf-dd-bg", s.backgroundColor);
    if (s.textColor) rs.setProperty("--adsf-dd-text", s.textColor);
    if (s.highlightColor) rs.setProperty("--adsf-hl-color", s.highlightColor);
    if (s.fontSize) rs.setProperty("--adsf-dd-font-size", s.fontSize + "px");
    if (s.fontWeight) rs.setProperty("--adsf-dd-font-weight", s.fontWeight);
    if (s.gridColumns) rs.setProperty("--adsf-cols", String(s.gridColumns));
    if (s.gridColumnsMobile) {
      rs.setProperty("--adsf-cols-mobile", String(s.gridColumnsMobile));
    }

    // Product card appearance. Every value was validated server-side by
    // resolveSettings - colours against a strict pattern, numbers clamped,
    // the button label stripped of angle brackets - so nothing here can
    // escape the declaration it lands in.
    var RATIOS = {
      square: "1 / 1",
      portrait: "3 / 4",
      landscape: "4 / 3",
      wide: "16 / 9",
      natural: "auto",
    };
    // A fixed image height wins over the shape: asking for both is
    // contradictory, and silently ignoring the number the merchant typed is
    // worse than ignoring the dropdown they left alone.
    var imgH = Number(s.cardImageHeight) || 0;
    rs.setProperty("--adsf-card-img-h", imgH > 0 ? imgH + "px" : "auto");
    rs.setProperty(
      "--adsf-card-ratio",
      imgH > 0 ? "auto" : RATIOS[s.cardRatio] || RATIOS.square,
    );
    rs.setProperty("--adsf-card-fit", s.cardImageFit === "contain" ? "contain" : "cover");
    rs.setProperty("--adsf-card-align", s.cardAlign === "center" ? "center" : "left");
    if (s.cardRadius != null) rs.setProperty("--adsf-card-radius", s.cardRadius + "px");
    if (s.cardBg) rs.setProperty("--adsf-card-bg", s.cardBg);
    if (s.cardPadding != null) rs.setProperty("--adsf-card-pad", s.cardPadding + "px");
    if (s.cardGap != null) rs.setProperty("--adsf-card-gap", s.cardGap + "px");
    if (s.cardTitleSize) rs.setProperty("--adsf-card-title-size", s.cardTitleSize + "px");
    if (s.cardTitleWeight) rs.setProperty("--adsf-card-title-weight", String(s.cardTitleWeight));
    if (s.cardTitleColor) rs.setProperty("--adsf-card-title-color", s.cardTitleColor);
    if (s.cardTitleLines) rs.setProperty("--adsf-card-title-lines", String(s.cardTitleLines));
    if (s.cardPriceSize) rs.setProperty("--adsf-card-price-size", s.cardPriceSize + "px");
    if (s.cardPriceWeight) rs.setProperty("--adsf-card-price-weight", String(s.cardPriceWeight));
    if (s.cardPriceColor) rs.setProperty("--adsf-card-price-color", s.cardPriceColor);
    if (s.cardButtonBg) {
      rs.setProperty("--adsf-card-btn-bg", s.cardButtonBg);
      rs.setProperty("--adsf-card-btn-border", s.cardButtonBg);
    }
    if (s.cardButtonText) rs.setProperty("--adsf-card-btn-text", s.cardButtonText);
    if (s.cardButtonRadius != null) rs.setProperty("--adsf-card-btn-radius", s.cardButtonRadius + "px");
    rs.setProperty("--adsf-card-btn-self", s.cardButtonFullWidth === false ? "flex-start" : "stretch");
    document.documentElement.classList.toggle(
      "adsf-btn-clear",
      !s.cardButtonBg || /^(transparent|none|rgba\([^)]*,\s*0\))$/i.test(String(s.cardButtonBg).trim()),
    );
    // Chrome and hover are classes, not variables: CSS cannot switch a whole
    // rule on the value of a custom property.
    var root = document.documentElement;
    root.classList.toggle("adsf-card-line", s.cardBorder === "line");
    root.classList.toggle("adsf-card-shadow", s.cardBorder === "shadow");
    root.classList.toggle("adsf-card-hover-zoom", s.cardHover === "zoom");
    root.classList.toggle("adsf-card-hover-lift", s.cardHover === "lift");
    return cfg;
  }

  // --- boot ---------------------------------------------------------------
  function boot() {
    var g = window.ADSF_CONFIG || {};
    var cfg = {
      proxy: g.proxy || "/apps/anotherdev-search",
      resultsUrl: g.resultsUrl || "/apps/anotherdev-search/results",
      moneyFormat: g.moneyFormat || "",
      minChars: g.minChars || 2,
      maxSuggestions: g.maxSuggestions || 8,
      showRecs: true,
      recentSearches: true,
      panelStyle: "spotlight",
      layout: "rich",
      previewSide: "left",
      mode: "both",
      searchOn: true,
      filtersOn: true,
      productCards: "auto",
      cardButtonFullWidth: true,
      autoAttach: g.autoAttach !== false,
      searchTakeover: true,
      collectionFilters: true,
      filterLayout: "sidebar",
      collectionColumnsEnabled: false,
      resultsPerPage: 24,
      gridColumns: 4,
      showVendor: false,
      quickAdd: false,
      swatches: {},
      presets: [],
      voiceSearch: true,
    };

    /**
     * Note the product being viewed, wherever the shopper arrived from.
     *
     * The recommendation block records this, but only on pages that carry one.
     * Shopify publishes the current product on every product page, so reading it
     * here means the personalised rail works from the first PDP a shopper opens
     * rather than from the first one that happens to have the rail on it.
     */
    function noteCurrentProduct() {
      try {
        var meta = window.ShopifyAnalytics &&
          window.ShopifyAnalytics.meta &&
          window.ShopifyAnalytics.meta.product;
        if (meta && meta.id) rememberViewed(meta.id);
      } catch (e) {
        // Theme without the analytics globals; the block still records.
      }
    }

    function start() {
      noteCurrentProduct();
      // Blocks the merchant placed explicitly always win over takeover.
      Array.prototype.forEach.call(document.querySelectorAll("[data-adsf-searchbar]"), function (n) {
        initSearchBar(n, cfg);
      });
      Array.prototype.forEach.call(document.querySelectorAll("[data-adsf-results-app]"), function (n) {
        initResultsApp(n, cfg);
      });
      Array.prototype.forEach.call(document.querySelectorAll("[data-adsf-recommend]"), function (n) {
        initRecommendations(n, cfg);
      });

      if (window.ADSF_CONFIG) {
        if (cfg.searchOn !== false && cfg.searchTakeover) takeoverSearchPage(cfg);
        if (cfg.filtersOn !== false && cfg.collectionFilters) {
          if (!takeoverCollectionPage(cfg)) revealCollection();
        } else if (COLLECTION_PATH_RE.test(location.pathname)) {
          // Collection filters are off: the theme's grid stays, so stop
          // hiding it on later page loads too.
          revealCollection("skip");
        }
        if (cfg.searchOn !== false && cfg.autoAttach) {
          autoAttachSearch(cfg);
          setTimeout(function () { autoAttachSearch(cfg); }, 1200);
        }
      }
    }

    // App Embed path: appearance + behaviour come from the app admin. Without
    // the embed there is no config endpoint to call, so start immediately.
    // The app embed usually asked for the settings already (ADSF_EARLY), while
    // the page was still loading; it resolves to null when that failed.
    if (window.ADSF_CONFIG) {
      var early = window.ADSF_EARLY && window.ADSF_EARLY.config;
      (early ||
        fetch(cfg.proxy + "/config", { headers: { Accept: "application/json" } })
          .then(function (r) { return r.json(); }))
        .then(function (s) {
          if (!s) return;
          applySettings(cfg, s);
          // The early collection results were sized by the server from this
          // same setting; the grid may only reuse them when it is known.
          cfg.configLoaded = typeof s.resultsPerPage === "number";
        })
        .catch(function () {})
        .then(function () { start(); });
    } else {
      start();
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
