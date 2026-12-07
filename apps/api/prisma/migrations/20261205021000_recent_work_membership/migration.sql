ALTER TABLE "UserRecentWork" ADD CONSTRAINT "UserRecentWork_userId_workspaceId_fkey"
  FOREIGN KEY ("userId", "workspaceId") REFERENCES "Membership"("userId", "workspaceId")
  ON DELETE CASCADE ON UPDATE CASCADE;
