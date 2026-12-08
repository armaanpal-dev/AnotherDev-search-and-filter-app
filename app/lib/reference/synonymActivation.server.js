import { invalidateShopByDomain } from "./invalidate.server.js";

/**
 * The reference app pushes synonyms into Meilisearch through a queue and reports
 * "applying" until that finishes. Here search reads the saved rows directly, so
 * a change is live as soon as the shop's cached search config is dropped.
 */
export async function queueSynonymActivation(shop) {
  await invalidateShopByDomain(shop);
  return "immediate";
}

export async function getSynonymActivationStatus() {
  return { phase: "active", revision: "postgres", jobId: null };
}
