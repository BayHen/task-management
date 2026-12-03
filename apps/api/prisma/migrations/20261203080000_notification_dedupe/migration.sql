ALTER TABLE "NotificationOutbox" ADD COLUMN "dedupeKey" VARCHAR(160);
CREATE UNIQUE INDEX "NotificationOutbox_dedupeKey_key" ON "NotificationOutbox"("dedupeKey");
