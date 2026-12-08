// Cloud Search AI's own look for screens copied from the reference app.
//
// The copied screens keep their layout and behaviour, but this stylesheet gives
// them our typography, shapes and accents so the app does not look like the
// reference product. Every rule is scoped under `.csa-theme` (the layout's
// wrapper), which outranks the copied pages' own single-class selectors without
// editing them, so new pages copied later pick this up automatically.

const CSS = `
.csa-theme {
  --csa-navy: #101336;
  --csa-pink: #FF4B8F;
  --csa-pink-ink: #D6286E;
  --csa-violet: #8C5CFF;
  --csa-ink: #1B1F3B;
  --csa-muted: #5C6072;
  --csa-line: #E7E8F0;
  --csa-soft: #F6F7FB;
  --csa-gradient: linear-gradient(135deg, #FF4B8F 0%, #8C5CFF 100%);
  font-family: "Plus Jakarta Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
}
/* Copied styles name Inter directly; use our typeface everywhere inside. */
.csa-theme .search-config, .csa-theme .dash-section-title, .csa-theme .sb-page,
.csa-theme .redirect-page, .csa-theme [class*="ov-wrapper"] { font-family: inherit; }

/* ---- Section hubs and dashboard cards (sov / fov / cov) -------------- */
.csa-theme :is(.sov-grid, .fov-grid, .cov-grid) { gap: 18px; }
.csa-theme :is(.sov-subtitle, .fov-subtitle, .cov-subtitle) {
  color: var(--csa-muted); font-size: 14px; letter-spacing: .01em;
}
.csa-theme :is(.sov-card, .fov-card, .cov-card) {
  border-radius: 12px; border: 1px solid var(--csa-line);
  box-shadow: 0 1px 2px rgba(16, 19, 54, .06);
}
.csa-theme :is(.sov-card, .fov-card, .cov-card):hover {
  transform: translateY(-2px); border-color: #FF8DB8;
  box-shadow: 0 10px 26px rgba(255, 75, 143, .14);
}
.csa-theme :is(.sov-card, .fov-card, .cov-card):focus-visible {
  outline: 2px solid var(--csa-violet); outline-offset: 2px;
}
/* Their gradient side panel becomes a navy rail with a pink edge. */
.csa-theme :is(.sov-panel, .fov-panel, .cov-panel) {
  width: 58px; background: var(--csa-navy); color: #FF6BA3;
  box-shadow: inset -3px 0 0 var(--csa-pink);
}
.csa-theme :is(.sov-card, .fov-card, .cov-card):hover :is(.sov-panel, .fov-panel, .cov-panel) {
  background: var(--csa-gradient); color: #fff; box-shadow: none;
}
.csa-theme :is(.sov-title, .fov-title, .cov-title, .sov-card-title) {
  color: var(--csa-ink); font-weight: 700; letter-spacing: -.01em;
}
.csa-theme :is(.sov-desc, .fov-desc, .cov-desc, .sov-card-desc) { color: var(--csa-muted); }
/* Pills become small uppercase labels. */
.csa-theme :is(.sov-tag, .fov-tag, .cov-tag) {
  text-transform: uppercase; font-size: 10px; font-weight: 700; letter-spacing: .07em;
  border-radius: 6px; border: 0; background: #FFF0F6; color: var(--csa-pink-ink);
}
.csa-theme .sov-card-icon { background: #FFF0F6; color: var(--csa-pink-ink); border-radius: 10px; }
.csa-theme .dash-section-title {
  color: var(--csa-ink); font-size: 16px; font-weight: 700; letter-spacing: -.01em;
  border-left: 3px solid var(--csa-pink); padding-left: 10px;
}

/* ---- Search configuration pages (blacklist, settings) ---------------- */
.csa-theme .search-config { color: var(--csa-ink); }
.csa-theme .search-config .search-config-content { background: var(--csa-soft); border-radius: 14px; }
.csa-theme .search-config .search-config-card {
  border-radius: 12px; border-color: var(--csa-line); box-shadow: 0 1px 2px rgba(16, 19, 54, .05);
}
.csa-theme .search-config h2 { font-weight: 700; letter-spacing: -.01em; }
.csa-theme .search-config .search-config-back { color: var(--csa-pink-ink); }
.csa-theme .search-config button { border-radius: 10px; }
.csa-theme .search-config button.search-config-primary {
  background: var(--csa-gradient); border: 0; color: #fff;
}
.csa-theme .search-config button.search-config-primary:hover { filter: brightness(1.06); background: var(--csa-gradient); }

/* ---- Redirects (rd) and banners (sb) --------------------------------- */
.csa-theme :is(.rd-eyebrow, .sb-eyebrow) { color: var(--csa-pink-ink); letter-spacing: .12em; }
.csa-theme :is(.rd-intro, .sb-intro) h2 { font-weight: 700; letter-spacing: -.02em; color: var(--csa-ink); }
.csa-theme :is(.rd-card, .sb-card) { border-radius: 12px; border-color: var(--csa-line); }
.csa-theme :is(.rd-button, .sb-button) { border-radius: 10px; }
.csa-theme :is(.rd-primary, .sb-primary) {
  background: var(--csa-gradient) !important; border-color: transparent !important; color: #fff !important;
}
.csa-theme :is(.rd-primary, .sb-primary):hover { filter: brightness(1.06); }
.csa-theme :is(.rd-input, .sb-input):focus {
  border-color: var(--csa-pink); box-shadow: 0 0 0 3px rgba(255, 75, 143, .14);
}

/* ---- Synonyms and other modal pages ---------------------------------- */
.csa-theme .btn-create-group { background: var(--csa-gradient); border: 0; border-radius: 10px; }
.csa-theme .btn-create-group:hover { filter: brightness(1.06); }
.csa-theme .row-action-btn { border-radius: 8px; }
.csa-theme .modal-content { border-radius: 14px; }
.csa-theme .form-input:focus { border-color: var(--csa-pink); box-shadow: 0 0 0 3px rgba(255, 75, 143, .14); }
`;

export default function ReferenceTheme({ children }) {
  return (
    <div className="csa-theme">
      <style>{CSS}</style>
      {children}
    </div>
  );
}
