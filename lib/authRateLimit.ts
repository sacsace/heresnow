import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/clientIp";
import { prisma } from "@/lib/prisma";

const ATTEMPT_LIMIT = 20;

export async function authRateLimitResponse(
  req: Request,
  scope: "credentials" | "face-login" | "passkey-login"
): Promise<Response | null> {
  const key = createHash("sha256").update(scope + ":" + getClientIp(req)).digest("hex");
  try {
    const rows = await prisma.$queryRaw<{ attempts: number }[]>`
      INSERT INTO "AuthRateLimit" ("key", "attempts", "expiresAt")
      VALUES (${key}, 1, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + INTERVAL '10 minutes')
      ON CONFLICT ("key") DO UPDATE
      SET "attempts" = CASE
            WHEN "AuthRateLimit"."expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN 1
            ELSE "AuthRateLimit"."attempts" + 1
          END,
          "expiresAt" = CASE
            WHEN "AuthRateLimit"."expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN EXCLUDED."expiresAt"
            ELSE "AuthRateLimit"."expiresAt"
          END
      WHERE "AuthRateLimit"."expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
         OR "AuthRateLimit"."attempts" < ${ATTEMPT_LIMIT}
      RETURNING "attempts"
    `;

    if (Math.random() < 0.01) {
      await prisma.$executeRaw`
        DELETE FROM "AuthRateLimit"
        WHERE "key" IN (
          SELECT "key" FROM "AuthRateLimit"
          WHERE "expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
          ORDER BY "expiresAt"
          LIMIT 1000
          FOR UPDATE SKIP LOCKED
        )
      `.catch(() => {});
    }

    if (rows.length > 0) return null;
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": "600" } }
    );
  } catch {
    return NextResponse.json(
      { error: "Login temporarily unavailable. Please try again later." },
      { status: 503 }
    );
  }
}
