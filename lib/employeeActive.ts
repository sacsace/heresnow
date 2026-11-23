/** 재직 중 (퇴사 미처리) */
export function isEmployeeActive(leftAt: Date | string | null | undefined): boolean {
  return leftAt == null;
}

/** Prisma where — 재직 직원만 */
export const employeeActiveWhere = { leftAt: null } as const;
