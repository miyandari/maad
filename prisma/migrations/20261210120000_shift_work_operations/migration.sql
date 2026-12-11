CREATE TYPE "OvertimeApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "ShiftIncidentType" AS ENUM ('LATE_ARRIVAL', 'EARLY_DEPARTURE', 'ABSENCE', 'LEFT_WITHOUT_HANDOVER', 'LATE_HANDOVER', 'UNPLANNED_PRESENCE');

CREATE TABLE "OvertimeApproval" (
    "id" TEXT NOT NULL,
    "universityId" TEXT NOT NULL,
    "dormitoryId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "shiftId" TEXT,
    "presenceId" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "status" "OvertimeApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OvertimeApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OvertimeApproval_presenceId_key" ON "OvertimeApproval"("presenceId");
CREATE INDEX "OvertimeApproval_universityId_status_idx" ON "OvertimeApproval"("universityId", "status");
CREATE INDEX "OvertimeApproval_dormitoryId_status_idx" ON "OvertimeApproval"("dormitoryId", "status");
CREATE INDEX "OvertimeApproval_userId_requestedAt_idx" ON "OvertimeApproval"("userId", "requestedAt");

CREATE TABLE "ShiftIncident" (
    "id" TEXT NOT NULL,
    "universityId" TEXT NOT NULL,
    "dormitoryId" TEXT NOT NULL,
    "userId" TEXT,
    "shiftId" TEXT,
    "presenceId" TEXT,
    "type" "ShiftIncidentType" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "minutes" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShiftIncident_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ShiftIncident_universityId_occurredAt_idx" ON "ShiftIncident"("universityId", "occurredAt");
CREATE INDEX "ShiftIncident_dormitoryId_resolvedAt_idx" ON "ShiftIncident"("dormitoryId", "resolvedAt");
CREATE INDEX "ShiftIncident_userId_occurredAt_idx" ON "ShiftIncident"("userId", "occurredAt");

CREATE TABLE "MonthlyWorkTarget" (
    "id" TEXT NOT NULL,
    "universityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "requiredMinutes" INTEGER NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MonthlyWorkTarget_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MonthlyWorkTarget_universityId_userId_month_key" ON "MonthlyWorkTarget"("universityId", "userId", "month");
CREATE INDEX "MonthlyWorkTarget_universityId_month_idx" ON "MonthlyWorkTarget"("universityId", "month");

ALTER TABLE "StaffPresence" ADD COLUMN "checkInRecordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "StaffPresence" ADD COLUMN "checkOutRecordedAt" TIMESTAMP(3);
ALTER TABLE "ShiftIncident" ADD COLUMN "deductibleMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ShiftIncident" ADD COLUMN "deductionWaived" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OvertimeApproval" ADD COLUMN "linkedShiftId" TEXT;
CREATE UNIQUE INDEX "ShiftIncident_shiftId_type_key" ON "ShiftIncident"("shiftId", "type");
