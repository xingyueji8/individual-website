import { json } from "../http/responses.js";
import envelope from "./ui-update.js";

const { base, revision } = JSON.parse(envelope.payload);

export function harmonyUi(url) {
  const params = url.searchParams;
  const since = Number(params.get("since") || 0);
  const available = Number(params.get("base")) === base &&
    Number.isSafeInteger(since) && since >= 0 && since < revision;
  const result = params.get("meta") === "1"
    ? { revision: available ? revision : null }
    : { update: available ? envelope : null };
  return json(result, 200, { "Cache-Control": "no-store" });
}
