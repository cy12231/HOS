BEGIN;
-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "requestId" TEXT;

-- CreateTable
CREATE TABLE "report_attachments" (
    "id" UUID NOT NULL,
    "releaseId" UUID NOT NULL,
    "objectKey" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "report_attachments_releaseId_key" ON "report_attachments"("releaseId");

-- CreateIndex
CREATE UNIQUE INDEX "report_attachments_objectKey_key" ON "report_attachments"("objectKey");

-- CreateIndex
CREATE INDEX "audit_logs_requestId_idx" ON "audit_logs"("requestId");

-- CreateIndex
CREATE INDEX "audit_logs_action_time_idx" ON "audit_logs"("action", "time");

-- CreateIndex
CREATE INDEX "audit_logs_dept_time_idx" ON "audit_logs"("dept", "time");

-- CreateIndex
CREATE INDEX "payment_events_actor_windowId_time_idx" ON "payment_events"("actor", "windowId", "time");

-- CreateIndex
CREATE INDEX "clinical_releases_encounterId_withdrawnAt_idx" ON "clinical_releases"("encounterId", "withdrawnAt");

-- AddForeignKey
ALTER TABLE "report_attachments" ADD CONSTRAINT "report_attachments_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "clinical_releases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE report_attachments ADD CHECK (bytes BETWEEN 1 AND 5242880 AND "mediaType" IN ('application/pdf','image/png','image/jpeg'));
GRANT SELECT,INSERT ON report_attachments TO hos_app;
COMMIT;
