-- INSTAAUTO 0005: Instagram login state kept in the database, not only in a browser cookie.
-- Phones often finish the Instagram/Facebook login in a different app or browser than the one that
-- started it, so the cookie is missing on return. The signed state plus a single-use row here still
-- proves the login was started from the admin (which needs the admin password).

CREATE TABLE IF NOT EXISTS oauth_states (
  nonce TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;
