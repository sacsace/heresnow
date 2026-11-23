-- Two-step employee removal:
-- 1st delete => resign (leftAt set, data kept, login blocked)
-- 2nd delete => hard delete user cascade
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "leftAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Employee_companyId_leftAt_idx" ON "Employee"("companyId", "leftAt");
