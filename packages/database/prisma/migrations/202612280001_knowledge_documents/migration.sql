BEGIN;
-- CreateTable
CREATE TABLE "knowledge_documents" (
    "id" UUID NOT NULL,
    "baseId" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "createdBy" UUID NOT NULL,
    "currentVersionId" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "knowledge_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_document_tags" (
    "baseId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "tagId" UUID NOT NULL,

    CONSTRAINT "knowledge_document_tags_pkey" PRIMARY KEY ("documentId","tagId")
);

-- CreateTable
CREATE TABLE "knowledge_document_versions" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "objectKey" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "extension" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "previewHash" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "publisher" TEXT NOT NULL DEFAULT '',
    "sourceVersion" TEXT NOT NULL DEFAULT '',
    "sourceDate" TIMESTAMPTZ(3),
    "reviewDueAt" TIMESTAMPTZ(3),
    "effectiveAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "audience" TEXT NOT NULL DEFAULT 'STAFF',
    "isLatest" BOOLEAN NOT NULL DEFAULT true,
    "processState" TEXT NOT NULL DEFAULT 'QUEUED',
    "reviewState" TEXT NOT NULL DEFAULT 'DRAFT',
    "activeGeneration" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMPTZ(3),
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_reads" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "userId" UUID,
    "patientId" UUID,
    "departmentId" UUID,
    "lastReadAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_reads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_documents_baseId_deletedAt_updatedAt_idx" ON "knowledge_documents"("baseId", "deletedAt", "updatedAt");

-- CreateIndex
CREATE INDEX "knowledge_documents_baseId_categoryId_idx" ON "knowledge_documents"("baseId", "categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_documents_baseId_id_key" ON "knowledge_documents"("baseId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_documents_id_currentVersionId_key" ON "knowledge_documents"("id", "currentVersionId");

-- CreateIndex
CREATE INDEX "knowledge_document_tags_baseId_tagId_idx" ON "knowledge_document_tags"("baseId", "tagId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_document_versions_objectKey_key" ON "knowledge_document_versions"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_document_versions_documentId_revision_key" ON "knowledge_document_versions"("documentId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_document_versions_documentId_id_key" ON "knowledge_document_versions"("documentId", "id");

-- CreateIndex
CREATE INDEX "knowledge_reads_userId_lastReadAt_idx" ON "knowledge_reads"("userId", "lastReadAt");

-- CreateIndex
CREATE INDEX "knowledge_reads_patientId_lastReadAt_idx" ON "knowledge_reads"("patientId", "lastReadAt");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_reads_userId_versionId_key" ON "knowledge_reads"("userId", "versionId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_reads_patientId_versionId_key" ON "knowledge_reads"("patientId", "versionId");

-- AddForeignKey
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_baseId_fkey" FOREIGN KEY ("baseId") REFERENCES "knowledge_bases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_baseId_categoryId_fkey" FOREIGN KEY ("baseId", "categoryId") REFERENCES "knowledge_categories"("baseId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_id_currentVersionId_fkey" FOREIGN KEY ("id", "currentVersionId") REFERENCES "knowledge_document_versions"("documentId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "knowledge_document_tags" ADD CONSTRAINT "knowledge_document_tags_baseId_documentId_fkey" FOREIGN KEY ("baseId", "documentId") REFERENCES "knowledge_documents"("baseId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "knowledge_document_tags" ADD CONSTRAINT "knowledge_document_tags_baseId_tagId_fkey" FOREIGN KEY ("baseId", "tagId") REFERENCES "knowledge_tags"("baseId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "knowledge_document_versions" ADD CONSTRAINT "knowledge_document_versions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "knowledge_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_document_versions" ADD CONSTRAINT "knowledge_document_versions_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reads" ADD CONSTRAINT "knowledge_reads_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "knowledge_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reads" ADD CONSTRAINT "knowledge_reads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reads" ADD CONSTRAINT "knowledge_reads_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient_accounts"("patientId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reads" ADD CONSTRAINT "knowledge_reads_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_title_valid
 CHECK (length(btrim(title)) BETWEEN 1 AND 120 AND version>0 AND ("deletedAt" IS NULL OR "currentVersionId" IS NULL));
ALTER TABLE knowledge_document_versions ADD CONSTRAINT knowledge_version_valid CHECK (
 revision>0 AND bytes BETWEEN 1 AND 20971520 AND sha256 ~ '^[a-f0-9]{64}$'
 AND "previewHash" ~ '^[a-f0-9]{64}$' AND extension IN ('txt','md','pdf','docx')
 AND audience IN ('STAFF','PATIENT') AND "activeGeneration">=0
 AND "processState" IN ('QUEUED','PARSING','INDEXING','READY','FAILED')
 AND "reviewState" IN ('DRAFT','IN_REVIEW','APPROVED','PUBLISHED','REJECTED','WITHDRAWN')
 AND ("expiresAt" IS NULL OR "effectiveAt" IS NULL OR "expiresAt">"effectiveAt"));
ALTER TABLE knowledge_reads ADD CONSTRAINT knowledge_read_actor
 CHECK (num_nonnulls("userId","patientId")=1 AND ("patientId" IS NULL OR "departmentId" IS NULL));
GRANT SELECT, INSERT ON knowledge_documents, knowledge_document_tags, knowledge_document_versions, knowledge_reads TO hos_app;
GRANT UPDATE (version,"currentVersionId","deletedAt","updatedAt") ON knowledge_documents TO hos_app;
CREATE INDEX "knowledge_document_versions_createdBy_sha256_idx" ON knowledge_document_versions ("createdBy",sha256);
CREATE UNIQUE INDEX knowledge_latest_revision ON knowledge_document_versions ("documentId") WHERE "isLatest";
GRANT UPDATE ("reviewState","isLatest") ON knowledge_document_versions TO hos_app;
GRANT UPDATE ("lastReadAt","departmentId") ON knowledge_reads TO hos_app;
COMMIT;
