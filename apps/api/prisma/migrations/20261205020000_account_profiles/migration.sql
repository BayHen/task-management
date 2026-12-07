ALTER TABLE "User" ADD COLUMN "profile" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "preferences" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "avatarKey" UUID;
CREATE TABLE "AvatarAsset" (
  "id" UUID PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AvatarAsset_createdAt_idx" ON "AvatarAsset"("createdAt");
CREATE TABLE "UserRecentWork" (
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "resourceId" UUID NOT NULL,
  "kind" VARCHAR(10) NOT NULL,
  "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("userId", "workspaceId", "resourceId")
);
CREATE INDEX "UserRecentWork_userId_workspaceId_viewedAt_idx" ON "UserRecentWork"("userId", "workspaceId", "viewedAt");
