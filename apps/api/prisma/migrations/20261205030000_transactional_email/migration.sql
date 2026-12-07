ALTER TABLE "NotificationDelivery" ADD COLUMN "deliveryStatus" VARCHAR(20);
UPDATE "NotificationDelivery" SET status='ACCEPTED' WHERE provider='EMAIL' AND status='DELIVERED';
CREATE TABLE "EmailOutbox" (
 "id" UUID PRIMARY KEY, "key" VARCHAR(256) NOT NULL UNIQUE,
 "userId" UUID REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
 "resetId" UUID REFERENCES "PasswordResetToken"(id) ON DELETE CASCADE ON UPDATE CASCADE,
 "invitationId" UUID REFERENCES "Invitation"(id) ON DELETE CASCADE ON UPDATE CASCADE,
 "payload" TEXT, "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING', "deliveryStatus" VARCHAR(20),
 "attempts" INTEGER NOT NULL DEFAULT 0, "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "claimedAt" TIMESTAMP(3), "firstAttemptAt" TIMESTAMP(3), "expiresAt" TIMESTAMP(3) NOT NULL,
 "providerId" VARCHAR(120) UNIQUE, "lastError" VARCHAR(100), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EmailOutbox_status_nextAttemptAt_idx" ON "EmailOutbox"("status", "nextAttemptAt");
CREATE INDEX "EmailOutbox_invitationId_idx" ON "EmailOutbox"("invitationId");
CREATE TABLE "EmailWebhookEvent" (
 "id" VARCHAR(200) PRIMARY KEY, "providerId" VARCHAR(120) NOT NULL, "type" VARCHAR(40) NOT NULL,
 "occurredAt" TIMESTAMP(3) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EmailWebhookEvent_providerId_occurredAt_idx" ON "EmailWebhookEvent"("providerId", "occurredAt");
