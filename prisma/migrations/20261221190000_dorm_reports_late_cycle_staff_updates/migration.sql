-- Student attendance workflow additions.
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'SHIFT';
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'ABSENT_EXCUSED';
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'ABSENT_UNEXCUSED';

-- Per-record marker for the student notification at stage two of each late-arrival cycle.
ALTER TABLE "LateArrival" ADD COLUMN "studentNotifiedAt" TIMESTAMP(3);

-- Central message template management.
ALTER TABLE "MessageTemplate" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "MessageTemplate" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

-- Per-dormitory permission for overlapping attendant shifts.
ALTER TABLE "Dormitory" ADD COLUMN "allowConcurrentAttendants" BOOLEAN NOT NULL DEFAULT false;
