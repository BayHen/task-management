ALTER TABLE "AvatarAsset" DROP CONSTRAINT "AvatarAsset_userId_fkey";
ALTER TABLE "AvatarAsset" ADD CONSTRAINT "AvatarAsset_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserRecentWork" DROP CONSTRAINT "UserRecentWork_userId_fkey";
ALTER TABLE "UserRecentWork" ADD CONSTRAINT "UserRecentWork_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
