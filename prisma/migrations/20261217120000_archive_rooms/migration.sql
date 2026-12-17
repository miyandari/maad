ALTER TABLE "Room" ADD COLUMN "archivedAt" TIMESTAMP(3);

DROP INDEX "Room_buildingId_number_key";

CREATE UNIQUE INDEX "Room_buildingId_number_active_key"
ON "Room" ("buildingId", "number")
WHERE "archivedAt" IS NULL;