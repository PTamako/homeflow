-- Record that each owner's lower/upper credit-card threshold was notified in a period.
-- This prevents a threshold already reached from generating a fresh daily inbox row.
CREATE TABLE IF NOT EXISTS credit_card_spending_alert_deliveries (
 household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
 recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 alert_key TEXT NOT NULL CHECK(length(alert_key) BETWEEN 1 AND 180),
 notified_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(household_id,recipient_user_id,alert_key)
);
CREATE INDEX IF NOT EXISTS idx_credit_card_alert_deliveries_owner
 ON credit_card_spending_alert_deliveries(household_id,recipient_user_id);
