-- AlterTable
ALTER TABLE "knowledge_tasks" ADD COLUMN     "cycle" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "indexVersionId" UUID,
ADD COLUMN     "mode" TEXT;

-- CreateTable
CREATE TABLE "knowledge_model_configs" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'EMBEDDING',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "secretRef" TEXT,
    "outboundPolicy" TEXT NOT NULL DEFAULT 'DENY',
    "baseIds" JSONB NOT NULL DEFAULT '[]',
    "budget" INTEGER NOT NULL DEFAULT 500,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "knowledge_model_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_chunks" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "generation" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "heading" TEXT NOT NULL,
    "pageNo" INTEGER,
    "startOffset" INTEGER NOT NULL,
    "endOffset" INTEGER NOT NULL,
    "tableHeader" TEXT,
    "text" TEXT NOT NULL,
    "keywords" TEXT NOT NULL,
      "language" TEXT NOT NULL DEFAULT 'zh-CN',
    "checksum" TEXT NOT NULL,

    CONSTRAINT "knowledge_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_embeddings" (
    "chunkId" UUID NOT NULL,
    "modelRevision" UUID NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "embedding" vector,

    CONSTRAINT "knowledge_embeddings_pkey" PRIMARY KEY ("chunkId","modelRevision")
);

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_model_configs_hospitalId_purpose_provider_model_r_key" ON "knowledge_model_configs"("hospitalId", "purpose", "provider", "model", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_model_configs_id_dimensions_key" ON "knowledge_model_configs"("id", "dimensions");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_chunks_versionId_generation_ordinal_key" ON "knowledge_chunks"("versionId", "generation", "ordinal");

-- CreateIndex
CREATE INDEX "knowledge_embeddings_modelRevision_dimensions_idx" ON "knowledge_embeddings"("modelRevision", "dimensions");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_tasks_indexVersionId_generation_key" ON "knowledge_tasks"("indexVersionId", "generation");

-- AddForeignKey
ALTER TABLE "knowledge_tasks" ADD CONSTRAINT "knowledge_tasks_indexVersionId_fkey" FOREIGN KEY ("indexVersionId") REFERENCES "knowledge_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_model_configs" ADD CONSTRAINT "knowledge_model_configs_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "knowledge_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_embeddings" ADD CONSTRAINT "knowledge_embeddings_chunkId_fkey" FOREIGN KEY ("chunkId") REFERENCES "knowledge_chunks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_embeddings" ADD CONSTRAINT "knowledge_embeddings_modelRevision_dimensions_fkey" FOREIGN KEY ("modelRevision", "dimensions") REFERENCES "knowledge_model_configs"("id", "dimensions") ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE ON knowledge_model_configs, knowledge_chunks, knowledge_embeddings TO hos_app;
GRANT UPDATE ("processState", "activeGeneration") ON knowledge_document_versions TO hos_app;
GRANT SELECT, INSERT, UPDATE ON knowledge_tasks TO hos_app;
