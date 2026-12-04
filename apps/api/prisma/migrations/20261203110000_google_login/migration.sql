ALTER TABLE "User" ALTER COLUMN "passwordHash" DROP NOT NULL;
ALTER TABLE "User" ADD COLUMN "googleSubject" VARCHAR(255);
CREATE UNIQUE INDEX "User_googleSubject_key" ON "User"("googleSubject");
CREATE TABLE "GoogleLoginChallenge" (
  "tokenHash" CHAR(64) NOT NULL PRIMARY KEY,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "GoogleLoginChallenge_expiresAt_idx" ON "GoogleLoginChallenge"("expiresAt");
