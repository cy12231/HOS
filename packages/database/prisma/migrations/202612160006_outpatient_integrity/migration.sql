BEGIN;
CREATE TABLE consultation_charges (
  id uuid PRIMARY KEY,
  "encounterId" uuid NOT NULL REFERENCES encounters(id) ON UPDATE CASCADE,
  "itemId" uuid NOT NULL REFERENCES charge_items(id) ON UPDATE CASCADE,
  "authorId" uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  quantity integer NOT NULL CHECK (quantity > 0),
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cancelledAt" timestamptz(3),
  reason text
);
CREATE INDEX "consultation_charges_encounterId_createdAt_idx" ON consultation_charges("encounterId","createdAt");
GRANT SELECT, INSERT ON consultation_charges TO hos_app;
GRANT UPDATE ("cancelledAt", reason) ON consultation_charges TO hos_app;
ALTER TABLE billing_orders ADD COLUMN "consultationId" uuid REFERENCES consultation_charges(id) ON UPDATE CASCADE,
  ADD COLUMN "verifiedReturn" jsonb,
  DROP CONSTRAINT bill_valid,
  ADD CONSTRAINT bill_valid CHECK (amount >= 0 AND num_nonnulls("registrationId","entryId","consultationId")=1);
CREATE UNIQUE INDEX "billing_orders_consultationId_key" ON billing_orders("consultationId");
ALTER TABLE daily_closings ADD COLUMN snapshot jsonb;
CREATE INDEX "registrations_status_expiresAt_idx" ON registrations(status,"expiresAt");
COMMIT;
