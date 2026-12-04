ALTER TABLE "Membership" ADD COLUMN "capacityMinutesPerWeek" INTEGER;
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_capacity_minutes_check"
  CHECK ("capacityMinutesPerWeek" IS NULL OR "capacityMinutesPerWeek" BETWEEN 0 AND 10080);
