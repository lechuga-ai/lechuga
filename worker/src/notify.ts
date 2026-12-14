import type { Env } from "./types";
import { sendEmail } from "./email";
import type { EmailContent } from "./email/templates";
import config from "../config.json";

// Mail that one person's action sends to another: a share, a pointer at a
// public chat or bot, the note to an address that tried to sign in without
// an account. Each is recorded in outbound_mail (migration 0021) and held
// to two rules there, so nobody can use Lechuga to fill someone's inbox
// from hello@lechuga.ai:
//
//   - the same news goes to the same person once: a share re-made after a
//     removal, a pointer at the same chat again, send nothing more;
//   - one sender causes at most limits.notifications_per_day emails a day.
//
// The row is written before the mail goes, so a send that fails is not
// retried into a flood; the person just doesn't hear, and the thing itself
// (the share, the pointer) stands regardless.

export type NotifyOutcome = "sent" | "repeat" | "capped";

export async function notify(
  env: Env,
  opts: {
    // Whose action this is; null when nobody's (the sign-in note), in which
    // case only the repeat rule applies.
    senderId: string | null;
    // A user id, or for an address without an account its emailHash.
    recipient: string;
    // What it's about ("chat:<id>", "pointer:<url>", "no-account").
    ref: string;
    to: string;
    mail: EmailContent;
    // How long before the same news may be sent to the same person again.
    // Left out, never.
    repeatAfterMs?: number;
  }
): Promise<NotifyOutcome> {
  const now = Date.now();
  const last = await env.DB.prepare("SELECT MAX(created_at) AS at FROM outbound_mail WHERE recipient = ? AND ref = ?").bind(opts.recipient, opts.ref).first<{ at: number | null }>();
  if (last?.at && now - last.at < (opts.repeatAfterMs ?? Infinity)) return "repeat";
  if (opts.senderId) {
    const startOfDay = new Date().setUTCHours(0, 0, 0, 0);
    const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM outbound_mail WHERE sender_id = ? AND created_at >= ?").bind(opts.senderId, startOfDay).first<{ n: number }>();
    if ((sent?.n ?? 0) >= config.limits.notifications_per_day) return "capped";
  }
  await env.DB.prepare("INSERT INTO outbound_mail (id, sender_id, recipient, ref, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), opts.senderId, opts.recipient, opts.ref, now)
    .run();
  await sendEmail(env, { to: opts.to, ...opts.mail });
  return "sent";
}

// An address as a recipient, for mail to someone with no account: salted,
// so the table never holds the address itself.
export async function emailHash(env: Env, email: string): Promise<string> {
  const data = new TextEncoder().encode(`${env.BETTER_AUTH_SECRET}:mail:${email.toLowerCase()}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
