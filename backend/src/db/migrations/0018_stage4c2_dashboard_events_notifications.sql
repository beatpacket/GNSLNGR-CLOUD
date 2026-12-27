-- Stage 4C.2 — Executive Dashboard Settings, Personal Notification States, and Event Deferral Overrides
-- Additive, idempotent migration matching Neon PostgreSQL schema.
-- Never mutates source ERP documents (`due_date`, `status`, etc.).

CREATE TABLE IF NOT EXISTS user_dashboard_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  widget_visibility JSONB NOT NULL DEFAULT '{}'::jsonb,
  widget_order JSONB NOT NULL DEFAULT '[]'::jsonb,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_key TEXT NOT NULL CHECK (length(notification_key) BETWEEN 3 AND 240),
  source_entity_type TEXT NOT NULL,
  source_entity_id UUID NULL,
  state TEXT NOT NULL DEFAULT 'new'
    CHECK (state IN ('new', 'read', 'resolved', 'dismissed')),
  read_at TIMESTAMPTZ NULL,
  resolved_at TIMESTAMPTZ NULL,
  dismissed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_notification_states_user_key UNIQUE (user_id, notification_key)
);

CREATE INDEX IF NOT EXISTS idx_notification_states_user_state
  ON notification_states (user_id, state, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_states_source
  ON notification_states (source_entity_type, source_entity_id)
  WHERE source_entity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS dashboard_event_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 3 AND 240),
  source_entity_type TEXT NOT NULL,
  source_entity_id UUID NULL,
  deferred_until_date DATE NOT NULL,
  snooze_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_dashboard_event_overrides_user_key UNIQUE (user_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_dashboard_event_overrides_user_date
  ON dashboard_event_overrides (user_id, deferred_until_date);
