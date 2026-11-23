"use client";

import { AppleConfirmDialog } from "@/components/ui/AppleConfirmDialog";
import { EmployeeBulkImportPanel } from "@/components/admin/EmployeeBulkImportPanel";
import {
  DepartmentManagerModal,
  type Department,
} from "@/components/admin/DepartmentManagerModal";
import { EmployeeListTable } from "@/components/admin/EmployeeListTable";
import { EmployeeWorkScheduleBulkBar } from "@/components/admin/EmployeeWorkScheduleBulkBar";
import {
  EmployeeWorkScheduleModal,
  type EmployeeScheduleTarget,
} from "@/components/admin/EmployeeWorkScheduleModal";
import { SettingsDropdownSection } from "@/components/admin/SettingsDropdownSection";
import { employeeScheduleSummary } from "@/lib/employeeWorkSchedule";
import {
  DEFAULT_SHIFT_PRESETS,
  localizeShiftPresetsMap,
  type ShiftLocale,
  type ShiftPresetsMap,
} from "@/lib/shiftPresets";
import { useI18n } from "@/components/LanguageProvider";
import { isStrongPassword } from "@/lib/passwordPolicy";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  bannerWarning,
  btnPrimary,
  btnSecondary,
  errorText,
  successText,
  emptyStateCompact,
  hint,
  input,
  label,
  link,
  pageStack,
  searchFieldCol,
  searchFieldWrap,
  searchFiltersRow,
  select,
  tableToolbar,
} from "@/lib/uiStyles";
import {
  assignableRolesForCaller,
  canDeleteEmployee,
} from "@/lib/roleHierarchy";
import { displayEmployeeEmail, emailLocalPart } from "@/lib/employeeIdentity";
import { annotateEmployeesWithLoginAccess, bypassesSeatLimit } from "@/lib/seatAccessShared";
import type { Role } from "@prisma/client";
import { useSession } from "next-auth/react";
import { useCallback, useEffect, useMemo, useState } from "react";

type Emp = {
  id: string;
  name: string;
  externalEmployeeId?: string | null;
  user: { id: string; email: string; role: string };
  department: {
    id: string;
    name: string;
    workScheduleMode?: string | null;
    shiftCode?: string | null;
    workStartTime?: string | null;
    workEndTime?: string | null;
  } | null;
  workScheduleType?: string | null;
  shiftCode?: string | null;
  workStartTime?: string | null;
  workEndTime?: string | null;
  scheduleSummary?: string;
  loginEligible?: boolean;
  loginEligibleByAdmin?: boolean;
  seatRank?: number;
  isTeamLeader?: boolean;
  punchWithoutFace?: boolean;
  leftAt?: string | Date | null;
};

const profileEditRoles = new Set<Role>(["COMPANY_ADMIN", "HR_MANAGER", "SUPER_ADMIN"]);
const EMPLOYEES_PAGE_SIZE = 10;

function mergeEmployeePatchIntoRow(prev: Emp, updated: Emp): Emp {
  return {
    ...prev,
    ...updated,
    user: { ...prev.user, ...updated.user },
    department: updated.department !== undefined ? updated.department : prev.department,
    scheduleSummary: updated.scheduleSummary ?? prev.scheduleSummary,
  };
}

function mergePatchedEmployeeRow(prev: Emp[], empId: string, updated: Emp, seatLimit: number): Emp[] {
  const merged = prev.map((x) => (x.id === empId ? mergeEmployeePatchIntoRow(x, updated) : x));
  return annotateEmployeesWithLoginAccess(merged, seatLimit);
}

