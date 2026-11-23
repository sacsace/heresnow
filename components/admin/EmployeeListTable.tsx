"use client";

import type { Department } from "@/components/admin/DepartmentManagerModal";
import { useI18n } from "@/components/LanguageProvider";
import { displayEmployeeEmail } from "@/lib/employeeIdentity";
import { formatPersonDisplayName } from "@/lib/formatPersonDisplayName";
import { MIN_PASSWORD_LENGTH } from "@/lib/passwordPolicy";
import { canAssignRole, canDeleteEmployee } from "@/lib/roleHierarchy";
import { emptyStateCompact, tableHead, trDivider } from "@/lib/uiStyles";
import type { Role } from "@prisma/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type EmployeeRow = {
  id: string;
  name: string;
  externalEmployeeId?: string | null;
  user: { id: string; email: string; role: string };
  department: { id: string; name: string } | null;
  scheduleSummary?: string;
  workScheduleType?: string | null;
  shiftCode?: string | null;
  workStartTime?: string | null;
  workEndTime?: string | null;
  loginEligible?: boolean;
  loginEligibleByAdmin?: boolean;
  seatRank?: number;
  isTeamLeader?: boolean;
  punchWithoutFace?: boolean;
  leftAt?: string | Date | null;
};

const rowControl =
  "h-7 w-full rounded-[0.4375rem] bg-[var(--fill-secondary)] px-2 pr-7 text-[0.75rem] leading-none text-[var(--foreground)] outline-none transition-[box-shadow,background-color] focus:ring-2 focus:ring-[var(--apple-blue)]/25 disabled:opacity-60";
const rowControlStatic =
  "flex h-7 w-full items-center rounded-[0.4375rem] bg-[var(--fill-tertiary)] px-2 text-[0.75rem] text-[var(--apple-label-secondary)]";
const rowInput =
  "h-7 w-full min-w-0 rounded-[0.4375rem] bg-[var(--fill-secondary)] px-2 text-[0.75rem] leading-none text-[var(--foreground)] outline-none transition-[box-shadow,background-color] focus:ring-2 focus:ring-[var(--apple-blue)]/25 disabled:opacity-60";
const empTable = "w-full min-w-full text-left text-[0.8125rem] sm:text-[0.875rem]";
const empTh = "px-1.5 py-2 sm:px-2";
const empTd = "px-1.5 py-1.5 align-middle text-[var(--foreground)] sm:px-2 sm:py-2";
const empThLabel =
  "text-[0.6875rem] font-semibold leading-snug text-[var(--apple-label-secondary)] sm:text-[0.75rem]";
const empBtnDanger =
  "inline-flex h-7 touch-manipulation items-center justify-center rounded-md bg-[var(--apple-red)]/10 px-2.5 text-[0.75rem] font-medium text-[var(--apple-red)] transition-colors hover:bg-[var(--apple-red)]/16 disabled:opacity-40";

const WIDTH_STORAGE_KEY = "heresnow_employee_col_widths_v8";

type ResizableCol = "name" | "email" | "password" | "role" | "department";
type SortKey = ResizableCol;
type SortDir = "asc" | "desc";

type ColWidths = Record<ResizableCol, number> & { actions: number };

const DEFAULT_WIDTHS: ColWidths = {
  name: 96,
  email: 128,
  password: 64,
  role: 92,
  department: 88,
  actions: 56,
};

const MIN_WIDTHS: ColWidths = {
  name: 72,
  email: 96,
  password: 56,
  role: 80,
  department: 72,
  actions: 48,
};

const LOGIN_COL_WIDTH = 64;
const SCHEDULE_COL_WIDTH = 96;
const SELECT_COL_WIDTH = 44;
const TEAM_LEADER_COL_WIDTH = 44;
const PUNCH_WITHOUT_FACE_COL_WIDTH = 48;
const EXTERNAL_ID_COL_WIDTH = 72;

