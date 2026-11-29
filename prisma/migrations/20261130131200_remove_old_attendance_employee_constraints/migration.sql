BEGIN;

ALTER TABLE "AttendanceRecord" DROP CONSTRAINT "AttendanceRecord_employeeId_fkey";
ALTER TABLE "WorkRequest" DROP CONSTRAINT "WorkRequest_employeeId_fkey";

COMMIT;