export default function AdminEmployeesPage() {
  const { t, locale } = useI18n();
  const { data: sessionData } = useSession();
  const callerRole = (sessionData?.user?.role ?? null) as Role | null;
  const callerUserId = sessionData?.user?.id ?? null;

  const [employees, setEmployees] = useState<Emp[]>([]);
  const [seatInfo, setSeatInfo] = useState<{
    registered: number;
    billable: number;
    limit: number;
  } | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [email, setEmail] = useState("");
  const [externalEmployeeId, setExternalEmployeeId] = useState("");
  const [externalIdManual, setExternalIdManual] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [departmentId, setDepartmentId] = useState<string>("");
  const [newRole, setNewRole] = useState<Role>("EMPLOYEE");
  const [error, setError] = useState<string | null>(null);
  const [addSuccess, setAddSuccess] = useState<string | null>(null);
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [passwordEditId, setPasswordEditId] = useState<string | null>(null);
  const [passwordDraft, setPasswordDraft] = useState("");
  const [shiftPresets, setShiftPresets] = useState<ShiftPresetsMap>(DEFAULT_SHIFT_PRESETS);
  const [companyDefault, setCompanyDefault] = useState({
    workStartTime: "09:00",
    workEndTime: "18:00",
  });
  const [companyFreePunchEnabled, setCompanyFreePunchEnabled] = useState(false);
  const [companyFaceRecognitionEnabled, setCompanyFaceRecognitionEnabled] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [scheduleModalEmp, setScheduleModalEmp] = useState<EmployeeScheduleTarget | null>(null);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [departmentFilterId, setDepartmentFilterId] = useState("");
  const [listViewMode, setListViewMode] = useState<"all" | "paged">("paged");
  const [currentPage, setCurrentPage] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<Emp | null>(null);
  const [bulkDeleteIds, setBulkDeleteIds] = useState<string[] | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const assignableRoles = useMemo(
    () => assignableRolesForCaller(callerRole),
    [callerRole]
  );

  const loadEmployees = useCallback(async () => {
    try {
      const [er, br] = await Promise.all([
        fetch("/api/admin/employees", { cache: "no-store" }),
        fetch("/api/admin/billing", { cache: "no-store" }),
      ]);
      const ej = await er.json().catch(() => ({}));
      const bj = await br.json().catch(() => ({}));
      if (er.ok) {
        const rows = Array.isArray(ej.employees) ? (ej.employees as Emp[]) : [];
        const cs = ej.companySchedule as {
          workStartTime?: string | null;
          workEndTime?: string | null;
          workDays?: string | null;
          workScheduleByDay?: unknown;
          shiftPresets?: unknown;
        } | undefined;
        const companySchedule = {
          workStartTime: cs?.workStartTime ?? "09:00",
          workEndTime: cs?.workEndTime ?? "18:00",
          workDays: cs?.workDays ?? null,
          workScheduleByDay: cs?.workScheduleByDay,
          shiftPresets: cs?.shiftPresets,
        };
        setCompanyDefault({
          workStartTime: companySchedule.workStartTime ?? "09:00",
          workEndTime: companySchedule.workEndTime ?? "18:00",
        });
        setCompanyFreePunchEnabled(Boolean(ej.freePunchEnabled));
        setCompanyFaceRecognitionEnabled(Boolean(ej.faceRecognitionEnabled));
        const loc: ShiftLocale = locale === "en" ? "en" : "ko";
        setShiftPresets(
          localizeShiftPresetsMap(
            (ej.shiftPresets as ShiftPresetsMap | undefined) ?? DEFAULT_SHIFT_PRESETS,
            loc
          )
        );
        setEmployees(
          rows.map((e) => ({
            ...e,
            scheduleSummary: employeeScheduleSummary(
              e,
              companySchedule,
              loc,
              e.department ?? null
            ).label,
          }))
        );
        const seatLimit =
          typeof ej.seatLimit === "number"
            ? ej.seatLimit
            : typeof bj.company?.seatLimit === "number"
              ? bj.company.seatLimit
              : 0;
        const registered = rows.length;
        const billable = rows.filter((e) => !bypassesSeatLimit(e.user.role)).length;
        setSeatInfo({
          registered: br.ok && typeof bj.registeredCount === "number" ? bj.registeredCount : registered,
          billable:
            br.ok && typeof bj.billableEmployeeCount === "number"
              ? bj.billableEmployeeCount
              : billable,
          limit: br.ok && typeof bj.company?.seatLimit === "number" ? bj.company.seatLimit : seatLimit,
        });
        setError(null);
      } else if (typeof ej?.error === "string") {
        setError(ej.error);
      }
    } catch (e) {
      console.error("[employees load]", e);
    }
  }, [locale]);

  useEffect(() => {
    const loc: ShiftLocale = locale === "en" ? "en" : "ko";
    setShiftPresets((prev) => localizeShiftPresetsMap(prev, loc));
  }, [locale]);

  const loadDepartments = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/departments", { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json().catch(() => ({}));
      setDepartments(Array.isArray(j.departments) ? j.departments : []);
    } catch (e) {
      console.error("[departments load]", e);
    }
  }, []);

  const loadAll = useCallback(async () => {
    await Promise.all([loadEmployees(), loadDepartments()]);
  }, [loadEmployees, loadDepartments]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function roleLabel(r: string) {
    switch (r) {
      case "COMPANY_ADMIN":
        return t("common.roleCompanyAdmin");
      case "HR_MANAGER":
        return t("common.roleHrManager");
      case "APPROVER":
        return t("common.roleApprover");
      case "EMPLOYEE":
        return t("common.roleEmployee");
      case "DOOR":
        return t("common.roleDoor");
      default:
        return r;
    }
  }

  async function addEmployee(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setAddSuccess(null);
    if (!email.trim() && !externalEmployeeId.trim()) {
      setError(t("admin.employeesEmailOrIdRequired"));
      return;
    }
    if (!isStrongPassword(password)) {
      setError(t("admin.employeesPasswordHint"));
      return;
    }
    const r = await fetch("/api/admin/employees", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: email.trim() || null,
        externalEmployeeId: externalEmployeeId.trim() || null,
        name,
        password,
        departmentId,
        role: newRole,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      setError(
        j.code === "EXTERNAL_ID_TAKEN"
          ? t("admin.employeesExternalIdTaken")
          : j.code === "EMAIL_OR_ID_REQUIRED"
            ? t("admin.employeesEmailOrIdRequired")
            : typeof j.message === "string"
              ? j.message
              : typeof j.error === "string"
                ? j.error
                : t("admin.employeesAddFail")
      );
      return;
    }
    setEmail("");
    setExternalEmployeeId("");
    setExternalIdManual(false);
    setName("");
    setPassword("");
    setShowCreatePassword(false);
    setDepartmentId("");
    setNewRole("EMPLOYEE");
    await loadAll();
    setAddSuccess(t("admin.employeesAddSuccess"));
  }

  const canEditProfile = callerRole != null && profileEditRoles.has(callerRole);
  const canBulkAdd =
    callerRole === "COMPANY_ADMIN" || callerRole === "HR_MANAGER";

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return employees.filter((e) => {
      if (departmentFilterId === "__none__") {
        if (e.department) return false;
      } else if (departmentFilterId && e.department?.id !== departmentFilterId) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        e.name,
        displayEmployeeEmail(e.user.email),
        e.externalEmployeeId ?? "",
        e.department?.name ?? "",
        e.scheduleSummary ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [employees, searchQuery, departmentFilterId]);

  const totalPages = Math.max(1, Math.ceil(filteredEmployees.length / EMPLOYEES_PAGE_SIZE));

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, departmentFilterId, listViewMode]);

  useEffect(() => {
    setCurrentPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  const visibleEmployees = useMemo(() => {
    if (listViewMode === "all") return filteredEmployees;
    const start = (currentPage - 1) * EMPLOYEES_PAGE_SIZE;
    return filteredEmployees.slice(start, start + EMPLOYEES_PAGE_SIZE);
  }, [filteredEmployees, listViewMode, currentPage]);

  const visibleRowStart = useMemo(() => {
    if (listViewMode === "all") return 0;
    return (currentPage - 1) * EMPLOYEES_PAGE_SIZE;
  }, [listViewMode, currentPage]);

  useEffect(() => {
    const visible = new Set(filteredEmployees.map((e) => e.id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filteredEmployees]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    const ids = filteredEmployees.map((e) => e.id);
    setSelectedIds((prev) => {
      const allVisibleSelected = ids.length > 0 && ids.every((id) => prev.has(id));
      if (allVisibleSelected) {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      }
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }

  async function bulkApplySchedule(payload: {
    workScheduleType: "COMPANY" | "SHIFT" | "CUSTOM" | "FREE";
    shiftCode?: "A" | "B" | "C";
    workStartTime?: string;
    workEndTime?: string;
  }): Promise<boolean> {
    const ids = [...selectedIds];
    if (ids.length === 0) return false;
    const r = await fetch("/api/admin/employees/work-schedule", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employeeIds: ids, ...payload }),
    });
    if (!r.ok) return false;
    setSelectedIds(new Set());
    await loadEmployees();
    return true;
  }

  function openScheduleModal(emp: Emp) {
    setScheduleModalEmp(emp);
    setScheduleModalOpen(true);
  }

  async function patchEmployee(
    empId: string,
    body: Record<string, unknown>,
    opts?: {
      optimistic?: (prev: Emp[]) => Emp[];
      revert?: () => void;
    }
  ): Promise<boolean> {
    setRowBusyId(empId);
    setRowError(null);
    if (opts?.optimistic) setEmployees(opts.optimistic);
    try {
      const r = await fetch(`/api/admin/employees/${encodeURIComponent(empId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg =
          j.error === "EMAIL_TAKEN"
            ? t("admin.employeesEmailTaken")
            : typeof j.message === "string"
              ? j.message
              : typeof j.error === "string"
                ? j.error
                : t("admin.employeesProfileSaveFail");
        setRowError(msg);
        opts?.revert?.();
        return false;
      }
      const updated = j.employee as Emp | undefined;
      if (updated) {
        setEmployees((prev) => {
          const merged = prev.map((x) =>
            x.id === empId ? mergeEmployeePatchIntoRow(x, updated) : x
          );
          if (seatInfo == null) return merged;
          return annotateEmployeesWithLoginAccess(merged, seatInfo.limit);
        });
      } else {
        await loadEmployees();
      }
      return true;
    } catch (err) {
      console.error("[employees patch]", err);
      setRowError(t("admin.employeesProfileSaveFail"));
      opts?.revert?.();
      return false;
    } finally {
      setRowBusyId(null);
    }
  }

  async function saveName(emp: Emp, raw: string) {
    const next = raw.trim();
    if (!next || next === emp.name) return;
    const prev = emp.name;
    await patchEmployee(
      emp.id,
      { name: next },
      {
        optimistic: (list) =>
          list.map((x) => (x.id === emp.id ? { ...x, name: next } : x)),
        revert: () =>
          setEmployees((list) =>
            list.map((x) => (x.id === emp.id ? { ...x, name: prev } : x))
          ),
      }
    );
  }

  async function saveEmail(emp: Emp, raw: string) {
    const next = raw.trim().toLowerCase();
    const prevDisplay = displayEmployeeEmail(emp.user.email);
    if (next === prevDisplay.toLowerCase()) return;
    if (!next && !emp.externalEmployeeId?.trim()) {
      setRowError(t("admin.employeesEmailOrIdRequired"));
      return;
    }
    const prev = emp.user.email;
    const optimisticEmail = next || emp.externalEmployeeId || prev;
    await patchEmployee(
      emp.id,
      { email: next || null },
      {
        optimistic: (list) =>
          list.map((x) =>
            x.id === emp.id ? { ...x, user: { ...x.user, email: optimisticEmail } } : x
          ),
        revert: () =>
          setEmployees((list) =>
            list.map((x) =>
              x.id === emp.id ? { ...x, user: { ...x.user, email: prev } } : x
            )
          ),
      }
    );
  }

  async function saveExternalEmployeeId(emp: Emp, raw: string) {
    const next = raw.trim() || null;
    const prev = emp.externalEmployeeId ?? null;
    if ((next ?? null) === (prev ?? null)) return;
    if (!next && !displayEmployeeEmail(emp.user.email)) {
      setRowError(t("admin.employeesEmailOrIdRequired"));
      return;
    }
    const ok = await patchEmployee(
      emp.id,
      { externalEmployeeId: next },
      {
        optimistic: (list) =>
          list.map((x) => (x.id === emp.id ? { ...x, externalEmployeeId: next } : x)),
        revert: () =>
          setEmployees((list) =>
            list.map((x) => (x.id === emp.id ? { ...x, externalEmployeeId: prev } : x))
          ),
      }
    );
    if (!ok) {
      setRowError(t("admin.employeesExternalIdTaken"));
    }
  }

  async function savePassword(empId: string): Promise<boolean> {
    const pwd = passwordDraft.trim();
    if (!isStrongPassword(pwd)) {
      setRowError(t("admin.employeesPasswordHint"));
      return false;
    }
    const ok = await patchEmployee(empId, { password: pwd });
    if (ok) {
      setPasswordEditId(null);
      setPasswordDraft("");
    }
    return ok;
  }

  async function finishPasswordEdit(empId: string) {
    if (passwordEditId !== empId) return;
    const pwd = passwordDraft.trim();
    if (pwd.length === 0) {
      setPasswordEditId(null);
      setPasswordDraft("");
      return;
    }
    if (!isStrongPassword(pwd)) {
      setRowError(t("admin.employeesPasswordHint"));
      return;
    }
    await savePassword(empId);
  }

  function deleteDisabledReason(emp: Emp, isSelf: boolean): string | undefined {
    if (isSelf) return t("admin.employeesCannotDeleteSelf");
    if (!canDeleteEmployee(callerRole, emp.user.role, isSelf)) {
      return t("admin.employeesDeleteNotAllowed");
    }
    return undefined;
  }

  async function deleteEmployee(emp: Emp) {
    setDeleteTarget(emp);
  }

  function openBulkDeleteConfirm() {
    if (selectedIds.size === 0) return;
    setBulkDeleteIds([...selectedIds]);
  }

  async function confirmDeleteEmployee() {
    const emp = deleteTarget;
    if (!emp) return;
    setDeleteBusy(true);
    setRowBusyId(emp.id);
    setRowError(null);
    if (passwordEditId === emp.id) {
      setPasswordEditId(null);
      setPasswordDraft("");
    }
    try {
      const r = await fetch(`/api/admin/employees/${encodeURIComponent(emp.id)}`, {
        method: "DELETE",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const isResign = emp.leftAt == null;
        const msg =
          j.error === "CANNOT_DELETE_SELF"
            ? t("admin.employeesCannotDeleteSelf")
            : j.error === "LAST_ADMIN"
              ? t("admin.employeesLastAdmin")
              : j.error === "ROLE_NOT_ALLOWED"
                ? t("admin.employeesDeleteNotAllowed")
                : typeof j.message === "string"
                  ? j.message
                  : isResign
                    ? t("admin.employeesResignFail")
                    : t("admin.employeesDeleteFail");
        setRowError(msg);
        return;
      }
      if (j.resigned) {
        setEmployees((prev) =>
          annotateEmployeesWithLoginAccess(
            prev.map((x) =>
              x.id === emp.id
                ? { ...x, leftAt: typeof j.leftAt === "string" ? j.leftAt : new Date().toISOString() }
                : x
            ),
            seatInfo?.limit ?? 0
          )
        );
      } else {
        setEmployees((prev) => prev.filter((x) => x.id !== emp.id));
      }
      await loadEmployees();
    } catch (err) {
      console.error("[employees delete]", err);
      setRowError(
        emp.leftAt == null ? t("admin.employeesResignFail") : t("admin.employeesDeleteFail")
      );
    } finally {
      setRowBusyId(null);
      setDeleteBusy(false);
      setDeleteTarget(null);
    }
  }

  async function confirmBulkDeleteEmployees() {
    const ids = bulkDeleteIds;
    if (!ids || ids.length === 0) return;
    setDeleteBusy(true);
    setRowError(null);
    try {
      const r = await fetch("/api/admin/employees/bulk-delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeIds: ids }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg =
          j.error === "CANNOT_DELETE_SELF"
            ? t("admin.employeesCannotDeleteSelf")
            : j.error === "LAST_ADMIN"
              ? t("admin.employeesLastAdmin")
              : j.error === "ROLE_NOT_ALLOWED"
                ? t("admin.employeesDeleteNotAllowed")
                : typeof j.message === "string"
                  ? j.message
                  : t("admin.empScheduleBulkDeleteFail");
        setRowError(msg);
        return;
      }
      setSelectedIds(new Set());
      await loadEmployees();
    } catch (err) {
      console.error("[employees bulk delete]", err);
      setRowError(t("admin.empScheduleBulkDeleteFail"));
    } finally {
      setDeleteBusy(false);
      setBulkDeleteIds(null);
    }
  }

  async function changeDepartment(empId: string, nextDeptId: string) {
    setRowBusyId(empId);
    setRowError(null);
    try {
      const r = await fetch(`/api/admin/employees/${encodeURIComponent(empId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ departmentId: nextDeptId || null }),
      });
      if (!r.ok) {
        await loadEmployees();
        return;
      }
      const j = await r.json().catch(() => ({}));
      const updated = j.employee as Emp | undefined;
      if (updated) {
        setEmployees((prev) =>
          prev.map((x) => (x.id === empId ? { ...x, department: updated.department } : x))
        );
      } else {
        await loadEmployees();
      }
    } catch (err) {
      console.error("[employees patch]", err);
      await loadEmployees();
    } finally {
      setRowBusyId(null);
    }
  }

  async function changeRole(emp: Emp, nextRole: Role) {
    if (nextRole === emp.user.role) return;
    setRowBusyId(emp.id);
    setRowError(null);
    const prevRole = emp.user.role;
    const seatLimit = seatInfo?.limit ?? 0;
    setEmployees((prev) =>
      annotateEmployeesWithLoginAccess(
        prev.map((x) => (x.id === emp.id ? { ...x, user: { ...x.user, role: nextRole } } : x)),
        seatLimit
      )
    );
    try {
      const r = await fetch(`/api/admin/employees/${encodeURIComponent(emp.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: nextRole }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setRowError(
          typeof j.message === "string"
            ? j.message
            : typeof j.error === "string"
              ? j.error
              : t("admin.employeesRoleSaveFail")
        );
        setEmployees((prev) =>
          annotateEmployeesWithLoginAccess(
            prev.map((x) => (x.id === emp.id ? { ...x, user: { ...x.user, role: prevRole } } : x)),
            seatInfo?.limit ?? 0
          )
        );
        return;
      }
      const updated = j.employee as Emp | undefined;
      if (updated?.user?.role) {
        setEmployees((prev) =>
          mergePatchedEmployeeRow(prev, emp.id, updated, seatInfo?.limit ?? 0)
        );
      }
    } catch (err) {
      console.error("[employees role patch]", err);
      setEmployees((prev) =>
        annotateEmployeesWithLoginAccess(
          prev.map((x) => (x.id === emp.id ? { ...x, user: { ...x.user, role: prevRole } } : x)),
          seatInfo?.limit ?? 0
        )
      );
    } finally {
      setRowBusyId(null);
    }
  }

  async function changeTeamLeader(emp: Emp, isTeamLeader: boolean) {
    if (Boolean(emp.isTeamLeader) === isTeamLeader) return;
    const prev = Boolean(emp.isTeamLeader);
    await patchEmployee(
      emp.id,
      { isTeamLeader },
      {
        optimistic: (list) =>
          list.map((x) => (x.id === emp.id ? { ...x, isTeamLeader } : x)),
        revert: () =>
          setEmployees((list) =>
            list.map((x) => (x.id === emp.id ? { ...x, isTeamLeader: prev } : x))
          ),
      }
    );
  }

  async function changePunchWithoutFace(emp: Emp, punchWithoutFace: boolean) {
    if (Boolean(emp.punchWithoutFace) === punchWithoutFace) return;
    const prev = Boolean(emp.punchWithoutFace);
    await patchEmployee(
      emp.id,
      { punchWithoutFace },
      {
        optimistic: (list) =>
          list.map((x) => (x.id === emp.id ? { ...x, punchWithoutFace } : x)),
        revert: () =>
          setEmployees((list) =>
            list.map((x) => (x.id === emp.id ? { ...x, punchWithoutFace: prev } : x))
          ),
      }
    );
  }

  const seatLine = seatInfo
    ? t("admin.employeesSeatLine")
        .replace("{total}", String(seatInfo.registered))
        .replace("{limit}", String(seatInfo.limit))
    : undefined;

  const paidSeatLine =
    seatInfo != null
      ? t("admin.employeesPaidSeatCapacity")
          .replace("{billable}", String(seatInfo.billable))
          .replace("{limit}", String(seatInfo.limit))
          .replace("{remaining}", String(Math.max(0, seatInfo.limit - seatInfo.billable)))
      : null;

  const noDepartments = departments.length === 0;
  const canEditRoles = assignableRoles.length > 0;
  const passwordVisibilityLabel = showCreatePassword
    ? locale === "en"
      ? "Hide password"
      : "비밀번호 숨기기"
    : locale === "en"
      ? "Show password"
      : "비밀번호 보기";

  return (
    <div className={`${pageStack} w-full min-w-0`}>
      <PageHeader
        title={t("admin.employeesTitle")}
        subtitle={seatLine}
        actions={
          seatInfo ? (
            <a href="/admin/billing" className={link}>
              {t("admin.employeesUpgradeLink")}
            </a>
          ) : undefined
        }
      />

      <SettingsDropdownSection
        title={t("admin.employeesAddTitle")}
        defaultOpen
        className="!border-[#1d1d1f]/40 shadow-none"
        headerRight={
          <button
            type="button"
            className={btnSecondary}
            onClick={() => setDeptModalOpen(true)}
          >
            {t("admin.employeesDepartmentManage")}
          </button>
        }
      >
            {noDepartments && (
              <p className={`${bannerWarning} mb-4`}>{t("admin.employeesNoDepartmentsYet")}</p>
            )}
            <form
              onSubmit={(e) => void addEmployee(e)}
              className="grid w-full grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-3"
            >
              <div>
                <label className={label}>{t("admin.employeesEmailLabel")}</label>
                <input
                  type="email"
                  className={`${input} mt-1.5`}
                  value={email}
                  onChange={(e) => {
                    const next = e.target.value;
                    setEmail(next);
                    if (!externalIdManual) {
                      setExternalEmployeeId(emailLocalPart(next));
                    }
                  }}
                  placeholder="name@company.com"
                />
                <p className={`mt-1 text-[0.75rem] ${hint}`}>{t("admin.employeesEmailHint")}</p>
              </div>
              <div>
                <label className={label}>{t("admin.employeesExternalIdLabel")}</label>
                <input
                  type="text"
                  autoComplete="off"
                  className={`${input} mt-1.5`}
                  value={externalEmployeeId}
                  onChange={(e) => {
                    setExternalIdManual(true);
                    setExternalEmployeeId(e.target.value);
                  }}
                  maxLength={80}
                />
                <p className={`mt-1 text-[0.75rem] ${hint}`}>{t("admin.employeesExternalIdHint")}</p>
              </div>
              <div>
                <label className={label}>
                  {t("admin.employeesNameLabel")}{" "}
                  <span aria-hidden className="text-[var(--apple-red)]">*</span>
                </label>
                <input
                  required
                  className={`${input} mt-1.5`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className={label}>
                  {t("admin.employeesPasswordLabel")}{" "}
                  <span aria-hidden className="text-[var(--apple-red)]">*</span>
                </label>
                <div className="relative mt-1.5">
                  <input
                    required
                    type={showCreatePassword ? "text" : "password"}
                    className={`${input} pr-10`}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t("admin.employeesPasswordHint")}
                  />
                  <button
                    type="button"
                    className="absolute inset-y-0 right-1.5 inline-flex h-7 w-7 items-center justify-center self-center rounded-md border-0 bg-transparent p-0 text-[var(--apple-label-secondary)] outline-none transition-colors hover:bg-[var(--fill-tertiary)] hover:text-[var(--foreground)]"
                    onClick={() => setShowCreatePassword((prev) => !prev)}
                    aria-label={passwordVisibilityLabel}
                    title={passwordVisibilityLabel}
                  >
                    {showCreatePassword ? (
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden>
                        <path
                          d="M3 3l18 18M10.73 10.73A3 3 0 0013.27 13.27M9.88 5.09A10.94 10.94 0 0112 5c5.05 0 9.27 3.11 10.5 7.5a11.79 11.79 0 01-4.21 5.95M6.61 6.61A11.8 11.8 0 001.5 12.5 11.77 11.77 0 005.84 18.62"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden>
                        <path
                          d="M1.5 12.5C2.73 8.11 6.95 5 12 5s9.27 3.11 10.5 7.5C21.27 16.89 17.05 20 12 20S2.73 16.89 1.5 12.5z"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <circle cx="12" cy="12.5" r="3" stroke="currentColor" strokeWidth="1.6" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>
              <div className={canEditRoles ? undefined : "sm:col-span-2"}>
                <label className={label}>{t("admin.employeesDepartmentLabel")}</label>
                <select
                  className={`${select} mt-1.5`}
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                >
                  <option value="">
                    {t("admin.employeesDepartmentUnassigned")}
                  </option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              {canEditRoles ? (
                <div>
                  <label className={label}>{t("admin.employeesRoleLabel")}</label>
                  <select
                    className={`${select} mt-1.5`}
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as Role)}
                  >
                    {assignableRoles.map((r) => (
                      <option key={r} value={r}>
                        {roleLabel(r)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div>
                <span className={`${label} invisible`} aria-hidden>
                  {t("admin.employeesAddButton")}
                </span>
                <button
                  type="submit"
                  className={`${btnPrimary} mt-1.5 w-full`}
                >
                  {t("admin.employeesAddButton")}
                </button>
              </div>
              {error && <p className={`${errorText} sm:col-span-3`}>{error}</p>}
              {addSuccess && <p className={`${successText} sm:col-span-3`}>{addSuccess}</p>}
            </form>
      </SettingsDropdownSection>

      {canBulkAdd && !noDepartments && (
        <SettingsDropdownSection
          title={t("admin.employeesBulkTitle")}
          description={t("admin.employeesBulkLead")}
          className="!border-[#1d1d1f]/40 shadow-none"
        >
          <EmployeeBulkImportPanel onImported={() => void loadAll()} />
        </SettingsDropdownSection>
      )}

      <SettingsDropdownSection
        title={t("admin.employeesListTitle")}
        defaultOpen
        className="!border-[#1d1d1f]/40 shadow-none"
      >
        {canEditProfile && (
          <EmployeeWorkScheduleBulkBar
            selectedCount={selectedIds.size}
            shiftPresets={shiftPresets}
            companyDefault={companyDefault}
            allowFreePunchMode={companyFreePunchEnabled}
            onApply={bulkApplySchedule}
            onClearSelection={() => setSelectedIds(new Set())}
            onDeleteSelected={openBulkDeleteConfirm}
            deleteBusy={deleteBusy}
          />
        )}
        {rowError && <p className={`mb-3 ${errorText}`}>{rowError}</p>}

        <div className="min-w-0">
          <div className={tableToolbar}>
            <div className={`${searchFiltersRow} w-full`}>
              <div className={`${searchFieldCol} ${searchFieldWrap}`}>
                <label className={label} htmlFor="employees-search">
                  {t("admin.employeesSearchLabel")}
                </label>
                <input
                  id="employees-search"
                  type="search"
                  className={input}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("admin.employeesSearchPlaceholder")}
                  autoComplete="off"
                />
              </div>
              <div className={`${searchFieldCol} min-w-[10rem] sm:min-w-[12rem]`}>
                <label className={label} htmlFor="employees-dept-filter">
                  {t("admin.employeesDepartmentFilter")}
                </label>
                <select
                  id="employees-dept-filter"
                  className={select}
                  value={departmentFilterId}
                  onChange={(e) => setDepartmentFilterId(e.target.value)}
                >
                  <option value="">{t("admin.employeesDepartmentAll")}</option>
                  <option value="__none__">{t("admin.employeesDepartmentUnassigned")}</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              {(searchQuery.trim() || departmentFilterId) && (
                <button
                  type="button"
                  className={`${btnSecondary} self-end`}
                  onClick={() => {
                    setSearchQuery("");
                    setDepartmentFilterId("");
                  }}
                >
                  {t("admin.employeesSearchClear")}
                </button>
              )}
              <div className="ml-auto flex items-end gap-2">
                <button
                  type="button"
                  className={listViewMode === "all" ? btnPrimary : btnSecondary}
                  onClick={() => setListViewMode("all")}
                >
                  {t("admin.employeesViewAll")}
                </button>
                <button
                  type="button"
                  className={listViewMode === "paged" ? btnPrimary : btnSecondary}
                  onClick={() => setListViewMode("paged")}
                >
                  {t("admin.employeesViewPaged")}
                </button>
              </div>
            </div>
            {paidSeatLine && (
              <p className="mt-3 text-[0.8125rem] font-medium leading-relaxed text-[var(--apple-label-secondary)]">
                {paidSeatLine}
                {seatInfo && seatInfo.billable >= seatInfo.limit ? (
                  <span className="text-[var(--apple-orange)]">
                    {" "}
                    {t("admin.employeesPaidSeatAtLimit")}
                  </span>
                ) : null}
              </p>
            )}
            {employees.some((e) => e.loginEligible !== undefined) && (
              <p className={`${paidSeatLine ? "mt-1" : "mt-3"} text-[0.8125rem] ${hint}`}>
                {t("admin.employeesLoginStatusHint")}
              </p>
            )}
          </div>

          {employees.length === 0 ? (
            <p className={`px-5 py-8 sm:px-6 ${emptyStateCompact}`}>{t("admin.employeesEmpty")}</p>
          ) : filteredEmployees.length === 0 ? (
            <p className={`px-5 py-8 sm:px-6 ${emptyStateCompact}`}>
              {t("admin.employeesSearchNoResults")}
            </p>
          ) : (
            <EmployeeListTable
            employees={visibleEmployees}
            rowNumberStart={visibleRowStart}
            departments={departments}
            canEditProfile={canEditProfile}
            canEditRoles={canEditRoles}
            callerRole={callerRole}
            callerUserId={callerUserId}
            assignableRoles={assignableRoles}
            rowBusyId={rowBusyId}
            passwordEditId={passwordEditId}
            passwordDraft={passwordDraft}
            onPasswordDraftChange={setPasswordDraft}
            onPasswordEditStart={(empId) => {
              setPasswordEditId(empId);
              setPasswordDraft("");
              setRowError(null);
            }}
            onPasswordEditFinish={(empId) => void finishPasswordEdit(empId)}
            onPasswordEditCancel={() => {
              setPasswordEditId(null);
              setPasswordDraft("");
            }}
            onSaveName={(emp, value) => void saveName(emp, value)}
            onSaveEmail={(emp, value) => void saveEmail(emp, value)}
            onSaveExternalEmployeeId={(emp, value) => void saveExternalEmployeeId(emp, value)}
            onChangeRole={(emp, role) => void changeRole(emp, role)}
            onChangeDepartment={(empId, deptId) => void changeDepartment(empId, deptId)}
            onDelete={(emp) => void deleteEmployee(emp)}
            deleteDisabledReason={deleteDisabledReason}
            roleLabel={roleLabel}
            canEditSchedule={canEditProfile}
            onEditSchedule={openScheduleModal}
            selectedIds={canEditProfile ? selectedIds : undefined}
            onToggleSelect={canEditProfile ? toggleSelect : undefined}
            onToggleSelectAll={canEditProfile ? toggleSelectAll : undefined}
            onChangeTeamLeader={canEditProfile ? changeTeamLeader : undefined}
            onChangePunchWithoutFace={
              canEditProfile && companyFaceRecognitionEnabled ? changePunchWithoutFace : undefined
            }
          />
          )}

          {filteredEmployees.length > 0 && listViewMode === "paged" && (
            <div className="mt-3 pb-3 flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                className={btnSecondary}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage <= 1}
              >
                {t("admin.employeesPagePrev")}
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
                <button
                  key={page}
                  type="button"
                  className={page === currentPage ? btnPrimary : btnSecondary}
                  onClick={() => setCurrentPage(page)}
                >
                  {page}
                </button>
              ))}
              <button
                type="button"
                className={btnSecondary}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage >= totalPages}
              >
                {t("admin.employeesPageNext")}
              </button>
            </div>
          )}
        </div>
      </SettingsDropdownSection>

      <EmployeeWorkScheduleModal
        open={scheduleModalOpen}
        employee={scheduleModalEmp}
        shiftPresets={shiftPresets}
        companyDefault={companyDefault}
        allowFreePunchMode={companyFreePunchEnabled}
        onClose={() => {
          setScheduleModalOpen(false);
          setScheduleModalEmp(null);
        }}
        onSaved={() => void loadEmployees()}
      />

      <DepartmentManagerModal
        open={deptModalOpen}
        onClose={() => setDeptModalOpen(false)}
        onChanged={() => void loadAll()}
      />

      <AppleConfirmDialog
        open={deleteTarget != null || (bulkDeleteIds?.length ?? 0) > 0}
        title={
          deleteTarget && !deleteTarget.leftAt
            ? t("admin.employeesResignConfirmTitle")
            : t("admin.employeesDeleteConfirmTitle")
        }
        message={
          deleteTarget
            ? (deleteTarget.leftAt
                ? t("admin.employeesDeleteConfirmMessage")
                : t("admin.employeesResignConfirmMessage")
              ).replace("{name}", deleteTarget.name)
            : t("admin.empScheduleBulkDeleteConfirm").replace(
                "{count}",
                String(bulkDeleteIds?.length ?? 0)
              )
        }
        confirmLabel={
          deleteTarget && !deleteTarget.leftAt
            ? t("admin.employeesResignConfirmAction")
            : t("admin.employeesDeleteConfirmAction")
        }
        cancelLabel={t("common.cancel")}
        destructive
        loading={deleteBusy}
        onConfirm={() =>
          void (deleteTarget ? confirmDeleteEmployee() : confirmBulkDeleteEmployees())
        }
        onCancel={() => {
          if (!deleteBusy) {
            setDeleteTarget(null);
            setBulkDeleteIds(null);
          }
        }}
      />
    </div>
  );
}
