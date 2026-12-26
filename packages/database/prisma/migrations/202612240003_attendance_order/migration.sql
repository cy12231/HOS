BEGIN;
-- 保留原始打卡时间和历史记录。排班版本与新考勤事件在同一事务内写入。
ALTER TABLE "cashier_attendance" ADD COLUMN "scheduleVersion" INTEGER
  CHECK ("scheduleVersion" IS NULL OR "scheduleVersion" > 0);
CREATE UNIQUE INDEX "cashier_attendance_scheduleId_scheduleVersion_key"
  ON "cashier_attendance" ("scheduleId", "scheduleVersion");
COMMIT;
