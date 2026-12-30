import { json } from "../http/responses.js";
import initialUpdate from "./ui-update.js";
import navigationUpdates from "./ui-nav-updates.js";

// Each signed patch applies only to the assets in its original HAP.
const updates = new Map();
for (const envelope of [initialUpdate, ...navigationUpdates]) {
  const { base, revision } = JSON.parse(envelope.payload);
  updates.set(base, { revision, envelope });
}

export function harmonyUi(url) {
  const params = url.searchParams;
  const since = Number(params.get("since") || 0);
  const update = updates.get(Number(params.get("base")));
  const available = update && Number.isSafeInteger(since) && since >= 0 && since < update.revision;
  const result = params.get("meta") === "1"
    ? { revision: available ? update.revision : null }
    : { update: available ? update.envelope : null };
  return json(result, 200, { "Cache-Control": "no-store" });
}
