import { DatabaseSync } from 'node:sqlite'

// SQLite 演示库使用触发器补齐 Prisma db push 不生成的时间区间和授权约束。
export function installWindowConstraints(file) {
  const db = new DatabaseSync(file)
  try {
    db.exec('BEGIN IMMEDIATE')
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS cashier_once_per_shift
      ON cashier_attendance(scheduleId,event) WHERE event IN ('SIGN_IN','SIGN_OUT')`)
    for (const op of ['INSERT', 'UPDATE']) {
      db.exec(`
        DROP TRIGGER IF EXISTS window_schedule_${op};
        CREATE TRIGGER window_schedule_${op} BEFORE ${op} ON cash_window_schedules BEGIN
          SELECT RAISE(ABORT,'班次时间无效') WHERE NEW.startAt >= NEW.endAt OR trim(NEW.shiftName)='' OR NEW.version < 1;
          SELECT RAISE(ABORT,'排班状态无效') WHERE NOT (
            (NEW.status IN ('DRAFT','PUBLISHED') AND NEW.duty='WAITING') OR
            (NEW.status='IN_PROGRESS' AND NEW.duty IN ('ON_DUTY','AWAY','HANDOVER')) OR
            (NEW.status='COMPLETED' AND NEW.duty='SIGNED_OUT') OR
            (NEW.status='CANCELLED' AND NEW.duty IN ('WAITING','ABSENT')) OR
            (NEW.status='EXCEPTION' AND NEW.duty IN ('WAITING','ABSENT','ON_DUTY','AWAY','HANDOVER')));
          SELECT RAISE(ABORT,'窗口授权或任职无效') WHERE NEW.status IN ('DRAFT','PUBLISHED','IN_PROGRESS')
            AND NOT EXISTS (
              SELECT 1 FROM cashier_windows w
              JOIN departments d ON d.id=w.departmentId AND d.active
              JOIN _CashWindowToUser a ON a.A=w.id AND a.B=NEW.cashierId
              JOIN users u ON u.id=a.B AND u.active AND u.role='CASHIER'
              JOIN user_departments m ON m.userId=u.id AND m.departmentId=d.id
              WHERE w.id=NEW.windowId AND d.id=NEW.departmentId AND w.active AND m.granted AND m.active
                AND (CASE WHEN typeof(m.validFrom)='text' THEN unixepoch(m.validFrom)*1000 ELSE m.validFrom END)<=NEW.startAt
                AND (m.validUntil IS NULL OR
                  (CASE WHEN typeof(m.validUntil)='text' THEN unixepoch(m.validUntil)*1000 ELSE m.validUntil END)>=NEW.endAt)
            );
          SELECT RAISE(ABORT,'收费员或窗口排班冲突') WHERE NEW.status<>'CANCELLED' AND EXISTS (
            SELECT 1 FROM cash_window_schedules s WHERE s.id<>NEW.id AND s.status<>'CANCELLED'
              AND s.startAt<NEW.endAt AND s.endAt>NEW.startAt
              AND (s.cashierId=NEW.cashierId OR
                (s.windowId=NEW.windowId AND s.position='PRIMARY' AND NEW.position='PRIMARY'))
          );
        END;
        DROP TRIGGER IF EXISTS window_template_${op};
        CREATE TRIGGER window_template_${op} BEFORE ${op} ON cashier_shift_templates BEGIN
          SELECT RAISE(ABORT,'班次模板无效') WHERE NEW.startMinute NOT BETWEEN 0 AND 1439
            OR NEW.endMinute NOT BETWEEN 0 AND 1439 OR NEW.startMinute=NEW.endMinute OR trim(NEW.name)='' OR NEW.version<1;
        END;
      `)
    }
    db.exec(`
      DROP TRIGGER IF EXISTS window_shift_transition;
      CREATE TRIGGER window_shift_transition BEFORE UPDATE ON cash_window_schedules BEGIN
        SELECT RAISE(ABORT,'排班状态变更无效') WHERE OLD.status IN ('COMPLETED','CANCELLED') OR
          (OLD.status<>NEW.status AND NOT (
            (OLD.status='DRAFT' AND NEW.status IN ('PUBLISHED','CANCELLED')) OR
            (OLD.status='PUBLISHED' AND NEW.status IN ('IN_PROGRESS','CANCELLED','EXCEPTION')) OR
            (OLD.status='IN_PROGRESS' AND NEW.status IN ('COMPLETED','EXCEPTION')) OR
            (OLD.status='EXCEPTION' AND NEW.status IN ('PUBLISHED','IN_PROGRESS','CANCELLED','COMPLETED'))
          ));
        SELECT RAISE(ABORT,'请保留已开始的排班归属') WHERE OLD.status IN ('IN_PROGRESS','EXCEPTION')
          AND (NEW.cashierId<>OLD.cashierId OR NEW.windowId<>OLD.windowId OR NEW.departmentId<>OLD.departmentId
            OR NEW.startAt<>OLD.startAt OR NEW.endAt<>OLD.endAt OR NEW.position<>OLD.position);
      END;
      CREATE TRIGGER IF NOT EXISTS validate_shift_closing BEFORE INSERT ON cashier_shift_closings BEGIN
        SELECT RAISE(ABORT,'班结账目不一致') WHERE NEW.received<0 OR NEW.refunded<0 OR
          NEW.net<>NEW.received-NEW.refunded OR NEW.difference<>NEW.actualCash-NEW.expectedCash;
      END;
      COMMIT;
    `)
  } finally {
    db.close()
  }
}