const ROLE_ORDER: Role[] = ["EMPLOYEE", "DOOR", "APPROVER", "HR_MANAGER", "COMPANY_ADMIN"];

function loadStoredWidths(): ColWidths {
  if (typeof window === "undefined") return DEFAULT_WIDTHS;
  try {
    const raw = localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_WIDTHS;
    const parsed = JSON.parse(raw) as Partial<ColWidths>;
    const next = { ...DEFAULT_WIDTHS };
    for (const key of Object.keys(DEFAULT_WIDTHS) as (keyof ColWidths)[]) {
      const v = parsed[key];
      if (typeof v === "number" && Number.isFinite(v)) {
        const clamped =
          key === "email" ? Math.min(v, 168) : key === "name" ? Math.min(v, 132) : v;
        next[key] = Math.max(MIN_WIDTHS[key], clamped);
      }
    }
    return next;
  } catch {
    return DEFAULT_WIDTHS;
  }
}

function compareString(a: string, b: string, locale: string) {
  return a.localeCompare(b, locale);
}

function roleSortIndex(role: string) {
  const i = ROLE_ORDER.indexOf(role as Role);
  return i < 0 ? 99 : i;
}

type Props = {
  employees: EmployeeRow[];
  rowNumberStart?: number;
  departments: Department[];
  canEditProfile: boolean;
  canEditRoles: boolean;
  callerRole: Role | null;
  callerUserId: string | null;
  assignableRoles: Role[];
  rowBusyId: string | null;
  passwordEditId: string | null;
  passwordDraft: string;
  onPasswordDraftChange: (value: string) => void;
  onPasswordEditStart: (empId: string) => void;
  onPasswordEditFinish: (empId: string) => void;
  onPasswordEditCancel: () => void;
  onSaveName: (emp: EmployeeRow, value: string) => void;
  onSaveEmail: (emp: EmployeeRow, value: string) => void;
  onSaveExternalEmployeeId?: (emp: EmployeeRow, value: string) => void;
  onChangeRole: (emp: EmployeeRow, role: Role) => void;
  onChangeDepartment: (empId: string, deptId: string) => void;
  onDelete: (emp: EmployeeRow) => void;
  deleteDisabledReason: (emp: EmployeeRow, isSelf: boolean) => string | undefined;
  roleLabel: (role: string) => string;
  onChangeTeamLeader?: (emp: EmployeeRow, isTeamLeader: boolean) => void;
  onChangePunchWithoutFace?: (emp: EmployeeRow, punchWithoutFace: boolean) => void;
  canEditSchedule?: boolean;
  onEditSchedule?: (emp: EmployeeRow) => void;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onToggleSelectAll?: () => void;
};

