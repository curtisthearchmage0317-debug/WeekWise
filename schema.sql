CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('task', 'event')),
  due_at INTEGER NOT NULL,
  scheduled_at INTEGER NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent')),
  sent_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (device_id) REFERENCES devices(device_id)
);

CREATE INDEX IF NOT EXISTS idx_reminders_due
ON reminders(status, scheduled_at);

CREATE INDEX IF NOT EXISTS idx_reminders_device
ON reminders(device_id, status);