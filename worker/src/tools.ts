import config from "../config.json";
import type { Env } from "./types";

// Tools the model can call while answering. Each one is a definition in the
// OpenAI function-calling shape (what the model sees) and a run function
// (what happens when it asks). New tools go in TOOLS; nothing else needs to
// know about them. Anything backed by a person's own account (their mail, a
// calendar) will need an account link first, and a tool that checks for it.

export type ToolDef = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  // Only offered when this says so: a search with no key isn't offered.
  available: (env: Env) => boolean;
  // What the chat shows while it runs, and after: "Searched: …", "Read: …".
  label: (args: Record<string, unknown>) => string;
  // The one thing about the call that is kept in tool_calls (migration 0010),
  // for a tool where knowing which service was reached is worth more than the
  // privacy it costs. A hostname, never a path or a query string, and leave it
  // off entirely unless the answer is clearly harmless: web_search doesn't
  // have one, because what someone searched for is theirs.
  logHost?: (args: Record<string, unknown>) => string | null;
  // True for a tool that brings text in from outside the chat (a web page,
  // search results). What it returns could have been written to steer the
  // model, so from then on, within the reply, tools marked trustedOnly are
  // withheld (reply.ts).
  external?: boolean;
  // True for a tool that acts on the person's behalf (writes to their
  // memory): only offered while nothing external has been read this reply.
  trustedOnly?: boolean;
  // The argument that is a web address to fetch. Once something external
  // has been read this reply, the tool only runs on addresses the person
  // typed or a search returned (reply.ts): a page can tell the model to
  // fetch an address of its own making, with anything the model knows
  // packed into it.
  urlArg?: string;
  run: (env: Env, args: Record<string, unknown>) => Promise<ToolOutcome>;
};

export type ToolOutcome = {
  // Goes back to the model, as the tool message.
  result: string;
  // What it cost us, in dollars, and what it costs the chat's payer, in
  // credits. The credits are our cost at the published markup, rounded up
  // to a whole number set in config.json so it's easy to say out loud.
  costUsd: number;
  credits: number;
  // Something for the chat to show or link: the pages a search found, or the
  // page that was read.
  links?: { title: string; url: string }[];
  // False when the service was reached and misbehaved, so tool_calls can tell
  // a working search from a failing one. A call that never left here (an
  // address we refuse to fetch) isn't a failure of theirs; leave it unset.
  ok?: boolean;
};

const T = config.tools;

