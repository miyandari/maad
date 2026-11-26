/*
  Warnings:

  - A unique constraint covering the columns `[universityId,key]` on the table `MessageTemplate` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "MessageTemplate" ADD COLUMN     "key" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE UNIQUE INDEX "MessageTemplate_universityId_key_key" ON "MessageTemplate"("universityId", "key");
