ALTER TYPE "MaintenanceStatus" ADD VALUE 'RETURNED_TO_SUPERVISOR';
ALTER TABLE "MaintenanceEvent" ADD COLUMN "actorRole" "Role";
