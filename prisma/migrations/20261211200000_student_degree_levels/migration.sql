-- Add explicit student degree levels while preserving legacy enum values and records.
ALTER TYPE "DegreeLevel" ADD VALUE IF NOT EXISTS 'BACHELOR_CONTINUOUS';
ALTER TYPE "DegreeLevel" ADD VALUE IF NOT EXISTS 'BACHELOR_DISCONTINUOUS';
ALTER TYPE "DegreeLevel" ADD VALUE IF NOT EXISTS 'MASTER_DISCONTINUOUS';
