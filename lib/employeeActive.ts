import type { Prisma, Role } from "@prisma/client";

/** 재직 중 (퇴사 미처리) */
export function isEmployeeActive(leftAt: Date | string | null | undefined): boolean {
  return leftAt == null;
}

/** Prisma where — 재직 직원만 */
export const employeeActiveWhere = { leftAt: null } as const;

/** 출퇴근·대시보드 집계에서 제외 (단말 계정 등) */
export const ATTENDANCE_EXCLUDED_ROLES: Role[] = ["DOOR"];

/** 월 출근 현황·출퇴근 통계 등 — 출입문(DOOR) 단말 계정 제외 */
export function employeeAttendanceListWhere(
  extra: Prisma.EmployeeWhereInput = {}
): Prisma.EmployeeWhereInput {
  return {
    AND: [extra, { user: { role: { notIn: ATTENDANCE_EXCLUDED_ROLES } } }],
  };
}
