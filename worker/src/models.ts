import config from "../config.json";

// The models, as config.json lists them, and one question answered in one
// place: which model does a chat or a bot actually run on today?
//
// A chat keeps the model it started with (ModelConfig in types.ts). When
// Cloudflare retires a model it stops serving it outright (HTTP 410), so a
// chat left on one would never get another reply. Its config entry names a
// replaced_by, and everything that loads a chat or a bot (sharing.ts,
// bots.ts) passes the stored id through currentModel first. Replies on such a
// chat go to the replacement and are charged at its rate, and the browser is
// shown the replacement. Nothing is rewritten in the database: the next
// retirement is a config edit, not a migration.

// The default for new chats, titles, drafts and the nightly pass: first in
// the list.
export const DEFAULT_MODEL = config.models[0].id;

// Ids a new chat or a bot may be put on.
export const CURRENT_MODEL_IDS: ReadonlySet<string> = new Set(config.models.filter((m) => !("retired" in m && m.retired)).map((m) => m.id));

// What a stored model id runs on now. Follows replaced_by until it reaches a
// model that's still served; an id config.json has never heard of comes back
// as it is, so an unknown model fails loudly at the gateway rather than being
// quietly billed as something else.
export function currentModel(id: string): string {
  let cur = id;
  for (let hops = 0; hops < config.models.length; hops++) {
    const entry = config.models.find((m) => m.id === cur);
    if (!entry || !("replaced_by" in entry) || !entry.replaced_by) return cur;
    cur = entry.replaced_by;
  }
  return cur;
}

// The model a row says, brought up to date, for anything shaped like a chat
// or a bot (a bot's model is null when it uses the default).
export function withCurrentModel<T extends { model: string | null }>(row: T): T {
  return row.model ? { ...row, model: currentModel(row.model) } : row;
}
