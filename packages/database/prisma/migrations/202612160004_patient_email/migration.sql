BEGIN;
ALTER TABLE "patient_accounts"
  ADD COLUMN "emailHash" TEXT,
  ADD COLUMN "emailHint" TEXT,
  ADD CONSTRAINT "patient_accounts_login_channel" CHECK (
    "emailHash" IS NULL OR ("phoneHash" IS NULL AND "emailHint" IS NOT NULL)
  );
CREATE UNIQUE INDEX "patient_accounts_emailHash_key" ON "patient_accounts" ("emailHash");
COMMIT;
