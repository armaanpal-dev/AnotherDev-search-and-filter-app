import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { getSynonymActivationStatus } from "../lib/reference/synonymActivation.server.js";

/**
 * GET /app/synonym-status?check=<key>
 *
 * The Synonyms page polls this while activation reads "applying" or
 * "unavailable". The route was missing, so a poll got the app's 404 page back
 * and the status line stayed stuck. Synonyms here go live as soon as they are
 * saved, so this normally answers "active" on the first poll. `requestKey`
 * echoes `check`, so the page ignores answers to an older poll.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  const requestKey = (new URL(request.url).searchParams.get("check") ?? "").slice(0, 64);
  try {
    return { ...(await getSynonymActivationStatus()), requestKey };
  } catch {
    return { phase: "unavailable", requestKey };
  }
};
