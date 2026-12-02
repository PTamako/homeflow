-- A durable first-trigger identity, separate from per-device Push delivery.
-- Unsent quiet-hour notices can resume without generating another annual event.
CREATE TABLE IF NOT EXISTS credit_card_spending_alert_deliveries (
 household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
 recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 alert_key TEXT NOT NULL CHECK(length(alert_key) BETWEEN 1 AND 180),
 triggered_on TEXT NOT NULL CHECK(length(triggered_on)=10),
 period_end TEXT NOT NULL CHECK(length(period_end)=10 AND period_end>=triggered_on),
 inbox_registered INTEGER NOT NULL DEFAULT 0 CHECK(inbox_registered IN (0,1)),
 notified_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(household_id,recipient_user_id,alert_key)
);
CREATE INDEX IF NOT EXISTS idx_credit_card_alert_deliveries_owner
 ON credit_card_spending_alert_deliveries(household_id,recipient_user_id);
