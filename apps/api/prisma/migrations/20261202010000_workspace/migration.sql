-- Preserve existing memberships while adopting the product role vocabulary.
ALTER TYPE "WorkspaceRole" RENAME VALUE 'ADMIN' TO 'MANAGER';
ALTER TABLE "Workspace" ADD COLUMN "description" TEXT NOT NULL DEFAULT '';
CREATE TABLE "Invitation" (
 "id" UUID NOT NULL, "workspaceId" UUID NOT NULL, "email" TEXT NOT NULL,
 "role" "WorkspaceRole" NOT NULL, "tokenHash" TEXT NOT NULL,
 "createdBy" UUID NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
 "acceptedAt" TIMESTAMP(3), "revokedAt" TIMESTAMP(3),
 "deliveryStatus" TEXT NOT NULL DEFAULT 'PENDING', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "Invitation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 CONSTRAINT "Invitation_no_owner" CHECK ("role" <> 'OWNER')
);
CREATE UNIQUE INDEX "Invitation_tokenHash_key" ON "Invitation"("tokenHash");
CREATE INDEX "Invitation_workspaceId_email_idx" ON "Invitation"("workspaceId", "email");

CREATE UNIQUE INDEX "Membership_one_owner" ON "Membership" ("workspaceId") WHERE role = 'OWNER';
