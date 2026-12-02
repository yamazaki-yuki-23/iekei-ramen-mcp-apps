-- ご意見・ご要望（#449）。連絡先と接続元は持たない。処理済みの声も自動では消さない（オーナーの決定）。
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'complaint', 'other')),
  body TEXT NOT NULL,
  page TEXT,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  issue INTEGER,
  handled_at TEXT
);
CREATE INDEX IF NOT EXISTS feedback_status_received_at ON feedback (status, received_at);
