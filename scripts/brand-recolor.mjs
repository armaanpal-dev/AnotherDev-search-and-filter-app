#!/usr/bin/env node
// Recolour UI copied from the reference app into Cloud Search AI's brand.
//
// The reference screens are styled in one purple family (#5B21B6 / #7C3AED and
// their tints). This maps that family onto our brand (navy #101336, the
// #FF4B8F -> #8C5CFF gradient, violet accents) and leaves neutrals and status
// colours (greens, reds, greys) alone. Run it on every file copied across:
//
//   node scripts/brand-recolor.mjs app/routes/app.search.banners.jsx ...
//   node scripts/brand-recolor.mjs --check app/routes   (exit 1 if any purple left)
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";

const GRADIENT = "linear-gradient($1, #FF4B8F 0%, #8C5CFF 100%)";

/** [pattern, replacement], applied in order. */
const RULES = [
  // Their two-stop purple gradients become the brand gradient.
  [/linear-gradient\(\s*([0-9]+deg|to [a-z ]+)\s*,\s*#5B21B6\s*(?:0%)?\s*,\s*#7C3AED\s*(?:100%)?\s*\)/gi, GRADIENT],
  [/linear-gradient\(\s*([0-9]+deg|to [a-z ]+)\s*,\s*#7C3AED\s*(?:0%)?\s*,\s*#5B21B6\s*(?:100%)?\s*\)/gi, GRADIENT],
  [/linear-gradient\(\s*([0-9]+deg|to [a-z ]+)\s*,\s*#a78bfa\s*(?:0%)?\s*,\s*#c4b5fd\s*(?:100%)?\s*\)/gi,
    "linear-gradient($1, #FF9CC2 0%, #C3A8FF 100%)"],
  [/linear-gradient\(\s*([0-9]+deg|to [a-z ]+)\s*,\s*#f5f3ff\s*,\s*#ede9fe\s*\)/gi,
    "linear-gradient($1, #FFF1F7, #F1EAFF)"],
  // 8-digit (#rrggbbaa) variants keep their transparency.
  [/#5B21B6([0-9a-f]{2})\b/gi, "#6B3FE0$1"],
  [/#7C3AED([0-9a-f]{2})\b/gi, "#8C5CFF$1"],
  [/#8B5CF6([0-9a-f]{2})\b/gi, "#8C5CFF$1"],
  // Solid colours.
  [/#5B21B6\b/gi, "#6B3FE0"],
  [/#4C1D95\b/gi, "#4E2BB8"],
  [/#6D28D9\b/gi, "#6B3FE0"],
  [/#8B5CF6\b/gi, "#8C5CFF"],
  [/#7C3AED\b/gi, "#8C5CFF"],
  [/#1E1B4B\b/gi, "#101336"],
  [/#A78BFA\b/gi, "#A98BFF"],
  [/#C4B5FD\b/gi, "#C9B3FF"],
  [/#D8B4FE\b/gi, "#D9C8FF"],
  [/#DDD6FE\b/gi, "#E2D6FF"],
  [/#EDE9FE\b/gi, "#EFE8FF"],
  [/#F5F3FF\b/gi, "#F8F4FF"],
  [/#F3E8FF\b/gi, "#FCE7F1"],
  [/#E0E7FF\b/gi, "#EDE5FF"],
  [/#A5B4FC\b/gi, "#FF8DB8"], // hover borders pick up the brand pink
  [/#6366F1\b/gi, "#8C5CFF"],
  [/#4F46E5\b/gi, "#6B3FE0"],
  [/rgba\(\s*91\s*,\s*33\s*,\s*182\s*,/gi, "rgba(107,63,224,"],
  [/rgba\(\s*124\s*,\s*58\s*,\s*237\s*,/gi, "rgba(140,92,255,"],
];

/** Purples that must not survive a recolour. */
const LEFTOVER = /#(5B21B6|7C3AED|8B5CF6|4C1D95|6D28D9|1E1B4B|A78BFA|C4B5FD|D8B4FE|DDD6FE|EDE9FE|F5F3FF|F3E8FF|E0E7FF|A5B4FC|6366F1|4F46E5)\b|rgba\(\s*(91\s*,\s*33\s*,\s*182|124\s*,\s*58\s*,\s*237)/gi;

const EXT = new Set([".jsx", ".js", ".tsx", ".ts", ".css", ".liquid"]);
function files(target) {
  if (statSync(target).isDirectory()) {
    return readdirSync(target).flatMap((f) => files(join(target, f)));
  }
  return EXT.has(extname(target)) ? [target] : [];
}

const args = process.argv.slice(2);
const check = args[0] === "--check";
const targets = (check ? args.slice(1) : args).flatMap(files);
let leftovers = 0;
for (const f of targets) {
  const before = readFileSync(f, "utf8");
  if (check) {
    const hits = before.match(LEFTOVER) ?? [];
    if (hits.length) console.log(`${f}: ${hits.length} reference purple(s) left`);
    leftovers += hits.length;
    continue;
  }
  let after = before;
  for (const [pattern, replacement] of RULES) after = after.replace(pattern, replacement);
  if (after !== before) {
    writeFileSync(f, after);
    console.log(`recoloured ${f}`);
  }
}
if (check) process.exit(leftovers ? 1 : 0);
