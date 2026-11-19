import { prisma } from "@/lib/prisma";
import type { Role } from "@prisma/client";

export type DepartmentScope = {
  /** 로그인 사용자 소속 부서 (없으면 null) */
  viewerDepartmentId: string | null;
  /** 부서 셀렉트 변경 가능 여부 (회사관리자·인사·슈퍼) */
  canSelectDepartment: boolean;
  /**
   * 실제 조회에 쓸 부서 id.
   * null = 전체 부서. APPROVER는 소속 부서로 고정(없으면 빈 결과용 sentinel).
   */
  effectiveDepartmentId: string | null;
  /** APPROVER이면서 소속 부서가 없을 때 — 결과 없음 */
  emptyBecauseNoDepartment: boolean;
};

/** 쿼리로 절대 매칭되지 않는 id (소속 부서 없는 승인자) */
export const NO_DEPARTMENT_SCOPE_ID = "__no_department__";

/**
 * 대시보드 부서 스코프.
 * - APPROVER: 쿼리 무시, 본인 부서만 (부서 없으면 빈 결과)
 * - COMPANY_ADMIN / HR_MANAGER: 쿼리 없으면 본인 부서 기본, `all`이면 전체
 * - SUPER_ADMIN: 쿼리 없으면 전체
 */
export async function resolveAdminDepartmentScope(opts: {
  role: Role;
  companyId: string;
  employeeId: string | null | undefined;
  requestedDepartmentId: string | null | undefined;
}): Promise<DepartmentScope> {
  const { role, companyId, employeeId, requestedDepartmentId } = opts;

  let viewerDepartmentId: string | null = null;
  if (employeeId) {
    const emp = await prisma.employee.findFirst({
      where: { id: employeeId, companyId },
      select: { departmentId: true },
    });
    viewerDepartmentId = emp?.departmentId ?? null;
  }

  const canSelectDepartment =
    role === "COMPANY_ADMIN" || role === "HR_MANAGER" || role === "SUPER_ADMIN";

  if (role === "APPROVER") {
    if (!viewerDepartmentId) {
      return {
        viewerDepartmentId: null,
        canSelectDepartment: false,
        effectiveDepartmentId: NO_DEPARTMENT_SCOPE_ID,
        emptyBecauseNoDepartment: true,
      };
    }
    return {
      viewerDepartmentId,
      canSelectDepartment: false,
      effectiveDepartmentId: viewerDepartmentId,
      emptyBecauseNoDepartment: false,
    };
  }

  const raw = requestedDepartmentId?.trim() || "";
  if (raw === "all") {
    return {
      viewerDepartmentId,
      canSelectDepartment,
      effectiveDepartmentId: null,
      emptyBecauseNoDepartment: false,
    };
  }
  if (raw && raw !== "all") {
    return {
      viewerDepartmentId,
      canSelectDepartment,
      effectiveDepartmentId: raw,
      emptyBecauseNoDepartment: false,
    };
  }

  // 파라미터 없음 → 관리자/인사는 본인 부서 기본, 슈퍼는 전체
  if (role === "SUPER_ADMIN") {
    return {
      viewerDepartmentId,
      canSelectDepartment,
      effectiveDepartmentId: null,
      emptyBecauseNoDepartment: false,
    };
  }

  return {
    viewerDepartmentId,
    canSelectDepartment,
    effectiveDepartmentId: viewerDepartmentId,
    emptyBecauseNoDepartment: false,
  };
}
