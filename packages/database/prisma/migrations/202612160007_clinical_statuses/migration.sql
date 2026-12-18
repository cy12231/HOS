BEGIN;
ALTER TABLE clinical_entries DROP CONSTRAINT clinical_entries_check, ADD CONSTRAINT clinical_entries_check CHECK (version > 0 AND (
  (kind = 'ORDER' AND status IN ('待执行','已停止','已执行','执行异常')) OR
  (kind = 'TASK' AND status IN ('待执行','进行中','已完成') AND "assigneeId" IS NOT NULL) OR
  (kind = 'PRESCRIPTION' AND status IN ('已开具','已作废','已取药')) OR
  (kind = 'EXAM' AND status IN ('已申请','已撤销','检查中','报告待出','已出报告')) OR
  (kind = 'HANDOVER' AND status = '已交接' AND "assigneeId" IS NOT NULL) OR
  (kind IN ('VITAL','NURSING','STATUS','INCIDENT') AND status = '已记录')
));
COMMIT;