const webSearch: ToolDef = {
  name: "web_search",
  description:
    "Search the web. Use it for anything that may have changed since your training data ends (news, prices, versions, schedules, who holds which job), for facts you aren't sure of, and when the person asks you to look something up. Returns titles, addresses and a short description of each page; use read_page on the ones that matter.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "What to search for, as you'd type it into a search engine" },
      freshness: {
        type: "string",
        enum: ["pd", "pw", "pm", "py"],
        description:
          "Only pages from the past day, week, month or year. Set it when the person wants what's current (news, results, prices, who holds a job); leave it off otherwise, since it drops older pages that may be the best ones.",
      },
    },
    required: ["query"],
  },
  available: (env) => Boolean(env.BRAVE_SEARCH_API_KEY),
  external: true,
  label: (args) => `Searched: ${String(args.query ?? "")}`,
  async run(env, args) {
    const query = String(args.query ?? "").trim().slice(0, 400);
    if (!query) return { result: "The query was empty.", costUsd: 0, credits: 0 };
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(T.web_search.results));
    url.searchParams.set("text_decorations", "false");
    // The model's call, not the person's: they only ever see the query.
    const freshness = String(args.freshness ?? "");
    if (["pd", "pw", "pm", "py"].includes(freshness)) url.searchParams.set("freshness", freshness);
    const call = () =>
      fetch(url, {
        headers: { accept: "application/json", "X-Subscription-Token": env.BRAVE_SEARCH_API_KEY! },
        signal: AbortSignal.timeout(T.timeout_ms),
      });
    let res = await call();
    // The free tier allows one query a second across everyone, so two people
    // searching at once is a 429. Once more after a beat, then give up.
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 1100));
      res = await call();
    }
    if (!res.ok) {
      console.error("brave search failed", res.status, (await res.text()).slice(0, 200));
      // Not charged: Brave doesn't count a refused call against the quota or
      // the bill, and it was our failure, not theirs. ok: false keeps it on
      // the dashboard, where a run of these is the thing to notice.
      return { result: "The search failed; say so, and answer from what you know.", ok: false, costUsd: 0, credits: 0 };
    }
    // Every answered call is billed, even one that finds nothing.
    const cost = { costUsd: T.web_search.cost_usd, credits: T.web_search.credits };
    const data = (await res.json()) as { web?: { results?: { title?: string; url?: string; description?: string; age?: string }[] } };
    const results = (data.web?.results ?? []).filter((r) => r.url && r.title);
    if (results.length === 0) return { result: `No results for "${query}".`, ...cost };
    const lines = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.age ? `\n   (${r.age})` : ""}\n   ${r.description ?? ""}`);
    return {
      result: `Results for "${query}":\n\n${lines.join("\n\n")}`,
      links: results.map((r) => ({ title: r.title!, url: r.url! })),
      ...cost,
    };
  },
};

const readPage: ToolDef = {
  name: "read_page",
  description:
    "Fetch a web page and read it as text. Use it on a search result that looks right, or on an address the person gave you. Long pages are cut off; say so if what you needed was probably further down.",
  parameters: {
    type: "object",
    properties: { url: { type: "string", description: "The page's full address, starting with http:// or https://" } },
    required: ["url"],
  },
  available: () => true,
  external: true,
  urlArg: "url",
  label: (args) => `Read: ${hostOf(String(args.url ?? ""))}`,
  // Not hostOf: that falls back to the raw string so the chat has something
  // to show, and the raw string is whatever the model made up. Stored, it
  // would be a text column quietly holding model output. Only a real host.
  logHost: (args) => {
    try {
      return new URL(String(args.url ?? "")).hostname;
    } catch {
      return null;
    }
  },
  async run(env, args) {
    const free = { costUsd: 0, credits: 0 };
    let url: URL;
    try {
      url = new URL(String(args.url ?? ""));
    } catch {
      return { result: "That isn't a valid address.", ...free };
    }
    // Only the public web. No other schemes, and nothing on our own network:
    // the worker can reach things a browser can't, and a page could tell the
    // model to ask for them.
    if (!/^https?:$/.test(url.protocol) || isPrivateHost(url.hostname)) {
      return { result: "That address can't be read from here.", ...free };
    }
    let res: Response;
    try {
      const fetched = await fetchPublic(url);
      res = fetched.res;
      url = fetched.url;
    } catch (err) {
      if (err instanceof RefusedAddress) return { result: "That address can't be read from here.", ...free };
      return { result: `Couldn't reach ${url.hostname}: ${(err as Error).message}`, ok: false, ...free };
    }
    if (!res.ok) return { result: `${url.hostname} answered ${res.status}.`, ok: false, ...free };
    const type = res.headers.get("content-type") ?? "";
    // Read up to the cap and no further: the page chose its own size, and
    // a hostile one could otherwise pour hundreds of megabytes into the
    // worker's memory before a check that waited for the whole body.
    const raw = await readUpTo(res, T.read_page.max_bytes);
    if (raw === null) return { result: "That page is too large to read.", ...free };
    let text: string;
    if (type.includes("text/plain") || type.includes("markdown")) {
      text = new TextDecoder().decode(raw);
    } else {
      // Cloudflare's converter, the same one that reads attached PDFs and
      // Office files (convert.ts), turns the HTML or PDF into markdown.
      const ext = type.includes("pdf") ? "pdf" : "html";
      const form = new FormData();
      form.append("files", new Blob([raw], { type: type.split(";")[0] || "text/html" }), `page.${ext}`);
      const conv = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.AI_GATEWAY_ACCOUNT_ID}/ai/tomarkdown`, {
        method: "POST",
        headers: { authorization: `Bearer ${env.CF_API_TOKEN}` },
        body: form,
        signal: AbortSignal.timeout(T.timeout_ms),
      });
      const data = (await conv.json().catch(() => null)) as { success?: boolean; result?: { data?: string }[] } | null;
      const md = data?.result?.[0]?.data;
      if (!conv.ok || typeof md !== "string") return { result: `Couldn't read the page at ${url.hostname}.`, ok: false, ...free };
      const contents = md.indexOf("## Contents");
      text = contents >= 0 ? md.slice(contents + "## Contents".length) : md;
    }
    text = text.replace(/\n{3,}/g, "\n\n").trim();
    const cut = text.length > T.read_page.max_chars;
    return {
      result: `Contents of ${url.href}${cut ? " (cut off; the page is longer)" : ""}:\n\n${text.slice(0, T.read_page.max_chars)}`,
      links: [{ title: url.hostname, url: url.href }],
      ...free,
    };
  },
};

export const TOOLS: ToolDef[] = [webSearch, readPage];

export function toolsFor(env: Env): ToolDef[] {
  return TOOLS.filter((t) => t.available(env));
}

// The shape the model is sent.
export function toolSchemas(tools: ToolDef[]) {
  return tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

function hostOf(u: string): string {
  try {
    return new URL(u).hostname;
  } catch {
    return u.slice(0, 60);
  }
}

const MAX_REDIRECTS = 5;

class RefusedAddress extends Error {}

// Fetches a page, following redirects by hand so every hop gets the same
// check as the first address: a public page can answer with a redirect to
// somewhere private, and with redirect: "follow" the runtime would go there
// unasked. Returns the response and the address it finally came from.
// The body, whole, if it fits in maxBytes; null as soon as it's clear it
// won't, from the declared length or from the bytes themselves, with the
// rest of the download cancelled.
async function readUpTo(res: Response, maxBytes: number): Promise<ArrayBuffer | null> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > maxBytes) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return new ArrayBuffer(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out.buffer;
}

async function fetchPublic(start: URL): Promise<{ res: Response; url: URL }> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; Lechuga/1.0; +https://lechuga.ai)", accept: "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9,*/*;q=0.5" },
      redirect: "manual",
      signal: AbortSignal.timeout(T.timeout_ms),
    });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) return { res, url };
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new RefusedAddress("redirected to an address that isn't valid");
    }
    if (!/^https?:$/.test(next.protocol) || isPrivateHost(next.hostname)) throw new RefusedAddress("redirected to an address that can't be read from here");
    url = next;
  }
  throw new Error("too many redirects");
}

// Addresses the worker must not fetch on the model's behalf: names and
// IPv4 ranges that mean something on a network and nothing on the public
// web (loopback, private, link-local and the cloud metadata address,
// carrier-grade NAT, benchmarking, multicast and above). IPv6 literals
// are refused whole; the public web is reachable by name.
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".arpa")) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  return h.startsWith("[") || h.includes(":");
}
