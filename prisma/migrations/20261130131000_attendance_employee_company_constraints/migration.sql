-- Enforce company ownership on new writes before validating existing rows.
BEGIN;

ALTER TABLE "AttendanceRecord"
  ADD CONSTRAINT "AttendanceRecord_employeeId_companyId_fkey"
  FOREIGN KEY ("employeeId", "companyId") REFERENCES "Employee"("id", "companyId")
  ON DELETE CASCADE ON UPDATE RESTRICT NOT VALID;

ALTER TABLE "WorkRequest"
  ADD CONSTRAINT "WorkRequest_employeeId_companyId_fkey"
  FOREIGN KEY ("employeeId", "companyId") REFERENCES "Employee"("id", "companyId")
  ON DELETE CASCADE ON UPDATE RESTRICT NOT VALID;

COMMIT;
