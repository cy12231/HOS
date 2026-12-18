BEGIN;
-- CreateEnum
CREATE TYPE "ClinicalKind" AS ENUM ('ORDER', 'EXAM', 'PRESCRIPTION', 'TASK', 'VITAL', 'STATUS', 'NURSING', 'INCIDENT', 'HANDOVER');

-- AlterTable
ALTER TABLE "encounters" ADD COLUMN     "acceptedAt" TIMESTAMPTZ(3),
ADD COLUMN     "recordVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "record_versions" (
    "encounterId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "authorId" UUID NOT NULL,
    "submitted" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "complaint" TEXT NOT NULL,
    "present" TEXT NOT NULL,
    "past" TEXT NOT NULL,
    "allergies" TEXT NOT NULL,
    "diagnosis" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "record_versions_pkey" PRIMARY KEY ("encounterId","version")
);

-- CreateTable
CREATE TABLE "clinical_entries" (
    "id" UUID NOT NULL,
    "encounterId" UUID NOT NULL,
    "kind" "ClinicalKind" NOT NULL,
    "authorId" UUID NOT NULL,
    "assigneeId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "content" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "result" TEXT,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "clinical_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prescription_items" (
    "id" UUID NOT NULL,
    "prescriptionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "medicine" TEXT NOT NULL,
    "directions" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "prescription_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_executions" (
    "orderId" UUID NOT NULL,
    "nurseId" UUID NOT NULL,
    "performedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" TEXT NOT NULL,
    "exception" TEXT NOT NULL,

    CONSTRAINT "order_executions_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "clinical_receipts" (
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinical_receipts_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "clinical_entries_encounterId_kind_createdAt_idx" ON "clinical_entries"("encounterId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "clinical_entries_assigneeId_status_createdAt_idx" ON "clinical_entries"("assigneeId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "clinical_entries_kind_status_occurredAt_idx" ON "clinical_entries"("kind", "status", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "prescription_items_prescriptionId_position_key" ON "prescription_items"("prescriptionId", "position");

-- CreateIndex
CREATE INDEX "order_executions_nurseId_performedAt_idx" ON "order_executions"("nurseId", "performedAt");

-- AddForeignKey
ALTER TABLE "record_versions" ADD CONSTRAINT "record_versions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_versions" ADD CONSTRAINT "record_versions_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_entries" ADD CONSTRAINT "clinical_entries_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_entries" ADD CONSTRAINT "clinical_entries_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_entries" ADD CONSTRAINT "clinical_entries_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescription_items" ADD CONSTRAINT "prescription_items_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "clinical_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_executions" ADD CONSTRAINT "order_executions_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "clinical_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_executions" ADD CONSTRAINT "order_executions_nurseId_fkey" FOREIGN KEY ("nurseId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE record_versions ADD CHECK (version > 0);
ALTER TABLE prescription_items ADD CHECK (quantity > 0);
ALTER TABLE clinical_entries ADD CHECK (version > 0 AND (
  (kind = 'ORDER' AND status IN ('待执行','已停止','已执行','执行异常')) OR
  (kind = 'TASK' AND status IN ('待执行','进行中','已完成') AND "assigneeId" IS NOT NULL) OR
  (kind = 'PRESCRIPTION' AND status IN ('已开具','已作废')) OR
  (kind = 'EXAM' AND status IN ('已申请','已撤销')) OR
  (kind = 'HANDOVER' AND status = '已交接' AND "assigneeId" IS NOT NULL) OR
  (kind IN ('VITAL','NURSING','STATUS','INCIDENT') AND status = '已记录')
));
GRANT SELECT, INSERT ON record_versions, clinical_entries, prescription_items, order_executions, clinical_receipts TO hos_app;
GRANT UPDATE ("assigneeId", status, version, result, "finishedAt") ON clinical_entries TO hos_app;
COMMIT;
