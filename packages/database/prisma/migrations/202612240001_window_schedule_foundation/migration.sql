BEGIN;
-- UUID 与半开时间区间组成排他键，允许相邻班次和跨日班次。
CREATE EXTENSION IF NOT EXISTS btree_gist;
-- CreateEnum
CREATE TYPE "CashierPosition" AS ENUM ('PRIMARY', 'REVIEW');

-- CreateEnum
CREATE TYPE "WindowShiftStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXCEPTION');

-- CreateEnum
CREATE TYPE "CashierDuty" AS ENUM ('WAITING', 'ON_DUTY', 'AWAY', 'HANDOVER', 'SIGNED_OUT', 'ABSENT');

-- CreateEnum
CREATE TYPE "CashierAttendanceEvent" AS ENUM ('SIGN_IN', 'LEAVE', 'RESUME', 'BEGIN_HANDOVER', 'SIGN_OUT', 'ABSENCE');

-- CreateEnum
CREATE TYPE "ShiftRequestKind" AS ENUM ('CHANGE', 'SWAP', 'LEAVE', 'SUBSTITUTE', 'OVERTIME');

-- CreateEnum
CREATE TYPE "ShiftRequestStatus" AS ENUM ('WAITING_PARTNER', 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "HandoverStatus" AS ENUM ('PENDING', 'EXCEPTION', 'CONFIRMED', 'CLOSED');

-- AlterTable
ALTER TABLE "cashier_windows" ADD COLUMN     "code" TEXT,
ADD COLUMN     "location" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "scheduleEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "serviceHours" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "serviceType" TEXT NOT NULL DEFAULT '普通收费窗口';

-- AlterTable
ALTER TABLE "billing_orders" ADD COLUMN     "claimScheduleId" UUID;

-- AlterTable
ALTER TABLE "payment_events" ADD COLUMN     "scheduleId" UUID;

-- AlterTable
ALTER TABLE "daily_closings" ADD COLUMN     "shiftSummary" JSONB;

-- AlterTable
ALTER TABLE "refund_requests" ADD COLUMN     "requestScheduleId" UUID,
ADD COLUMN     "reviewScheduleId" UUID;

-- AlterTable
ALTER TABLE "receipt_prints" ADD COLUMN     "scheduleId" UUID;

-- CreateTable
CREATE TABLE "cashier_shift_templates" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cashier_shift_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_window_schedules" (
    "id" UUID NOT NULL,
    "windowId" UUID NOT NULL,
    "cashierId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "templateId" UUID,
    "shiftName" TEXT NOT NULL,
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "endAt" TIMESTAMPTZ(3) NOT NULL,
    "position" "CashierPosition" NOT NULL DEFAULT 'PRIMARY',
    "status" "WindowShiftStatus" NOT NULL DEFAULT 'DRAFT',
    "duty" "CashierDuty" NOT NULL DEFAULT 'WAITING',
    "remark" TEXT NOT NULL DEFAULT '',
    "createdBy" UUID NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cash_window_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cashier_attendance" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "event" "CashierAttendanceEvent" NOT NULL,
    "requestId" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cashier_attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cashier_shift_requests" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "targetId" UUID,
    "applicantId" UUID NOT NULL,
    "replacementId" UUID,
    "reviewerId" UUID,
    "kind" "ShiftRequestKind" NOT NULL,
    "requestedStart" TIMESTAMPTZ(3),
    "requestedEnd" TIMESTAMPTZ(3),
    "reason" TEXT NOT NULL,
    "status" "ShiftRequestStatus" NOT NULL DEFAULT 'PENDING',
    "partnerConfirmedAt" TIMESTAMPTZ(3),
    "reviewedAt" TIMESTAMPTZ(3),
    "reviewNote" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cashier_shift_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cashier_handovers" (
    "id" UUID NOT NULL,
    "fromScheduleId" UUID NOT NULL,
    "toScheduleId" UUID,
    "status" "HandoverStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT NOT NULL DEFAULT '',
    "exceptionReason" TEXT,
    "reviewedBy" UUID,
    "confirmedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cashier_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cashier_shift_closings" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "received" INTEGER NOT NULL,
    "refunded" INTEGER NOT NULL,
    "net" INTEGER NOT NULL,
    "expectedCash" INTEGER NOT NULL,
    "actualCash" INTEGER NOT NULL,
    "difference" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cashier_shift_closings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cashier_shift_templates_name_key" ON "cashier_shift_templates"("name");

-- CreateIndex
CREATE INDEX "cash_window_schedules_windowId_status_startAt_idx" ON "cash_window_schedules"("windowId", "status", "startAt");

-- CreateIndex
CREATE INDEX "cash_window_schedules_cashierId_startAt_idx" ON "cash_window_schedules"("cashierId", "startAt");

-- CreateIndex
CREATE INDEX "cash_window_schedules_departmentId_startAt_idx" ON "cash_window_schedules"("departmentId", "startAt");

-- CreateIndex
CREATE INDEX "cash_window_schedules_templateId_idx" ON "cash_window_schedules"("templateId");

-- CreateIndex
CREATE INDEX "cashier_attendance_scheduleId_time_idx" ON "cashier_attendance"("scheduleId", "time");

-- CreateIndex
CREATE UNIQUE INDEX "cashier_attendance_scheduleId_requestId_key" ON "cashier_attendance"("scheduleId", "requestId");

-- CreateIndex
CREATE INDEX "cashier_shift_requests_applicantId_createdAt_idx" ON "cashier_shift_requests"("applicantId", "createdAt");

-- CreateIndex
CREATE INDEX "cashier_shift_requests_scheduleId_status_idx" ON "cashier_shift_requests"("scheduleId", "status");

-- CreateIndex
CREATE INDEX "cashier_shift_requests_status_createdAt_idx" ON "cashier_shift_requests"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "cashier_handovers_fromScheduleId_key" ON "cashier_handovers"("fromScheduleId");

-- CreateIndex
CREATE UNIQUE INDEX "cashier_handovers_toScheduleId_key" ON "cashier_handovers"("toScheduleId");

-- CreateIndex
CREATE INDEX "cashier_handovers_status_createdAt_idx" ON "cashier_handovers"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "cashier_shift_closings_scheduleId_key" ON "cashier_shift_closings"("scheduleId");

-- CreateIndex
CREATE INDEX "billing_orders_claimScheduleId_idx" ON "billing_orders"("claimScheduleId");

-- CreateIndex
CREATE INDEX "payment_events_scheduleId_idx" ON "payment_events"("scheduleId");

-- CreateIndex
CREATE INDEX "refund_requests_requestScheduleId_idx" ON "refund_requests"("requestScheduleId");

-- CreateIndex
CREATE INDEX "refund_requests_reviewScheduleId_idx" ON "refund_requests"("reviewScheduleId");

-- CreateIndex
CREATE INDEX "receipt_prints_scheduleId_idx" ON "receipt_prints"("scheduleId");

-- AddForeignKey
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_claimScheduleId_fkey" FOREIGN KEY ("claimScheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_requestScheduleId_fkey" FOREIGN KEY ("requestScheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_reviewScheduleId_fkey" FOREIGN KEY ("reviewScheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_prints" ADD CONSTRAINT "receipt_prints_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_window_schedules" ADD CONSTRAINT "cash_window_schedules_windowId_fkey" FOREIGN KEY ("windowId") REFERENCES "cashier_windows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_window_schedules" ADD CONSTRAINT "cash_window_schedules_cashierId_departmentId_fkey" FOREIGN KEY ("cashierId", "departmentId") REFERENCES "user_departments"("userId", "departmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_window_schedules" ADD CONSTRAINT "cash_window_schedules_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "cashier_shift_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_window_schedules" ADD CONSTRAINT "cash_window_schedules_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_attendance" ADD CONSTRAINT "cashier_attendance_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shift_requests" ADD CONSTRAINT "cashier_shift_requests_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shift_requests" ADD CONSTRAINT "cashier_shift_requests_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shift_requests" ADD CONSTRAINT "cashier_shift_requests_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shift_requests" ADD CONSTRAINT "cashier_shift_requests_replacementId_fkey" FOREIGN KEY ("replacementId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shift_requests" ADD CONSTRAINT "cashier_shift_requests_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_handovers" ADD CONSTRAINT "cashier_handovers_fromScheduleId_fkey" FOREIGN KEY ("fromScheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_handovers" ADD CONSTRAINT "cashier_handovers_toScheduleId_fkey" FOREIGN KEY ("toScheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_handovers" ADD CONSTRAINT "cashier_handovers_reviewedBy_fkey" FOREIGN KEY ("reviewedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shift_closings" ADD CONSTRAINT "cashier_shift_closings_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "cash_window_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE cashier_shift_templates ADD CONSTRAINT template_interval_valid
  CHECK ("startMinute" BETWEEN 0 AND 1439 AND "endMinute" BETWEEN 0 AND 1439
    AND "startMinute" <> "endMinute" AND version > 0 AND btrim(name) <> '');
ALTER TABLE cash_window_schedules
  ADD CONSTRAINT shift_interval_valid CHECK ("startAt" < "endAt" AND version > 0 AND btrim("shiftName") <> ''),
  ADD CONSTRAINT shift_duty_valid CHECK (
    (status IN ('DRAFT','PUBLISHED') AND duty='WAITING') OR
    (status='IN_PROGRESS' AND duty IN ('ON_DUTY','AWAY','HANDOVER')) OR
    (status='COMPLETED' AND duty='SIGNED_OUT') OR
    (status='CANCELLED' AND duty IN ('WAITING','ABSENT')) OR
    (status='EXCEPTION' AND duty IN ('WAITING','ABSENT','ON_DUTY','AWAY','HANDOVER'))
  ),
  ADD CONSTRAINT cashier_no_overlap EXCLUDE USING gist
    ("cashierId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
    WHERE (status <> 'CANCELLED'),
  ADD CONSTRAINT window_primary_no_overlap EXCLUDE USING gist
    ("windowId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
    WHERE (position = 'PRIMARY' AND status <> 'CANCELLED');

-- 排班只能关联该窗口已授权、整个班次任职有效的收费员。取消历史排班仍可执行。
CREATE FUNCTION check_cash_window_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.status IN ('COMPLETED','CANCELLED') OR
      (NEW.status <> OLD.status AND NOT (
        (OLD.status='DRAFT' AND NEW.status IN ('PUBLISHED','CANCELLED')) OR
        (OLD.status='PUBLISHED' AND NEW.status IN ('IN_PROGRESS','CANCELLED','EXCEPTION')) OR
        (OLD.status='IN_PROGRESS' AND NEW.status IN ('COMPLETED','EXCEPTION')) OR
        (OLD.status='EXCEPTION' AND NEW.status IN ('PUBLISHED','IN_PROGRESS','CANCELLED','COMPLETED'))
      )) THEN
      RAISE EXCEPTION '排班状态变更无效' USING ERRCODE='23514';
    END IF;
    IF OLD.status IN ('IN_PROGRESS','EXCEPTION') AND
      (NEW."cashierId", NEW."windowId", NEW."departmentId", NEW."startAt", NEW."endAt", NEW.position)
        IS DISTINCT FROM
      (OLD."cashierId", OLD."windowId", OLD."departmentId", OLD."startAt", OLD."endAt", OLD.position) THEN
      RAISE EXCEPTION '请保留已开始的排班归属' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.status IN ('DRAFT','PUBLISHED','IN_PROGRESS') AND NOT EXISTS (
    SELECT 1 FROM cashier_windows w
    JOIN departments d ON d.id=w."departmentId" AND d.active
    JOIN "_CashWindowToUser" a ON a."A"=w.id AND a."B"=NEW."cashierId"
    JOIN users u ON u.id=a."B" AND u.active AND u.role='CASHIER'
    JOIN user_departments m ON m."userId"=u.id AND m."departmentId"=d.id
    WHERE w.id=NEW."windowId" AND d.id=NEW."departmentId" AND w.active
      AND m.granted AND m.active AND m."validFrom" <= NEW."startAt"
      AND (m."validUntil" IS NULL OR m."validUntil" >= NEW."endAt")
  ) THEN
    RAISE EXCEPTION '收费窗口授权或科室任职无效' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_window_assignment BEFORE INSERT OR UPDATE ON cash_window_schedules
  FOR EACH ROW EXECUTE FUNCTION check_cash_window_assignment();

CREATE UNIQUE INDEX cashier_once_per_shift ON cashier_attendance ("scheduleId",event)
  WHERE event IN ('SIGN_IN','SIGN_OUT');
ALTER TABLE cashier_shift_requests ADD CONSTRAINT shift_request_valid CHECK (
  "applicantId" IS DISTINCT FROM "replacementId" AND "applicantId" IS DISTINCT FROM "reviewerId"
  AND "scheduleId" IS DISTINCT FROM "targetId"
  AND (("requestedStart" IS NULL AND "requestedEnd" IS NULL) OR
       ("requestedStart" IS NOT NULL AND "requestedEnd" IS NOT NULL AND "requestedStart" < "requestedEnd"))
  AND btrim(reason) <> '' AND version > 0
);
ALTER TABLE cashier_handovers ADD CONSTRAINT shift_handover_valid CHECK (
  "fromScheduleId" IS DISTINCT FROM "toScheduleId" AND version > 0
);
ALTER TABLE cashier_shift_closings ADD CONSTRAINT shift_amounts_valid CHECK (
  received >= 0 AND refunded >= 0 AND net = received - refunded
  AND difference = "actualCash" - "expectedCash"
);
GRANT SELECT, INSERT, UPDATE ON cashier_shift_templates, cash_window_schedules,
  cashier_shift_requests, cashier_handovers TO hos_app;
GRANT SELECT, INSERT ON cashier_attendance, cashier_shift_closings TO hos_app;
COMMIT;