export function EmployeeListTable({
  employees,
  rowNumberStart = 0,
  departments,
  canEditProfile,
  canEditRoles,
  callerRole,
  callerUserId,
  assignableRoles,
  rowBusyId,
  passwordEditId,
  passwordDraft,
  onPasswordDraftChange,
  onPasswordEditStart,
  onPasswordEditFinish,
  onPasswordEditCancel,
  onSaveName,
  onSaveEmail,
  onSaveExternalEmployeeId,
  onChangeRole,
  onChangeDepartment,
  onDelete,
  deleteDisabledReason,
  roleLabel,
  onChangeTeamLeader,
  onChangePunchWithoutFace,
  canEditSchedule = false,
  onEditSchedule,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
}: Props) {
  const { t, locale } = useI18n();
  const dl = locale === "en" ? "en-US" : "ko-KR";
  const [widths, setWidths] = useState<ColWidths>(DEFAULT_WIDTHS);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const resizeRef = useRef<{ col: ResizableCol; startX: number; startW: number } | null>(null);

  useEffect(() => {
    setWidths(loadStoredWidths());
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, JSON.stringify(widths));
    } catch {
      /* ignore */
    }
  }, [widths]);

  const sortedEmployees = useMemo(() => {
    const arr = [...employees];
    arr.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = compareString(a.name, b.name, dl);
          break;
        case "email":
          cmp = compareString(a.user.email, b.user.email, dl);
          break;
        case "role":
          cmp = roleSortIndex(a.user.role) - roleSortIndex(b.user.role);
          break;
        case "department":
          cmp = compareString(a.department?.name ?? "", b.department?.name ?? "", dl);
          break;
        case "password":
          cmp = 0;
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return arr;
  }, [employees, sortKey, sortDir, dl]);

  function toggleSort(key: SortKey) {
    if (key === "password") return;
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  const startResize = useCallback((col: ResizableCol, clientX: number) => {
    resizeRef.current = { col, startX: clientX, startW: widths[col] };
  }, [widths]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      const delta = e.clientX - r.startX;
      setWidths((prev) => ({
        ...prev,
        [r.col]: Math.max(MIN_WIDTHS[r.col], r.startW + delta),
      }));
    };
    const onUp = () => {
      resizeRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const sortArrow = (key: SortKey) => {
    if (key === "password") return null;
    if (sortKey !== key) {
      return (
        <span aria-hidden className="ml-1 text-[var(--apple-label-tertiary)] opacity-50">
          ↕
        </span>
      );
    }
    return (
      <span aria-hidden className="ml-1 text-[var(--apple-blue)]">
        {sortDir === "asc" ? "▲" : "▼"}
      </span>
    );
  };

  const fixedHeaderCell = (
    label: string,
    _minWidth: number,
    opts?: { align?: "left" | "center"; title?: string; wrap?: boolean }
  ) => (
    <th
      className={`${empTh} ${opts?.align === "center" ? "text-center" : "text-left"}`}
      title={opts?.title ?? label}
    >
      <span
        className={`block leading-tight ${empThLabel} ${
          opts?.wrap ? "whitespace-normal break-keep px-0.5" : "whitespace-nowrap"
        }`}
      >
        {label}
      </span>
    </th>
  );

  const headerCell = (key: SortKey, label: string, resizable: boolean) => (
    <th
      key={key}
      className={`${empTh} relative select-none text-left`}
      aria-sort={
        key !== "password" && sortKey === key
          ? sortDir === "asc"
            ? "ascending"
            : "descending"
          : "none"
      }
    >
      {key === "password" ? (
        <span className={`block whitespace-nowrap pr-2 ${empThLabel}`}>{label}</span>
      ) : (
        <button
          type="button"
          onClick={() => toggleSort(key)}
          className={`inline-flex items-center whitespace-nowrap pr-4 ${empThLabel} hover:text-[var(--foreground)]`}
        >
          {label}
          {sortArrow(key)}
        </button>
      )}
      {resizable && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("admin.employeesResizeColumn")}
          className="absolute right-0 top-0 z-10 h-full w-2 translate-x-1/2 cursor-col-resize touch-none hover:bg-[var(--apple-blue)]/25 active:bg-[var(--apple-blue)]/40"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            startResize(key, e.clientX);
          }}
        />
      )}
    </th>
  );

  if (employees.length === 0) {
    return <p className={emptyStateCompact}>{t("admin.employeesEmpty")}</p>;
  }

  const showSelect = Boolean(onToggleSelect && selectedIds);
  const showLoginStatus = employees.some((e) => e.loginEligible !== undefined);
  const allSelected =
    showSelect && employees.length > 0 && employees.every((e) => selectedIds!.has(e.id));

  const tableWeight =
    widths.name +
    widths.email +
    EXTERNAL_ID_COL_WIDTH +
    widths.role +
    widths.department +
    widths.password +
    widths.actions +
    SCHEDULE_COL_WIDTH +
    (showSelect ? SELECT_COL_WIDTH : 0) +
    (showLoginStatus ? LOGIN_COL_WIDTH : 0) +
    (onChangeTeamLeader ? TEAM_LEADER_COL_WIDTH : 0) +
    (onChangePunchWithoutFace ? PUNCH_WITHOUT_FACE_COL_WIDTH : 0);

  const colPct = (px: number) => `${(px / tableWeight) * 100}%`;

  return (
    <div className="w-full min-w-0 overflow-x-hidden">
      <table className={empTable} style={{ tableLayout: "fixed", width: "100%" }}>
        <colgroup>
          {showSelect && <col style={{ width: colPct(SELECT_COL_WIDTH) }} />}
          <col style={{ width: colPct(widths.name) }} />
          <col style={{ width: colPct(widths.email) }} />
          <col style={{ width: colPct(EXTERNAL_ID_COL_WIDTH) }} />
          <col style={{ width: colPct(widths.role) }} />
          <col style={{ width: colPct(widths.department) }} />
          {showLoginStatus && <col style={{ width: colPct(LOGIN_COL_WIDTH) }} />}
          {onChangeTeamLeader && <col style={{ width: colPct(TEAM_LEADER_COL_WIDTH) }} />}
          {onChangePunchWithoutFace && (
            <col style={{ width: colPct(PUNCH_WITHOUT_FACE_COL_WIDTH) }} />
          )}
          <col style={{ width: colPct(SCHEDULE_COL_WIDTH) }} />
          <col style={{ width: colPct(widths.password) }} />
          <col style={{ width: colPct(widths.actions) }} />
        </colgroup>
        <thead className={tableHead}>
          <tr>
            {showSelect && (
              <th className={`${empTh} text-center`}>
                <div className="flex items-center justify-center gap-1">
                  <span
                    className="w-3.5 shrink-0 text-center text-[0.6875rem] font-medium text-[var(--apple-label-tertiary)]"
                    aria-hidden
                  >
                    #
                  </span>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={() => onToggleSelectAll?.()}
                    aria-label={t("admin.empScheduleSelectAll")}
                  />
                </div>
              </th>
            )}
            {headerCell("name", t("admin.employeesNameLabel"), true)}
            {headerCell("email", t("admin.employeesEmailLabel"), true)}
            {fixedHeaderCell(t("admin.employeesExternalIdLabel"), EXTERNAL_ID_COL_WIDTH, {
              title: t("admin.employeesExternalIdHint"),
            })}
            {headerCell("role", t("admin.employeesRoleLabel"), true)}
            {headerCell("department", t("admin.employeesDepartmentLabel"), true)}
            {showLoginStatus &&
              fixedHeaderCell(t("admin.employeesLoginStatusCol"), LOGIN_COL_WIDTH, {
                align: "center",
              })}
            {onChangeTeamLeader &&
              fixedHeaderCell(t("admin.employeesTeamLeaderColShort"), TEAM_LEADER_COL_WIDTH, {
                align: "center",
                title: t("admin.employeesTeamLeaderCol"),
                wrap: true,
              })}
            {onChangePunchWithoutFace &&
              fixedHeaderCell(
                t("admin.employeesPunchWithoutFaceColShort"),
                PUNCH_WITHOUT_FACE_COL_WIDTH,
                {
                  align: "center",
                  title: t("admin.employeesPunchWithoutFaceCol"),
                  wrap: true,
                }
              )}
            {fixedHeaderCell(
              locale === "en" ? t("admin.empScheduleColShort") : t("admin.empScheduleCol"),
              SCHEDULE_COL_WIDTH,
              { title: t("admin.empScheduleCol") }
            )}
            {headerCell("password", t("admin.employeesPasswordColLabel"), true)}
            <th className={`${empTh} text-center`}>
              <span className={`block whitespace-nowrap ${empThLabel}`}>
                {t("admin.employeesColActions")}
              </span>
            </th>
          </tr>
        </thead>
        <tbody className="border-b border-[var(--separator)]">
          {sortedEmployees.map((e, rowIndex) => {
            const isSelf = callerUserId != null && e.user.id === callerUserId;
            const canEditThisRole =
              canEditRoles &&
              !isSelf &&
              assignableRoles.some((r) => canAssignRole(callerRole, e.user.role, r));
            const isBusy = rowBusyId === e.id;
            const canDeleteThis =
              canEditProfile && canDeleteEmployee(callerRole, e.user.role, isSelf);
            const deleteTitle = deleteDisabledReason(e, isSelf);
            const editingPassword = passwordEditId === e.id;

            return (
              <tr key={e.id} className={trDivider}>
                {showSelect && (
                  <td className={`${empTd} text-center`}>
                    <div className="flex items-center justify-center gap-1.5">
                      <span
                        className="w-4 shrink-0 text-right tabular-nums text-[0.6875rem] text-[var(--apple-label-tertiary)]"
                        aria-hidden
                      >
                        {rowNumberStart + rowIndex + 1}
                      </span>
                      <input
                        type="checkbox"
                        checked={selectedIds!.has(e.id)}
                        onChange={() => onToggleSelect?.(e.id)}
                        disabled={isBusy}
                        aria-label={t("admin.empScheduleSelectRow").replace("{name}", e.name)}
                      />
                    </div>
                  </td>
                )}
                <td className={empTd}>
                  {canEditProfile ? (
                    <input
                      className={`${rowInput} font-medium`}
                      defaultValue={formatPersonDisplayName(e.name)}
                      key={`name-${e.id}-${e.name}`}
                      disabled={isBusy}
                      aria-label={t("admin.employeesNameLabel")}
                      onBlur={(ev) =>
                        onSaveName(e, formatPersonDisplayName(ev.target.value))
                      }
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter") ev.currentTarget.blur();
                      }}
                    />
                  ) : (
                    <p className={`${rowControlStatic} truncate font-medium`}>
                      {formatPersonDisplayName(e.name)}
                      {e.leftAt ? (
                        <span className="ml-1.5 inline-flex shrink-0 rounded bg-[var(--apple-label-tertiary)]/15 px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--apple-label-secondary)]">
                          {t("admin.employeesResignedBadge")}
                        </span>
                      ) : null}
                    </p>
                  )}
                </td>
                <td className={empTd}>
                  {canEditProfile ? (
                    <input
                      type="email"
                      autoComplete="off"
                      className={`${rowInput} truncate`}
                      defaultValue={displayEmployeeEmail(e.user.email)}
                      key={`email-${e.id}-${e.user.email}`}
                      disabled={isBusy}
                      title={displayEmployeeEmail(e.user.email) || undefined}
                      placeholder={t("admin.employeesEmailOptionalPlaceholder")}
                      aria-label={t("admin.employeesEmailLabel")}
                      onBlur={(ev) => onSaveEmail(e, ev.target.value)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter") ev.currentTarget.blur();
                      }}
                    />
                  ) : (
                    <p
                      className={`${rowControlStatic} truncate`}
                      title={displayEmployeeEmail(e.user.email) || undefined}
                    >
                      {displayEmployeeEmail(e.user.email) || "—"}
                    </p>
                  )}
                </td>
                <td className={empTd}>
                  {canEditProfile && onSaveExternalEmployeeId ? (
                    <input
                      type="text"
                      autoComplete="off"
                      className={`${rowInput} truncate`}
                      defaultValue={e.externalEmployeeId ?? ""}
                      key={`ext-${e.id}-${e.externalEmployeeId ?? ""}`}
                      disabled={isBusy}
                      maxLength={80}
                      title={e.externalEmployeeId ?? undefined}
                      aria-label={t("admin.employeesExternalIdLabel")}
                      onBlur={(ev) => onSaveExternalEmployeeId(e, ev.target.value)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter") ev.currentTarget.blur();
                      }}
                    />
                  ) : (
                    <p
                      className={`${rowControlStatic} truncate`}
                      title={e.externalEmployeeId ?? undefined}
                    >
                      {e.externalEmployeeId?.trim() ? e.externalEmployeeId : "—"}
                    </p>
                  )}
                </td>
                <td className={empTd}>
                  {canEditThisRole ? (
                    <select
                      className={`auth-select-field ${rowControl}`}
                      value={e.user.role}
                      disabled={isBusy}
                      aria-label={t("admin.employeesRoleLabel")}
                      onChange={(ev) => onChangeRole(e, ev.target.value as Role)}
                    >
                      {[
                        e.user.role as Role,
                        ...assignableRoles.filter((r) => r !== e.user.role),
                      ].map((r) => (
                        <option
                          key={r}
                          value={r}
                          disabled={
                            !canAssignRole(callerRole, e.user.role, r) && r !== e.user.role
                          }
                        >
                          {roleLabel(r)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={`${rowControlStatic} truncate`}>{roleLabel(e.user.role)}</span>
                  )}
                </td>
                <td className={empTd}>
                  <select
                    className={`auth-select-field ${rowControl}`}
                    value={e.department?.id ?? ""}
                    disabled={isBusy || !canEditProfile}
                    aria-label={t("admin.employeesDepartmentLabel")}
                    onChange={(ev) => onChangeDepartment(e.id, ev.target.value)}
                  >
                    <option value="">{t("admin.employeesDepartmentNone")}</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </td>
                {showLoginStatus && (
                  <td className={`${empTd} text-center`}>
                    {e.leftAt ? (
                      <span
                        className="inline-flex rounded-md bg-[var(--apple-label-tertiary)]/15 px-1.5 py-0.5 text-[0.6875rem] font-medium leading-none text-[var(--apple-label-secondary)] sm:px-2 sm:text-[0.75rem]"
                        title={t("admin.employeesResignedBadge")}
                      >
                        {t("admin.employeesResignedBadge")}
                      </span>
                    ) : e.loginEligible ? (
                      <span
                        className="inline-flex max-w-full truncate rounded-md bg-[var(--apple-green)]/12 px-1.5 py-0.5 text-[0.6875rem] font-medium leading-none text-[var(--apple-green-dark)] sm:px-2 sm:text-[0.75rem]"
                        title={
                          e.loginEligibleByAdmin
                            ? e.user.role === "DOOR"
                              ? t("admin.employeesLoginEligibleDoor")
                              : t("admin.employeesLoginEligibleAdmin")
                            : e.seatRank != null
                              ? `${t("admin.employeesLoginEligible")} #${e.seatRank}`
                              : t("admin.employeesLoginEligible")
                        }
                      >
                        {e.loginEligibleByAdmin
                          ? e.user.role === "DOOR"
                            ? locale === "en"
                              ? t("admin.employeesLoginEligibleDoorShort")
                              : t("admin.employeesLoginEligibleDoor")
                            : locale === "en"
                              ? t("admin.employeesLoginEligibleAdminShort")
                              : t("admin.employeesLoginEligibleAdmin")
                          : t("admin.employeesLoginEligible")}
                      </span>
                    ) : (
                      <span
                        className="inline-flex rounded-md bg-[var(--apple-red)]/10 px-1.5 py-0.5 text-[0.6875rem] font-medium leading-none text-[var(--apple-red)] sm:px-2 sm:text-[0.75rem]"
                        title={t("admin.employeesLoginIneligible")}
                      >
                        {t("admin.employeesLoginIneligible")}
                      </span>
                    )}
                  </td>
                )}
                {onChangeTeamLeader && (
                  <td className={`${empTd} text-center`}>
                    {canEditProfile ? (
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--apple-blue)]"
                        checked={Boolean(e.isTeamLeader)}
                        disabled={isBusy}
                        aria-label={t("admin.employeesTeamLeaderLabel").replace("{name}", e.name)}
                        onChange={(ev) => onChangeTeamLeader(e, ev.target.checked)}
                      />
                    ) : e.isTeamLeader ? (
                      <span className="text-[0.75rem] text-[var(--apple-label-secondary)]">✓</span>
                    ) : null}
                  </td>
                )}
                {onChangePunchWithoutFace && (
                  <td className={`${empTd} text-center`}>
                    {canEditProfile && e.user.role !== "DOOR" ? (
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--apple-blue)]"
                        checked={Boolean(e.punchWithoutFace)}
                        disabled={isBusy}
                        aria-label={t("admin.employeesPunchWithoutFaceLabel").replace(
                          "{name}",
                          e.name
                        )}
                        onChange={(ev) => onChangePunchWithoutFace(e, ev.target.checked)}
                      />
                    ) : e.punchWithoutFace ? (
                      <span className="text-[0.75rem] text-[var(--apple-label-secondary)]">✓</span>
                    ) : null}
                  </td>
                )}
                <td className={empTd}>
                  <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-1.5">
                    <span className="min-w-0 truncate text-[0.6875rem] text-[var(--apple-label-secondary)] sm:text-[0.75rem]">
                      {e.scheduleSummary ?? "—"}
                    </span>
                    {canEditSchedule && onEditSchedule && (
                      <button
                        type="button"
                        className="shrink-0 self-start text-[0.6875rem] font-medium text-[var(--apple-blue)] hover:underline sm:text-[0.75rem]"
                        disabled={isBusy}
                        onClick={() => onEditSchedule(e)}
                      >
                        {t("admin.empScheduleEdit")}
                      </button>
                    )}
                  </div>
                </td>
                <td className={`${empTd} text-center`}>
                  {canEditProfile ? (
                    editingPassword ? (
                      <input
                        type="password"
                        minLength={MIN_PASSWORD_LENGTH}
                        autoComplete="new-password"
                        autoFocus
                        className={`${rowInput} min-w-[7rem]`}
                        placeholder="····"
                        value={passwordDraft}
                        disabled={isBusy}
                        aria-label={t("admin.employeesPasswordLabel")}
                        onChange={(ev) => onPasswordDraftChange(ev.target.value)}
                        onBlur={() => onPasswordEditFinish(e.id)}
                        onKeyDown={(ev) => {
                          if (ev.key === "Enter") {
                            ev.preventDefault();
                            onPasswordEditFinish(e.id);
                          }
                          if (ev.key === "Escape") onPasswordEditCancel();
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[0.4375rem] bg-[var(--fill-secondary)] text-[0.875rem] text-[var(--apple-label-secondary)] transition-colors hover:bg-[var(--fill-secondary-hover)] disabled:opacity-60"
                        disabled={isBusy}
                        title={t("admin.employeesPasswordReset")}
                        aria-label={t("admin.employeesPasswordReset")}
                        onClick={() => onPasswordEditStart(e.id)}
                      >
                        ···
                      </button>
                    )
                  ) : (
                    <span
                      className="inline-flex h-7 w-7 items-center justify-center text-[0.875rem] text-[var(--apple-label-tertiary)]"
                      aria-hidden
                    >
                      ···
                    </span>
                  )}
                </td>
                <td className={`${empTd} text-center`}>
                  {canEditProfile ? (
                    <button
                      type="button"
                      className={`${empBtnDanger} whitespace-nowrap`}
                      disabled={!canDeleteThis || isBusy}
                      title={
                        e.leftAt
                          ? deleteTitle
                          : t("admin.employeesResignConfirmMessage").replace("{name}", e.name)
                      }
                      onClick={() => {
                        if (canDeleteThis) onDelete(e);
                      }}
                    >
                      {e.leftAt ? t("admin.employeesDelete") : t("admin.employeesResign")}
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
