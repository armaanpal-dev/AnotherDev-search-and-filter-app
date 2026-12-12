// CSV import/export for merchandising rules. Pure; tested in test/features.test.mjs.
//
// An export has to carry everything a rule is, or "export, edit, import" quietly
// strips it: attribute conditions, the schedule and the A/B group were all
// dropped before, and a rule with no trigger (one that applies to every search)
// could be exported but not imported back. Files from before those columns
// existed still import: a missing column means "not set".

import { sanitizeConditions, type MerchCondition } from "./conditions";

export type RuleVariant = "all" | "a" | "b";

export interface RuleCsvRow {
  name: string;
  triggerQuery: string | null;
  triggerCollection: string | null;
  pinnedProductIds: string[];
  boostedProductIds: string[];
  buriedProductIds: string[];
  hiddenProductIds: string[];
  conditions: MerchCondition[];
  priority: number;
  active: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  variant: RuleVariant;
}

/** What export needs: a stored rule, or the admin loader's JSON copy of one. */
export type RuleCsvSource = Omit<RuleCsvRow, "conditions" | "startsAt" | "endsAt" | "variant"> & {
  conditions?: unknown;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  variant?: string | null;
};

export const RULE_CSV_HEADER = [
  "name", "trigger_query", "trigger_collection", "pinned", "boosted", "buried", "hidden", "priority", "active",
  "conditions", "starts_at", "ends_at", "variant",
];

function cell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** `YYYY-MM-DD`: the schedule is day-granular in the admin, so is the file. */
function day(v: Date | string | null | undefined): string {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

export function exportRulesCsv(rules: RuleCsvSource[]): string {
  const lines = [RULE_CSV_HEADER.join(",")];
  for (const r of rules) {
    const conditions = sanitizeConditions(r.conditions);
    lines.push(
      [
        r.name, r.triggerQuery ?? "", r.triggerCollection ?? "",
        r.pinnedProductIds.join(" "), r.boostedProductIds.join(" "),
        r.buriedProductIds.join(" "), r.hiddenProductIds.join(" "),
        String(r.priority), r.active ? "true" : "false",
        conditions.length ? JSON.stringify(conditions) : "",
        day(r.startsAt), day(r.endsAt),
        r.variant === "a" || r.variant === "b" ? r.variant : "all",
      ].map(cell).join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/** RFC 4180-ish parser: quoted fields, doubled quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

const ids = (v: string) => v.split(/[\s;|]+/).map((s) => s.trim()).filter(Boolean);

/** A schedule edge from `YYYY-MM-DD` (anything after the date is ignored). */
function parseDay(v: string, edge: "start" | "end"): Date | null | "invalid" {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return "invalid";
  const d = new Date(`${v.slice(0, 10)}T${edge === "end" ? "23:59:59.999" : "00:00:00.000"}Z`);
  return Number.isNaN(d.getTime()) ? "invalid" : d;
}

export function parseRulesCsv(text: string): { rows: RuleCsvRow[]; errors: string[] } {
  const all = parseCsv(text.replace(/^\uFEFF/, ""));
  const errors: string[] = [];
  const rows: RuleCsvRow[] = [];
  if (!all.length) return { rows, errors: ["The file is empty."] };
  const header = all[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  if (col("name") < 0) return { rows, errors: ["Missing the 'name' column."] };

  all.slice(1, 1001).forEach((r, i) => {
    const line = i + 2;
    const get = (name: string) => (col(name) >= 0 ? (r[col(name)] ?? "").trim() : "");
    const name = get("name").slice(0, 120);
    if (!name) return errors.push(`Row ${line}: name is required.`);
    const lists = {
      pinnedProductIds: ids(get("pinned")),
      boostedProductIds: ids(get("boosted")),
      buriedProductIds: ids(get("buried")),
      hiddenProductIds: ids(get("hidden")),
    };
    const bad = Object.values(lists).flat().find((x) => !/^\d+$/.test(x));
    if (bad) return errors.push(`Row ${line}: "${bad}" is not a numeric Shopify product id.`);

    let conditions: MerchCondition[] = [];
    const rawConditions = get("conditions");
    if (rawConditions) {
      try {
        conditions = sanitizeConditions(JSON.parse(rawConditions));
      } catch {
        return errors.push(`Row ${line}: conditions is not valid JSON.`);
      }
    }

    const triggerQuery = get("trigger_query") || null;
    const triggerCollection = get("trigger_collection") || null;
    // No trigger is allowed: such a rule applies to every search. It still has
    // to do something, or the row is almost certainly a mistake.
    const doesSomething = Object.values(lists).some((l) => l.length) || conditions.length > 0;
    if (!triggerQuery && !triggerCollection && !doesSomething) {
      return errors.push(`Row ${line}: set trigger_query or trigger_collection, or give the rule products or conditions.`);
    }

    const startsAt = parseDay(get("starts_at"), "start");
    const endsAt = parseDay(get("ends_at"), "end");
    if (startsAt === "invalid" || endsAt === "invalid") {
      return errors.push(`Row ${line}: dates must be written YYYY-MM-DD.`);
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return errors.push(`Row ${line}: ends_at has to be after starts_at.`);
    }

    const variantRaw = get("variant").toLowerCase();
    if (variantRaw && !["all", "a", "b"].includes(variantRaw)) {
      return errors.push(`Row ${line}: variant must be all, a or b.`);
    }

    const p = Number(get("priority") || 0);
    rows.push({
      name,
      triggerQuery,
      triggerCollection,
      ...lists,
      conditions,
      priority: Number.isFinite(p) ? Math.max(-100, Math.min(100, Math.round(p))) : 0,
      active: get("active").toLowerCase() !== "false",
      startsAt,
      endsAt,
      variant: (variantRaw || "all") as RuleVariant,
    });
  });
  return { rows, errors };
}
