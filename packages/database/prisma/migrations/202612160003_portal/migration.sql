BEGIN;
-- DropIndex
DROP INDEX "payment_events_billId_kind_key";

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "birthDate" TEXT,
ADD COLUMN     "documentHash" TEXT,
ADD COLUMN     "documentType" TEXT,
ADD COLUMN     "identity" TEXT,
ADD COLUMN     "phoneTail" TEXT;

-- AlterTable
ALTER TABLE "patient_accounts" ADD COLUMN     "notify" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "passwordHash" TEXT,
ADD COLUMN     "phoneHash" TEXT,
ADD COLUMN     "phoneTail" TEXT,
ADD COLUMN     "profile" JSONB;

-- CreateTable
CREATE TABLE "portal_sessions" (
    "digest" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL,

    CONSTRAINT "portal_sessions_pkey" PRIMARY KEY ("digest")
);

-- CreateTable
CREATE TABLE "patient_activation" (
    "patientId" UUID NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "patient_activation_pkey" PRIMARY KEY ("patientId")
);

-- CreateTable
CREATE TABLE "self_readings" (
    "id" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "details" JSONB NOT NULL,

    CONSTRAINT "self_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_requests" (
    "id" UUID NOT NULL,
    "billId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "windowId" UUID NOT NULL,
    "reviewer" TEXT,
    "status" TEXT NOT NULL DEFAULT '待审核',
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refund_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipt_prints" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "actor" TEXT NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receipt_prints_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "portal_sessions_patientId_idx" ON "portal_sessions"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "patient_activation_digest_key" ON "patient_activation"("digest");

-- CreateIndex
CREATE INDEX "self_readings_patientId_time_idx" ON "self_readings"("patientId", "time");

-- CreateIndex
CREATE INDEX "refund_requests_billId_status_idx" ON "refund_requests"("billId", "status");

-- CreateIndex
CREATE INDEX "receipt_prints_paymentId_idx" ON "receipt_prints"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "patients_hospitalId_documentHash_key" ON "patients"("hospitalId", "documentHash");

-- CreateIndex
CREATE INDEX "payment_events_billId_kind_idx" ON "payment_events"("billId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "patient_accounts_phoneHash_key" ON "patient_accounts"("phoneHash");

-- AddForeignKey
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient_accounts"("patientId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_activation" ADD CONSTRAINT "patient_activation_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "self_readings" ADD CONSTRAINT "self_readings_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient_accounts"("patientId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_billId_fkey" FOREIGN KEY ("billId") REFERENCES "billing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_prints" ADD CONSTRAINT "receipt_prints_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payment_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX payment_once ON payment_events("billId") WHERE kind='收费';
CREATE UNIQUE INDEX pending_review ON refund_requests("billId") WHERE status='待审核';
GRANT INSERT ON patient_accounts, payment_events, daily_closings, patients TO hos_app;
GRANT SELECT, INSERT ON receipt_prints,self_readings TO hos_app;
GRANT SELECT, INSERT, UPDATE ON refund_requests TO hos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON portal_sessions, patient_activation TO hos_app;
ALTER TABLE billing_orders ADD COLUMN "claimedBy" TEXT, ADD COLUMN "claimedAt" TIMESTAMPTZ(3), ADD COLUMN "claimedWindow" UUID;
ALTER TABLE refund_requests ADD COLUMN quantities JSONB NOT NULL, ADD COLUMN ticket TEXT UNIQUE;
ALTER TABLE patient_accounts ADD COLUMN "readAt" TIMESTAMPTZ(3), ADD COLUMN viewed JSONB;
COMMIT;
