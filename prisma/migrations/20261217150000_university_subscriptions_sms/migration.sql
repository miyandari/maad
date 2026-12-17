CREATE TYPE "UniversitySubscriptionStatus" AS ENUM ('TRIAL', 'FULL', 'DISABLED');

ALTER TABLE "University"
  ADD COLUMN "subscriptionStatus" "UniversitySubscriptionStatus" NOT NULL DEFAULT 'FULL',
  ADD COLUMN "trialStartedAt" TIMESTAMP(3),
  ADD COLUMN "trialEndsAt" TIMESTAMP(3),
  ADD COLUMN "upgradedAt" TIMESTAMP(3);

ALTER TABLE "SmsGatewaySetting"
  ADD COLUMN "universityId" TEXT;

CREATE UNIQUE INDEX "SmsGatewaySetting_universityId_key"
  ON "SmsGatewaySetting"("universityId");

ALTER TABLE "SmsGatewaySetting"
  ADD CONSTRAINT "SmsGatewaySetting_universityId_fkey"
  FOREIGN KEY ("universityId") REFERENCES "University"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve the existing global SMS credentials under the university of the senior admin
-- who last changed them. The global record becomes an empty platform gateway and must be
-- configured explicitly by SUPER_ADMIN, avoiding accidental cross-university credential use.
INSERT INTO "SmsGatewaySetting" (
  "id", "universityId", "provider", "username", "apiKeyEncrypted", "senderNumber",
  "baseUrl", "enabled", "updatedById", "createdAt", "updatedAt"
)
SELECT
  'uni-' || u."universityId", u."universityId", s."provider", s."username", s."apiKeyEncrypted",
  s."senderNumber", s."baseUrl", s."enabled", s."updatedById", s."createdAt", s."updatedAt"
FROM "SmsGatewaySetting" s
JOIN "User" u ON u."id" = s."updatedById"
WHERE s."id" = 'global' AND u."universityId" IS NOT NULL
ON CONFLICT ("universityId") DO NOTHING;

UPDATE "SmsGatewaySetting"
SET "provider" = 'log', "username" = NULL, "apiKeyEncrypted" = NULL,
    "senderNumber" = NULL, "enabled" = false, "updatedById" = NULL
WHERE "id" = 'global';
