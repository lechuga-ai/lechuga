-- Two caps on things that send mail, or spend our money, for free (the
-- security review of December 2026). Additive. Run once per tier, local
-- then dev then prod, before the deploy that needs it.
--
-- 1. trial_uses grows a kind, so the salted visitor hash that limits the
--    home page's free chat per address per day (trial.ts) can limit the
--    public forms the same way (requests.ts): 'trial' as before, 'form' for
--    the request-access and feedback forms together.
--
-- 2. outbound_mail: one row per notification email sent because of
--    something one person did (notify.ts): a share, a pointer at a public
--    chat or bot, the note to an address that asked to sign in but has no
--    account. sender_id is who caused it (NULL for that note); recipient is
--    the user id it went to, or for the note a salted hash of the address;
--    ref says what it was about, so the same news is never sent twice to
--    the same person. Per sender per UTC day there's a ceiling
--    (config.json limits.notifications_per_day).

ALTER TABLE trial_uses ADD COLUMN kind TEXT NOT NULL DEFAULT 'trial';

CREATE TABLE outbound_mail (
  id TEXT PRIMARY KEY,
  sender_id TEXT,
  recipient TEXT NOT NULL,
  ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_outbound_mail_sender_created ON outbound_mail(sender_id, created_at);
CREATE INDEX idx_outbound_mail_recipient_ref ON outbound_mail(recipient, ref, created_at);
