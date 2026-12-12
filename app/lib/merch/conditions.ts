// Attribute-driven merchandising clauses ("boost anything tagged new-arrival").
// Pure: shared by the search engine, which reads them from the database, and by
// the CSV import, which reads them from a merchant's file. Both must accept and
// clamp exactly the same things.

/** A single attribute-driven merchandising clause. */
export interface MerchCondition {
  // "tag" | "vendor" | "productType" | "collection" | "available" | "option:Color"
  field: string;
  op: "eq" | "neq" | "contains";
  value: string;
  action: "boost" | "bury" | "hide" | "pin";
  weight: number;
}

const OPS = new Set(["eq", "neq", "contains"]);
const ACTIONS = new Set(["boost", "bury", "hide", "pin"]);

/** Keep the well-formed clauses, clamp their weights, and cap the count at 20. */
export function sanitizeConditions(raw: unknown): MerchCondition[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c.field === "string" && typeof c.value === "string")
    .filter((c) => OPS.has(c.op) && ACTIONS.has(c.action))
    .map((c) => ({
      field: String(c.field).slice(0, 120),
      op: c.op as MerchCondition["op"],
      value: String(c.value).slice(0, 200),
      action: c.action as MerchCondition["action"],
      // Clamp: an unbounded weight would let one rule dominate every score.
      weight: Math.max(0, Math.min(20, Number(c.weight) || 5)),
    }))
    .slice(0, 20);
}
