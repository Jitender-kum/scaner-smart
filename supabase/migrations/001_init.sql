-- RTO Guard — Supabase Postgres Schema (001_init.sql)
-- Run in Supabase SQL Editor. Safe/idempotent to re-run.

CREATE TABLE IF NOT EXISTS awb_map (
  awb TEXT NOT NULL,
  order_id TEXT NOT NULL,
  panel_id TEXT NOT NULL,
  alias_type TEXT NOT NULL DEFAULT 'UNKNOWN'
    CHECK (alias_type IN ('FORWARD', 'RTO_SECONDARY', 'UNKNOWN')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (awb, panel_id)
);

CREATE INDEX IF NOT EXISTS idx_awb_map_awb ON awb_map (awb);
CREATE INDEX IF NOT EXISTS idx_awb_map_order_id ON awb_map (order_id);

CREATE TABLE IF NOT EXISTS scan_logs (
  scan_id TEXT PRIMARY KEY,
  raw_barcode TEXT NOT NULL,
  awb_normalized TEXT NOT NULL,
  order_id TEXT,
  panel_id TEXT,
  mapping_status TEXT NOT NULL
    CHECK (mapping_status IN ('PENDING', 'MAPPED', 'NOT_FOUND', 'CORRUPTED')),
  sheet_synced BOOLEAN NOT NULL DEFAULT FALSE,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ,
  match_state TEXT
    CHECK (match_state IS NULL OR match_state IN ('MATCHED_OK', 'GRACE_WAIT', 'CONFLICT_STATUS', 'EXPIRED_UNMATCHED')),
  nimbus_status TEXT,
  next_check_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  reconciled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_scan_logs_awb ON scan_logs (awb_normalized);
CREATE INDEX IF NOT EXISTS idx_scan_logs_status ON scan_logs (mapping_status);
CREATE INDEX IF NOT EXISTS idx_scan_logs_sheet_synced_pending
  ON scan_logs (sheet_synced)
  WHERE mapping_status = 'MAPPED' AND sheet_synced = FALSE;
CREATE INDEX IF NOT EXISTS idx_scan_logs_next_check ON scan_logs (match_state, next_check_at);
CREATE INDEX IF NOT EXISTS idx_scan_logs_scanned_at ON scan_logs (scanned_at DESC);

CREATE TABLE IF NOT EXISTS sync_cursors (
  panel_id TEXT PRIMARY KEY,
  last_synced_at TIMESTAMPTZ,
  last_status TEXT NOT NULL
    CHECK (last_status IN ('OK', 'FAILED'))
);

-- Enable RLS with no public policies so only server DATABASE_URL (service role) accesses data.
ALTER TABLE awb_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE scan_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_cursors ENABLE ROW LEVEL SECURITY;
