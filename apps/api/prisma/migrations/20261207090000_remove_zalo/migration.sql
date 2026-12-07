BEGIN;

-- Preserve enabled preferences until their deletion has been explicitly authorized.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "NotificationPreference" WHERE "zalo" = true) THEN
    RAISE EXCEPTION 'Enabled Zalo preferences require review before removal';
  END IF;
END $$;

-- Retain delivery history while preventing obsolete pending deliveries from retrying.
UPDATE "NotificationDelivery"
SET "status" = 'CANCELLED', "claimedAt" = NULL,
    "lastError" = 'Provider removed'
WHERE upper("provider") = 'ZALO' AND "status" IN ('PENDING', 'RETRY', 'SENDING');

ALTER TABLE "NotificationPreference" DROP COLUMN "zalo";

COMMIT;
