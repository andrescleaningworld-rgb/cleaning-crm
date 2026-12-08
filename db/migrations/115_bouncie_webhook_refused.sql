-- 115: Bouncie webhook requests refused for their key (Settings -> Bouncie).
--
--   bouncie_connection.last_webhook_refused_at       when a request to
--                                                    /api/bouncie/webhook was
--                                                    last refused (401).
--   bouncie_connection.last_webhook_refused_reason   why, in one line: "It sent
--                                                    no key.", "The key it sent
--                                                    does not match." or "The
--                                                    webhook key is not set in
--                                                    the app."
--
-- Lets Settings tell "Bouncie is sending, but the key doesn't match" from
-- "nothing received". The key itself is never stored.
--
-- Only adds two columns; nothing is deleted. Running it again changes nothing.

ALTER TABLE bouncie_connection ADD COLUMN IF NOT EXISTS last_webhook_refused_at TIMESTAMPTZ;
ALTER TABLE bouncie_connection ADD COLUMN IF NOT EXISTS last_webhook_refused_reason TEXT NOT NULL DEFAULT '';
