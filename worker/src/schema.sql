CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    added_by TEXT NOT NULL DEFAULT 'admin'
);

CREATE TABLE IF NOT EXISTS user_keys (
    id TEXT PRIMARY KEY,
    pubkey TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    times_seen INTEGER NOT NULL DEFAULT 1,
    generation INTEGER NOT NULL DEFAULT 1
);
