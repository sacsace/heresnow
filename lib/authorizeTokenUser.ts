import type { Role } from "@prisma/client";
import { parseStaySignedIn, sessionMaxAgeSec } from "@/lib/sessionDuration";
import { issueUserSession } from "@/lib/userSessions";
import { prisma } from "@/lib/prisma";

export async function authorizeTokenUser(
  userId: string,
  staySignedInPreference: unknown,
  requireEmployee: boolean
) {
  let user;
  try {
    user = await prisma.user.findUnique({
      where: { id: userId },
      include: { employee: { select: { id: true, leftAt: true } } },
    });
  } catch (e) {
    if (process.env.NODE_ENV === "development") {
      console.error("[auth] DB 연결 실패 — DATABASE_URL 확인", e);
    }
    return null;
  }
  if (!user) return null;
  if (user.employee?.leftAt || (requireEmployee && !user.employee?.id)) return null;

  const staySignedIn = parseStaySignedIn(staySignedInPreference);
  const { sessionNonce } = await issueUserSession(user.id, sessionMaxAgeSec(staySignedIn));

  return {
    id: user.id,
    email: user.email,
    role: user.role as Role,
    companyId: user.companyId,
    employeeId: user.employee?.id ?? null,
    sessionNonce,
    staySignedIn,
  };
}
