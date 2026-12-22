-- Additive migration for email sign-in codes and self-service password reset.
-- Apply before deploying the matching code. To roll back code, leave these
-- tables in place: older code ignores them and they hold only short-lived rows.

-- One pending sign-in code per account. The browser keeps a random challenge
-- token in an HttpOnly cookie; only keyed MACs of that token and of the code
-- are stored, never the code itself.
CREATE TABLE email_sign_in_challenges (
  challenge_hash TEXT PRIMARY KEY CHECK (length(challenge_hash) = 64 AND challenge_hash NOT GLOB '*[^0-9a-f]*'),
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  generation INTEGER NOT NULL,
  code_mac TEXT NOT NULL CHECK (length(code_mac) = 64 AND code_mac NOT GLOB '*[^0-9a-f]*'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sign_in_challenges_expiry ON email_sign_in_challenges(expires_at);

-- Rolling hourly and daily counters for email authentication: messages sent
-- without a session (sign-in codes and self-service resets) and failed code
-- guesses per account. Buckets are keyed pseudonyms; rows expire after a day.
CREATE TABLE email_auth_events (
  id INTEGER PRIMARY KEY,
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX idx_email_auth_events_bucket ON email_auth_events(bucket, at);
CREATE INDEX idx_email_auth_events_at ON email_auth_events(at);

-- A changed email, role, status, password or session generation (including an
-- administrator's forced sign-out) also invalidates any pending sign-in code.
CREATE TRIGGER users_revoke_sign_in_codes AFTER UPDATE OF email, role, status, password_hash, session_generation ON users
WHEN NEW.email IS NOT OLD.email OR NEW.role IS NOT OLD.role OR NEW.status IS NOT OLD.status
  OR NEW.password_hash IS NOT OLD.password_hash OR NEW.session_generation IS NOT OLD.session_generation
BEGIN
  DELETE FROM email_sign_in_challenges WHERE user_id = NEW.id;
END;
