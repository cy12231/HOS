import { DatabaseSync } from 'node:sqlite'

// db push 不生成范围索引或跨表检查。仅给演示库和隔离测试库补齐。
export function installKnowledgeConstraints(file) {
  const db = new DatabaseSync(file)
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE UNIQUE INDEX IF NOT EXISTS knowledge_latest_revision
        ON knowledge_document_versions(documentId) WHERE isLatest;
      CREATE UNIQUE INDEX IF NOT EXISTS knowledge_hospital_name
        ON knowledge_bases(hospitalId,normalizedName) WHERE departmentId IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS knowledge_root_category
        ON knowledge_categories(baseId,name) WHERE parentId IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS knowledge_rule_scope
        ON knowledge_permissions(baseId,subjectType,ifnull(roleCode,''),ifnull(departmentId,''),action);
      CREATE TRIGGER IF NOT EXISTS knowledge_immutable BEFORE UPDATE ON knowledge_bases BEGIN
        SELECT RAISE(ABORT,'知识库归属和模板不可变更') WHERE
          NEW.hospitalId IS NOT OLD.hospitalId OR NEW.departmentId IS NOT OLD.departmentId OR NEW.type IS NOT OLD.type;
      END;`)
    for (const op of ['INSERT', 'UPDATE']) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS knowledge_read_${op} BEFORE ${op} ON knowledge_reads BEGIN
          SELECT RAISE(ABORT,'阅读主体无效') WHERE (NEW.patientId IS NULL)=(NEW.userId IS NULL)
            OR (NEW.patientId IS NOT NULL AND NEW.departmentId IS NOT NULL);
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_document_${op} BEFORE ${op} ON knowledge_documents BEGIN
          SELECT RAISE(ABORT,'文档状态无效') WHERE length(trim(NEW.title)) NOT BETWEEN 1 AND 120
            OR (NEW.deletedAt IS NOT NULL AND NEW.currentVersionId IS NOT NULL) OR NEW.version < 1;
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_base_${op} BEFORE ${op} ON knowledge_bases BEGIN
          SELECT RAISE(ABORT,'知识库信息无效') WHERE length(trim(NEW.name)) NOT BETWEEN 1 AND 50
            OR length(NEW.description)>300 OR trim(NEW.normalizedName)='' OR NEW.version<1 OR NEW.accessVersion<1
            OR (NEW.type='DEPARTMENT' AND NEW.departmentId IS NULL)
            OR (NEW.type='PATIENT_SERVICE' AND NEW.departmentId IS NOT NULL);
          SELECT RAISE(ABORT,'禁止跨院配置知识库') WHERE NEW.departmentId IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM departments WHERE id=NEW.departmentId AND hospitalId=NEW.hospitalId);
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_rule_${op} BEFORE ${op} ON knowledge_permissions BEGIN
          SELECT RAISE(ABORT,'知识库授权范围不符') WHERE NOT EXISTS (
            SELECT 1 FROM knowledge_bases b WHERE b.id=NEW.baseId AND (
              (NEW.subjectType='PATIENT' AND b.type='PATIENT_SERVICE' AND NEW.roleCode IS NULL
               AND NEW.departmentId IS NULL AND NEW.action IN ('READ','DOWNLOAD','ASK')) OR
              (NEW.subjectType='STAFF' AND NEW.roleCode IS NOT NULL
               AND (b.departmentId IS NULL OR NEW.departmentId=b.departmentId)
               AND (NEW.departmentId IS NULL OR EXISTS (
                 SELECT 1 FROM departments WHERE id=NEW.departmentId AND hospitalId=b.hospitalId)))));
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_category_${op} BEFORE ${op} ON knowledge_categories BEGIN
          SELECT RAISE(ABORT,'分类无效') WHERE NEW.parentId=NEW.id OR trim(NEW.name)='' OR NEW.version<1;
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_task_${op} BEFORE ${op} ON knowledge_tasks BEGIN
          SELECT RAISE(ABORT,'任务状态无效') WHERE NEW.progress NOT BETWEEN 0 AND 100 OR NEW.attempts<0
            OR NEW.generation<1 OR (NEW.status='RUNNING')<>(NEW.leaseUntil IS NOT NULL);
        END;
      `)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
