ALTER TABLE "NotificationDelivery"
  ADD COLUMN "firstAttemptAt" TIMESTAMP(3),
  ADD COLUMN "recipientEmail" TEXT;

-- Do not replay ambiguous sends from before retry-window tracking.
UPDATE "NotificationDelivery"
SET "status" = 'FAILED', "lastError" = 'Legacy attempt requires provider reconciliation', "claimedAt" = NULL
WHERE "status" IN ('RETRY', 'SENDING') OR ("status" = 'PENDING' AND "attempts" > 0);
