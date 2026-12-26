BEGIN;
-- 旧窗口保留主键、人员和流水关联，仅为空编号生成可修改的唯一编号。
UPDATE "cashier_windows" SET code = 'CK-' || upper(substr(replace(id::text, '-', ''), 1, 12))
WHERE code IS NULL;
CREATE UNIQUE INDEX "cashier_windows_code_key" ON "cashier_windows"("code");
COMMIT;
