-- CreateEnum
CREATE TYPE "HousingWaitlistPriority" AS ENUM ('NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "HousingWaitlistStatus" AS ENUM ('WAITING', 'CONTACTED', 'AWAITING_VISIT', 'NO_ANSWER', 'REFERRED', 'HOUSED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "HousingWaitlistApplicant" (
    "id" TEXT NOT NULL,
    "universityId" TEXT NOT NULL,
    "nationalId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "firstNameEn" TEXT,
    "lastNameEn" TEXT,
    "studentNumber" TEXT,
    "phone" TEXT NOT NULL,
    "gender" "Gender" NOT NULL,
    "major" TEXT,
    "degree" "DegreeLevel",
    "priority" "HousingWaitlistPriority" NOT NULL DEFAULT 'NORMAL',
    "score" DOUBLE PRECISION,
    "referrerName" TEXT,
    "referrerTitle" TEXT,
    "referrerPhone" TEXT,
    "reason" TEXT,
    "managerNote" TEXT,
    "status" "HousingWaitlistStatus" NOT NULL DEFAULT 'WAITING',
    "studentId" TEXT,
    "referralId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HousingWaitlistApplicant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HousingWaitlistContact" (
    "id" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL,
    "outcome" "HousingWaitlistStatus" NOT NULL,
    "note" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HousingWaitlistContact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HousingWaitlistApplicant_referralId_key" ON "HousingWaitlistApplicant"("referralId");

-- CreateIndex
CREATE INDEX "HousingWaitlistApplicant_universityId_status_priority_idx" ON "HousingWaitlistApplicant"("universityId", "status", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "HousingWaitlistApplicant_universityId_nationalId_key" ON "HousingWaitlistApplicant"("universityId", "nationalId");

-- CreateIndex
CREATE INDEX "HousingWaitlistContact_applicantId_createdAt_idx" ON "HousingWaitlistContact"("applicantId", "createdAt");

-- AddForeignKey
ALTER TABLE "HousingWaitlistApplicant" ADD CONSTRAINT "HousingWaitlistApplicant_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HousingWaitlistApplicant" ADD CONSTRAINT "HousingWaitlistApplicant_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "HousingReferral"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HousingWaitlistContact" ADD CONSTRAINT "HousingWaitlistContact_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "HousingWaitlistApplicant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

