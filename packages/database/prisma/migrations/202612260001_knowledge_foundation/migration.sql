BEGIN;

-- 可选扩展通过独立的管理员步骤安装，普通 PostgreSQL 和既有卷也可迁移。
-- CreateEnum
CREATE TYPE "KnowledgeType" AS ENUM ('HOSPITAL', 'DEPARTMENT', 'MEDICAL', 'NURSING', 'BILLING', 'PATIENT_SERVICE');

-- CreateEnum
CREATE TYPE "KnowledgeAction" AS ENUM ('MANAGE', 'GRANT', 'READ', 'DOWNLOAD', 'CONTRIBUTE', 'REVIEW', 'PUBLISH', 'ASK', 'STATS');

-- CreateEnum
CREATE TYPE "KnowledgeSubject" AS ENUM ('STAFF', 'PATIENT');

-- CreateEnum
CREATE TYPE "KnowledgeEffect" AS ENUM ('ALLOW', 'DENY');

-- CreateEnum
CREATE TYPE "KnowledgeTaskStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "knowledge_bases" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "departmentId" UUID,
    "type" "KnowledgeType" NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "cover" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "accessVersion" INTEGER NOT NULL DEFAULT 1,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "knowledge_bases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_permissions" (
    "id" UUID NOT NULL,
    "baseId" UUID NOT NULL,
    "subjectType" "KnowledgeSubject" NOT NULL,
    "roleCode" "RoleCode",
    "departmentId" UUID,
    "action" "KnowledgeAction" NOT NULL,
    "effect" "KnowledgeEffect" NOT NULL,

    CONSTRAINT "knowledge_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_categories" (
    "id" UUID NOT NULL,
    "baseId" UUID NOT NULL,
    "parentId" UUID,
    "name" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "knowledge_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_tags" (
    "id" UUID NOT NULL,
    "baseId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,

    CONSTRAINT "knowledge_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_base_tags" (
    "baseId" UUID NOT NULL,
    "tagId" UUID NOT NULL,

    CONSTRAINT "knowledge_base_tags_pkey" PRIMARY KEY ("baseId","tagId")
);

-- CreateTable
CREATE TABLE "knowledge_tasks" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" UUID NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "dedupeKey" TEXT NOT NULL,
    "status" "KnowledgeTaskStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "progress" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "nextRunAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "knowledge_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_bases_hospitalId_active_type_idx" ON "knowledge_bases"("hospitalId", "active", "type");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_bases_hospitalId_departmentId_normalizedName_key" ON "knowledge_bases"("hospitalId", "departmentId", "normalizedName");

-- CreateIndex
CREATE INDEX "knowledge_permissions_baseId_subjectType_roleCode_idx" ON "knowledge_permissions"("baseId", "subjectType", "roleCode");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_categories_baseId_id_key" ON "knowledge_categories"("baseId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_categories_baseId_parentId_name_key" ON "knowledge_categories"("baseId", "parentId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_tags_baseId_normalizedName_key" ON "knowledge_tags"("baseId", "normalizedName");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_tags_baseId_id_key" ON "knowledge_tags"("baseId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_tasks_dedupeKey_key" ON "knowledge_tasks"("dedupeKey");

-- CreateIndex
CREATE INDEX "knowledge_tasks_status_nextRunAt_idx" ON "knowledge_tasks"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "knowledge_tasks_status_leaseUntil_idx" ON "knowledge_tasks"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "knowledge_tasks_hospitalId_targetId_idx" ON "knowledge_tasks"("hospitalId", "targetId");

-- AddForeignKey
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_permissions" ADD CONSTRAINT "knowledge_permissions_baseId_fkey" FOREIGN KEY ("baseId") REFERENCES "knowledge_bases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_permissions" ADD CONSTRAINT "knowledge_permissions_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_categories" ADD CONSTRAINT "knowledge_categories_baseId_fkey" FOREIGN KEY ("baseId") REFERENCES "knowledge_bases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_categories" ADD CONSTRAINT "knowledge_categories_baseId_parentId_fkey" FOREIGN KEY ("baseId", "parentId") REFERENCES "knowledge_categories"("baseId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "knowledge_tags" ADD CONSTRAINT "knowledge_tags_baseId_fkey" FOREIGN KEY ("baseId") REFERENCES "knowledge_bases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_base_tags" ADD CONSTRAINT "knowledge_base_tags_baseId_tagId_fkey" FOREIGN KEY ("baseId", "tagId") REFERENCES "knowledge_tags"("baseId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_tasks" ADD CONSTRAINT "knowledge_tasks_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX knowledge_hospital_name ON knowledge_bases ("hospitalId","normalizedName")
  WHERE "departmentId" IS NULL;
CREATE UNIQUE INDEX knowledge_root_category ON knowledge_categories ("baseId",name)
  WHERE "parentId" IS NULL;
CREATE UNIQUE INDEX knowledge_rule_scope ON knowledge_permissions
  ("baseId","subjectType","roleCode","departmentId",action) NULLS NOT DISTINCT;

ALTER TABLE knowledge_bases ADD CONSTRAINT knowledge_base_valid CHECK (
  length(btrim(name)) BETWEEN 1 AND 50 AND length(description) <= 300 AND btrim("normalizedName") <> ''
  AND version > 0 AND "accessVersion" > 0
  AND (type <> 'DEPARTMENT' OR "departmentId" IS NOT NULL)
  AND (type <> 'PATIENT_SERVICE' OR "departmentId" IS NULL)
);
ALTER TABLE knowledge_permissions ADD CONSTRAINT knowledge_subject_valid CHECK (
  ("subjectType" = 'STAFF' AND "roleCode" IS NOT NULL) OR
  ("subjectType" = 'PATIENT' AND "roleCode" IS NULL AND "departmentId" IS NULL
   AND action IN ('READ','DOWNLOAD','ASK'))
);
ALTER TABLE knowledge_categories ADD CONSTRAINT knowledge_category_valid
  CHECK ("parentId" IS DISTINCT FROM id AND btrim(name) <> '' AND version > 0);
ALTER TABLE knowledge_tasks ADD CONSTRAINT knowledge_task_valid CHECK (
  progress BETWEEN 0 AND 100 AND attempts >= 0 AND generation > 0 AND
  (status = 'RUNNING') = ("leaseUntil" IS NOT NULL)
);

-- 归属和受众模板不可就地扩大。新范围须另建库，文档重新审核。
CREATE FUNCTION check_knowledge_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h uuid; d uuid; t "KnowledgeType";
BEGIN
  IF TG_TABLE_NAME = 'knowledge_bases' THEN
    IF TG_OP = 'UPDATE' AND (NEW."hospitalId",NEW."departmentId",NEW.type)
        IS DISTINCT FROM (OLD."hospitalId",OLD."departmentId",OLD.type) THEN
      RAISE EXCEPTION '知识库归属和模板不可变更' USING ERRCODE = '23514';
    END IF;
    h := NEW."hospitalId";
  ELSE
    SELECT "hospitalId","departmentId",type INTO STRICT h,d,t FROM knowledge_bases WHERE id=NEW."baseId";
    IF (NEW."subjectType"='PATIENT' AND t <> 'PATIENT_SERVICE')
       OR (d IS NOT NULL AND NEW."departmentId" IS DISTINCT FROM d) THEN
      RAISE EXCEPTION '知识库授权范围不符' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."departmentId" IS NOT NULL AND NOT EXISTS
      (SELECT FROM departments WHERE id=NEW."departmentId" AND "hospitalId"=h) THEN
    RAISE EXCEPTION '禁止跨院配置知识库' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER knowledge_base_scope BEFORE INSERT OR UPDATE ON knowledge_bases
  FOR EACH ROW EXECUTE FUNCTION check_knowledge_scope();
CREATE TRIGGER knowledge_permission_scope BEFORE INSERT OR UPDATE ON knowledge_permissions
  FOR EACH ROW EXECUTE FUNCTION check_knowledge_scope();

GRANT SELECT, INSERT, UPDATE ON knowledge_bases, knowledge_tasks TO hos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_permissions, knowledge_categories,
  knowledge_tags, knowledge_base_tags TO hos_app;
COMMIT;
