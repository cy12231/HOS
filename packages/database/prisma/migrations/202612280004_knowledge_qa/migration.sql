-- CreateTable
CREATE TABLE "knowledge_conversations" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "userId" UUID,
    "patientId" UUID,
    "baseIds" JSONB NOT NULL DEFAULT '[]',
    "title" TEXT NOT NULL DEFAULT '新会话',
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "knowledge_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_messages" (
    "id" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'COMPLETED',
    "body" TEXT NOT NULL,
    "modelRevisionId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "knowledge_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_citations" (
    "id" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "chunkId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "generation" INTEGER NOT NULL,
    "locator" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "excerpt" TEXT NOT NULL,
    CONSTRAINT "knowledge_citations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_conversations_hospitalId_userId_deletedAt_updatedAt_idx" ON "knowledge_conversations"("hospitalId", "userId", "deletedAt", "updatedAt");
CREATE INDEX "knowledge_conversations_hospitalId_patientId_deletedAt_updatedAt_idx" ON "knowledge_conversations"("hospitalId", "patientId", "deletedAt", "updatedAt");
CREATE UNIQUE INDEX "knowledge_messages_requestId_key" ON "knowledge_messages"("requestId");
CREATE INDEX "knowledge_messages_conversationId_createdAt_idx" ON "knowledge_messages"("conversationId", "createdAt");
CREATE INDEX "knowledge_messages_state_createdAt_idx" ON "knowledge_messages"("state", "createdAt");
CREATE UNIQUE INDEX "knowledge_citations_messageId_rank_key" ON "knowledge_citations"("messageId", "rank");
CREATE INDEX "knowledge_citations_chunkId_idx" ON "knowledge_citations"("chunkId");
CREATE INDEX "knowledge_citations_versionId_generation_idx" ON "knowledge_citations"("versionId", "generation");

-- AddForeignKey
ALTER TABLE "knowledge_conversations" ADD CONSTRAINT "knowledge_conversations_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_conversations" ADD CONSTRAINT "knowledge_conversations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_conversations" ADD CONSTRAINT "knowledge_conversations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient_accounts"("patientId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_messages" ADD CONSTRAINT "knowledge_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "knowledge_conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_messages" ADD CONSTRAINT "knowledge_messages_modelRevisionId_fkey" FOREIGN KEY ("modelRevisionId") REFERENCES "knowledge_model_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_citations" ADD CONSTRAINT "knowledge_citations_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "knowledge_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "knowledge_citations" ADD CONSTRAINT "knowledge_citations_chunkId_fkey" FOREIGN KEY ("chunkId") REFERENCES "knowledge_chunks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_citations" ADD CONSTRAINT "knowledge_citations_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "knowledge_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE ON knowledge_conversations, knowledge_messages, knowledge_citations TO hos_app;
