CREATE TABLE "SmsGatewaySetting" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "provider" TEXT NOT NULL DEFAULT 'log',
  "username" TEXT,
  "apiKeyEncrypted" TEXT,
  "senderNumber" TEXT,
  "baseUrl" TEXT NOT NULL DEFAULT 'https://rest.payamak-panel.com',
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SmsGatewaySetting_pkey" PRIMARY KEY ("id")
);
