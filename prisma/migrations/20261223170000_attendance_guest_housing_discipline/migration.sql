CREATE TYPE "GuestRelation" AS ENUM ('FIRST_DEGREE_RELATIVE', 'FRIEND');
CREATE TYPE "HousingReferralKind" AS ENUM ('NEW_STUDENT', 'TRANSFER');
CREATE TYPE "HousingReferralStatus" AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED');
CREATE TYPE "DisciplineType" AS ENUM ('DISTURBANCE', 'FIGHT', 'STAFF_DISRESPECT', 'PROPERTY_DAMAGE', 'CURFEW_VIOLATION', 'SMOKING', 'OTHER');
CREATE TYPE "DisciplineNoticeType" AS ENUM ('VERBAL', 'WRITTEN', 'FORMAL_REFERRAL');
CREATE TYPE "DisciplineStatus" AS ENUM ('OPEN', 'REFERRED', 'RESOLVED');

ALTER TYPE "AttachmentEntity" ADD VALUE IF NOT EXISTS 'DISCIPLINE_REPORT';

CREATE TABLE "AttendanceHistory" (
  "id" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "dormitoryId" TEXT NOT NULL,
  "date" DATE NOT NULL,
  "previousStatus" "AttendanceStatus",
  "newStatus" "AttendanceStatus" NOT NULL,
  "previousNote" TEXT,
  "newNote" TEXT,
  "changedById" TEXT NOT NULL,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AttendanceHistory_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AttendanceHistory_studentId_date_changedAt_idx" ON "AttendanceHistory"("studentId", "date", "changedAt");
CREATE INDEX "AttendanceHistory_dormitoryId_date_idx" ON "AttendanceHistory"("dormitoryId", "date");

CREATE TABLE "GuestVisit" (
  "id" TEXT NOT NULL,
  "universityId" TEXT NOT NULL,
  "dormitoryId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "guestFirstName" TEXT NOT NULL,
  "guestLastName" TEXT NOT NULL,
  "relation" "GuestRelation" NOT NULL,
  "phone" TEXT,
  "nationalId" TEXT,
  "visitAt" TIMESTAMP(3) NOT NULL,
  "durationHours" INTEGER NOT NULL,
  "note" TEXT,
  "issuedById" TEXT NOT NULL,
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GuestVisit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "GuestVisit_universityId_createdAt_idx" ON "GuestVisit"("universityId", "createdAt");
CREATE INDEX "GuestVisit_dormitoryId_visitAt_idx" ON "GuestVisit"("dormitoryId", "visitAt");
CREATE INDEX "GuestVisit_studentId_visitAt_idx" ON "GuestVisit"("studentId", "visitAt");

CREATE TABLE "HousingReferral" (
  "id" TEXT NOT NULL,
  "universityId" TEXT NOT NULL,
  "dormitoryId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "kind" "HousingReferralKind" NOT NULL,
  "status" "HousingReferralStatus" NOT NULL DEFAULT 'PENDING',
  "note" TEXT,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "completedById" TEXT,
  CONSTRAINT "HousingReferral_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "HousingReferral_dormitoryId_status_createdAt_idx" ON "HousingReferral"("dormitoryId", "status", "createdAt");
CREATE INDEX "HousingReferral_studentId_status_idx" ON "HousingReferral"("studentId", "status");
CREATE INDEX "HousingReferral_universityId_createdAt_idx" ON "HousingReferral"("universityId", "createdAt");

CREATE TABLE "DisciplineReport" (
  "id" TEXT NOT NULL,
  "universityId" TEXT NOT NULL,
  "dormitoryId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "type" "DisciplineType" NOT NULL,
  "noticeType" "DisciplineNoticeType" NOT NULL DEFAULT 'WRITTEN',
  "description" TEXT NOT NULL,
  "status" "DisciplineStatus" NOT NULL DEFAULT 'OPEN',
  "referredToManager" BOOLEAN NOT NULL DEFAULT false,
  "managerNotifiedAt" TIMESTAMP(3),
  "decision" TEXT,
  "reportedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "resolvedById" TEXT,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "DisciplineReport_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DisciplineReport_universityId_createdAt_idx" ON "DisciplineReport"("universityId", "createdAt");
CREATE INDEX "DisciplineReport_dormitoryId_studentId_createdAt_idx" ON "DisciplineReport"("dormitoryId", "studentId", "createdAt");
CREATE INDEX "DisciplineReport_studentId_type_createdAt_idx" ON "DisciplineReport"("studentId", "type", "createdAt");
CREATE INDEX "DisciplineReport_referredToManager_status_idx" ON "DisciplineReport"("referredToManager", "status");

ALTER TABLE "DisciplineReport" ADD COLUMN "committeeReferredAt" TIMESTAMP(3), ADD COLUMN "committeeNote" TEXT;

ALTER TABLE "LateArrival"
  ADD COLUMN "previousAttendanceStatus" "AttendanceStatus",
  ADD COLUMN "previousAttendanceNote" TEXT,
  ADD COLUMN "previousAttendanceRecordedById" TEXT,
  ADD COLUMN "previousAttendanceRecordedAt" TIMESTAMP(3),
  ADD COLUMN "attendanceRecordCreated" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "attendanceUpdatedAt" TIMESTAMP(3);
