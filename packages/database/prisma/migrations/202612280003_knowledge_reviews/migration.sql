-- CreateTable
CREATE TABLE "knowledge_reviews" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "reviewerId" UUID NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "audience" TEXT NOT NULL DEFAULT 'STAFF',
    "contentDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_reviewer_grants" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "departmentId" UUID,
    "userId" UUID NOT NULL,
    "specialty" TEXT NOT NULL,
    "approvedBy" UUID NOT NULL,
    "validFrom" TIMESTAMPTZ(3) NOT NULL,
    "validUntil" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_reviewer_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_reviews_versionId_createdAt_idx" ON "knowledge_reviews"("versionId", "createdAt");

-- CreateIndex
CREATE INDEX "knowledge_reviews_reviewerId_createdAt_idx" ON "knowledge_reviews"("reviewerId", "createdAt");

-- CreateIndex
CREATE INDEX "knowledge_reviewer_grants_hospitalId_userId_revokedAt_valid_idx" ON "knowledge_reviewer_grants"("hospitalId", "userId", "revokedAt", "validUntil");

-- AddForeignKey
ALTER TABLE "knowledge_reviews" ADD CONSTRAINT "knowledge_reviews_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "knowledge_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reviews" ADD CONSTRAINT "knowledge_reviews_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reviewer_grants" ADD CONSTRAINT "knowledge_reviewer_grants_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reviewer_grants" ADD CONSTRAINT "knowledge_reviewer_grants_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reviewer_grants" ADD CONSTRAINT "knowledge_reviewer_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_reviewer_grants" ADD CONSTRAINT "knowledge_reviewer_grants_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT SELECT, INSERT ON knowledge_reviews TO hos_app;
GRANT SELECT, INSERT, UPDATE ON knowledge_reviewer_grants TO hos_app;
