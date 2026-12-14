import type { Env } from "./types";

// Who a visitor without an account is, for the day's limits: the home page's
// free chat (trial.ts) and the public forms (requests.ts). A salted hash of
// the address and the day, so a row in trial_uses can't be reversed to an
// address by anyone who sees the table, and the same visitor looks
// different tomorrow. kind says which limit a row counts against
// (migration 0021).

export type VisitorUse = "trial" | "form";

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function visitorHash(env: Env, ip: string, day: string): Promise<string> {
  const data = new TextEncoder().encode(`${env.BETTER_AUTH_SECRET}:${day}:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// How many of this kind the visitor has had today.
export async function visitorUsesToday(env: Env, kind: VisitorUse, visitor: string, day: string): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM trial_uses WHERE kind = ? AND day = ? AND visitor = ?").bind(kind, day, visitor).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function recordVisitorUse(env: Env, kind: VisitorUse, visitor: string, day: string): Promise<void> {
  await env.DB.prepare("INSERT INTO trial_uses (id, visitor, day, kind, created_at) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), visitor, day, kind, Date.now()).run();
}
