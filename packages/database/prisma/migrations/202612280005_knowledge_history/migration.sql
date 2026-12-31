-- CreateTable
CREATE TABLE "knowledge_favorites" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "userId" UUID,
    "patientId" UUID,
    "targetType" TEXT NOT NULL,
    "messageId" UUID,
    "documentId" UUID,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "knowledge_favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_feedback" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "userId" UUID,
    "patientId" UUID,
    "messageId" UUID NOT NULL,
    "rating" TEXT NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "knowledge_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_favorites_hospitalId_userId_createdAt_idx" ON "knowledge_favorites"("hospitalId", "userId", "createdAt");
CREATE INDEX "knowledge_favorites_hospitalId_patientId_createdAt_idx" ON "knowledge_favorites"("hospitalId", "patientId", "createdAt");
CREATE INDEX "knowledge_favorites_messageId_idx" ON "knowledge_favorites"("messageId");
CREATE INDEX "knowledge_favorites_documentId_idx" ON "knowledge_favorites"("documentId");
CREATE INDEX "knowledge_feedback_hospitalId_userId_createdAt_idx" ON "knowledge_feedback"("hospitalId", "userId", "createdAt");
CREATE INDEX "knowledge_feedback_hospitalId_patientId_createdAt_idx" ON "knowledge_feedback"("hospitalId", "patientId", "createdAt");
CREATE UNIQUE INDEX "knowledge_feedback_messageId_userId_key" ON "knowledge_feedback"("messageId", "userId");
CREATE UNIQUE INDEX "knowledge_feedback_messageId_patientId_key" ON "knowledge_feedback"("messageId", "patientId");

-- AddForeignKey
ALTER TABLE "knowledge_favorites" ADD CONSTRAINT "knowledge_favorites_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_favorites" ADD CONSTRAINT "knowledge_favorites_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_favorites" ADD CONSTRAINT "knowledge_favorites_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient_accounts"("patientId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_favorites" ADD CONSTRAINT "knowledge_favorites_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "knowledge_messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_favorites" ADD CONSTRAINT "knowledge_favorites_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "knowledge_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_feedback" ADD CONSTRAINT "knowledge_feedback_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_feedback" ADD CONSTRAINT "knowledge_feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_feedback" ADD CONSTRAINT "knowledge_feedback_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient_accounts"("patientId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "knowledge_feedback" ADD CONSTRAINT "knowledge_feedback_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "knowledge_messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE ON knowledge_favorites, knowledge_feedback TO hos_app;
