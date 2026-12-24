ALTER TABLE "GuestVisit" RENAME COLUMN "durationHours" TO "durationDays";
UPDATE "GuestVisit" SET "durationDays" = GREATEST(1, CEIL("durationDays"::numeric / 24)::integer);
