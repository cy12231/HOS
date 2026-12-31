CREATE TABLE knowledge_usage_events (
  id uuid PRIMARY KEY,
  "hospitalId" uuid NOT NULL,
  "departmentId" uuid,
  "baseIds" jsonb NOT NULL CHECK (jsonb_typeof("baseIds") = 'array' AND jsonb_array_length("baseIds") > 0),
  "requestId" uuid NOT NULL,
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
  purpose text NOT NULL CHECK (purpose IN ('CHAT','SEARCH','LOOKUP','PREVIEW','DOWNLOAD','EMBEDDING')),
  result text NOT NULL CHECK (result IN ('HIT','MISS','CONFLICT','STOPPED','TIMEOUT','FAILED','SUCCESS')),
  "messageId" uuid REFERENCES knowledge_messages(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "durationMs" integer NOT NULL CHECK ("durationMs" >= 0),
  model text,
  "inputTokens" integer CHECK ("inputTokens" >= 0),
  "outputTokens" integer CHECK ("outputTokens" >= 0),
  "priceRevision" text,
  "costMicros" bigint CHECK ("costMicros" IS NULL OR ("costMicros" >= 0 AND "priceRevision" IS NOT NULL)),
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "knowledge_usage_events_requestId_purpose_attempt_key"
  ON knowledge_usage_events ("requestId", purpose, attempt);
CREATE INDEX "knowledge_usage_events_hospitalId_createdAt_idx"
  ON knowledge_usage_events ("hospitalId", "createdAt");
CREATE INDEX "knowledge_usage_events_hospitalId_departmentId_createdAt_idx"
  ON knowledge_usage_events ("hospitalId", "departmentId", "createdAt");
CREATE INDEX "knowledge_usage_events_messageId_idx" ON knowledge_usage_events ("messageId");
GRANT SELECT, INSERT ON knowledge_usage_events TO hos_app;
