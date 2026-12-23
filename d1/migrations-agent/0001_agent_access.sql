-- Use a dedicated ABSCISSA_AGENT_DATA binding. No user, team or billing tables.
CREATE TABLE IF NOT EXISTS agent_redirects (
  binding TEXT PRIMARY KEY,
  tenant TEXT NOT NULL,
  verifier TEXT NOT NULL,
  state TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_redirect_expiry ON agent_redirects (expires);
CREATE TABLE IF NOT EXISTS agent_accounts (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  UNIQUE(origin, issuer, subject)
);
CREATE TABLE IF NOT EXISTS agent_sessions (
  digest TEXT PRIMARY KEY,
  tenant TEXT NOT NULL,
  account TEXT NOT NULL REFERENCES agent_accounts(id),
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_session_expiry ON agent_sessions (expires);
CREATE TABLE IF NOT EXISTS agent_reading_list (
  account TEXT NOT NULL REFERENCES agent_accounts(id),
  report TEXT NOT NULL,
  PRIMARY KEY (account, report)
);
