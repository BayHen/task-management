CREATE TABLE "StorageCleanup" (
    "storageKey" TEXT NOT NULL,
    "workspaceId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StorageCleanup_pkey" PRIMARY KEY ("storageKey")
);

CREATE INDEX "StorageCleanup_createdAt_idx" ON "StorageCleanup"("createdAt");
