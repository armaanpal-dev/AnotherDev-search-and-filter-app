-- Search tools move to the reference app's shape (keyed by shop domain).
-- Existing rows are carried across before the old tables are dropped.

-- Blacklist ------------------------------------------------------------------
CREATE TABLE "SearchSuggestionBlacklist" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "term" TEXT NOT NULL,
  "operator" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "SearchSuggestionBlacklist_shop_term_operator_key" ON "SearchSuggestionBlacklist"("shop", "term", "operator");
CREATE INDEX "SearchSuggestionBlacklist_shop_isActive_idx" ON "SearchSuggestionBlacklist"("shop", "isActive");

INSERT INTO "SearchSuggestionBlacklist" ("id", "shop", "term", "operator", "isActive", "createdAt", "updatedAt")
SELECT b."id", s."domain", b."term",
       CASE WHEN b."operator" = 'equals' THEN 'exact' ELSE 'contains' END,
       b."active", b."createdAt", b."createdAt"
FROM "SuggestionBlacklist" b JOIN "Shop" s ON s."id" = b."shopId"
ON CONFLICT DO NOTHING;
DROP TABLE "SuggestionBlacklist";

-- Redirects: one row per term becomes one redirect per target ----------------
CREATE TABLE "SearchRedirect" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "targetUrl" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "SearchRedirect_shop_idx" ON "SearchRedirect"("shop");

CREATE TABLE "SearchRedirectQuery" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "query" TEXT NOT NULL,
  "redirectId" TEXT NOT NULL REFERENCES "SearchRedirect"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SearchRedirectQuery_shop_query_key" ON "SearchRedirectQuery"("shop", "query");
CREATE INDEX "SearchRedirectQuery_redirectId_idx" ON "SearchRedirectQuery"("redirectId");

INSERT INTO "SearchRedirect" ("id", "shop", "targetUrl", "isActive", "createdAt", "updatedAt")
SELECT 'rd_' || md5(r."shopId" || '|' || r."url" || '|' || r."active"::text),
       s."domain", r."url", r."active", MIN(r."createdAt"), MIN(r."createdAt")
FROM "Redirect" r JOIN "Shop" s ON s."id" = r."shopId"
GROUP BY r."shopId", s."domain", r."url", r."active";

INSERT INTO "SearchRedirectQuery" ("id", "shop", "query", "redirectId")
SELECT r."id", s."domain", r."query",
       'rd_' || md5(r."shopId" || '|' || r."url" || '|' || r."active"::text)
FROM "Redirect" r JOIN "Shop" s ON s."id" = r."shopId"
ON CONFLICT DO NOTHING;
DROP TABLE "Redirect";

-- Banners: same table, reference columns -------------------------------------
ALTER TABLE "SearchBanner" ADD COLUMN "shop" TEXT;
ALTER TABLE "SearchBanner" ADD COLUMN "description" TEXT NOT NULL DEFAULT '';
UPDATE "SearchBanner" b SET "shop" = s."domain" FROM "Shop" s WHERE s."id" = b."shopId";
DELETE FROM "SearchBanner" WHERE "shop" IS NULL;
ALTER TABLE "SearchBanner" ALTER COLUMN "shop" SET NOT NULL;
ALTER TABLE "SearchBanner" RENAME COLUMN "active" TO "isActive";
DROP INDEX IF EXISTS "SearchBanner_shopId_query_active_idx";
ALTER TABLE "SearchBanner" DROP COLUMN "shopId";
-- The reference model allows one banner per slot; keep the oldest of any clash.
DELETE FROM "SearchBanner" a USING "SearchBanner" b
WHERE a."shop" = b."shop" AND a."query" = b."query" AND a."placement" = b."placement"
  AND a."position" = b."position"
  AND (a."createdAt" > b."createdAt" OR (a."createdAt" = b."createdAt" AND a."id" > b."id"));
CREATE UNIQUE INDEX "SearchBanner_shop_query_placement_position_key" ON "SearchBanner"("shop", "query", "placement", "position");
CREATE INDEX "SearchBanner_shop_query_isActive_idx" ON "SearchBanner"("shop", "query", "isActive");
