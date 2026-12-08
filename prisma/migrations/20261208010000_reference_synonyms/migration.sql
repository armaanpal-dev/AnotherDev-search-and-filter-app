-- Synonyms move to the reference app's shape: one word + comma-separated synonyms,
-- keyed by shop domain. Interchangeable groups keep their first term as the word;
-- one-way rules become word = input, synonyms = terms (the reference app has no
-- one-way synonyms). Duplicate words for a shop are merged into one row.
CREATE TABLE "Synonym_reference" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "word" TEXT NOT NULL,
  "synonyms" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

WITH converted AS (
  SELECT s."id", sh."domain" AS shop, s."createdAt",
         lower(btrim(CASE WHEN s."type" = 'oneway' AND s."input" IS NOT NULL THEN s."input" ELSE s."terms"[1] END)) AS word,
         CASE WHEN s."type" = 'oneway' AND s."input" IS NOT NULL THEN s."terms" ELSE s."terms"[2:] END AS rest
  FROM "Synonym" s JOIN "Shop" sh ON sh."id" = s."shopId"
), merged AS (
  SELECT shop, word, MIN("createdAt") AS "createdAt", (array_agg("id" ORDER BY "createdAt"))[1] AS id,
         string_agg(DISTINCT btrim(t), ', ') AS synonyms
  FROM converted, unnest(rest) AS t
  WHERE word IS NOT NULL AND word <> '' AND btrim(t) <> '' AND lower(btrim(t)) <> word
  GROUP BY shop, word
)
INSERT INTO "Synonym_reference" ("id", "shop", "word", "synonyms", "isActive", "createdAt")
SELECT id, shop, word, synonyms, true, "createdAt" FROM merged;

DROP TABLE "Synonym";
ALTER TABLE "Synonym_reference" RENAME TO "Synonym";
ALTER TABLE "Synonym" RENAME CONSTRAINT "Synonym_reference_pkey" TO "Synonym_pkey";
CREATE UNIQUE INDEX "Synonym_shop_word_key" ON "Synonym"("shop", "word");
