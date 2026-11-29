"use client";

import dynamic from "next/dynamic";
import { useI18n } from "@/components/LanguageProvider";
import {
  inclusiveDayCount,
  type MonthlyEmployeeRow,
} from "@/lib/adminMonthlyAttendance";
import { formatPersonDisplayName } from "@/lib/formatPersonDisplayName";
import {
  btnIcon,
  btnSecondary,
  groupedCard,
  inputCompact,
  label,
  link,
  pageSubtitle,
  sectionLabel,
  selectSm,
} from "@/lib/uiStyles";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

const AdminDayAttendanceMap = dynamic(() =>
  import("@/components/admin/AdminDayAttendanceMap").then((module) => module.AdminDayAttendanceMap)
);
const MonthlyEmployeeDetailModal = dynamic(() =>
  import("@/components/admin/MonthlyEmployeeDetailModal").then((module) => module.MonthlyEmployeeDetailModal)
);

type DepartmentOption = { id: string; name: string };

type ApiPayload = {
  page: number;
  pageCount: number;
  checkInDates: string[];
  year: number;
  month: number;
  from?: string | null;
  to?: string | null;
  timezone: string;
  workDays?: string | null;
  daysInMonth: number;
  dayKeys?: string[];
  departments?: DepartmentOption[];
  viewerDepartmentId?: string | null;
  effectiveDepartmentId?: string | null;
  canSelectDepartment?: boolean;
  summary: {
    employeeCount: number;
    completeDays: number;
    partialDays: number;
    pendingDays: number;
  };
  rows: MonthlyEmployeeRow[];
};

function cellState(d: MonthlyEmployeeRow["days"][number]) {
  if (!d.checkIn && !d.checkOut) return "empty" as const;
  if (d.pending) return "pending" as const;
  if (d.checkIn && d.checkOut && !d.incomplete) return "complete" as const;
  return "partial" as const;
}

type Props = {
  /** SUPER_ADMIN이 다른 회사의 대시보드를 볼 때만 지정. 미지정 시 세션 회사 사용. */
  companyId?: string;
  /** 하단 "전체 보기" 링크 숨김 (super 컨텍스트에선 admin/attendance 라우트가 의미 없음) */
  hideViewAllLink?: boolean;
};

export function MonthlyAttendanceOverview({ companyId, hideViewAllLink }: Props = {}) {
  const { t, locale } = useI18n();
  const now = useMemo(() => new Date(), []);
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [data, setData] = useState<ApiPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<MonthlyEmployeeRow | null>(null);
  const [page, setPage] = useState(1);
  const [nameQuery, setNameQuery] = useState("");
  /** null = 서버 기본(본인 부서). `"all"` = 전체. */
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [canSelectDepartment, setCanSelectDepartment] = useState(true);
  const [viewerDepartmentId, setViewerDepartmentId] = useState<string | null>(null);
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");
  const [periodTooLong, setPeriodTooLong] = useState(false);

  const periodReady = Boolean(periodFrom && periodTo && periodFrom <= periodTo);
  const periodDayCount = periodReady ? inclusiveDayCount(periodFrom, periodTo) : null;
  const periodBlocked = periodReady && periodDayCount != null && periodDayCount >= 31;

  useEffect(() => {
    if (periodBlocked) {
      setPeriodTooLong(true);
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    setPeriodTooLong(false);
    setLoading(true);
    setError(null);
    const controller = new AbortController();
    let active = true;
    let timeoutId: number | undefined;
    async function load() {
      timeoutId = window.setTimeout(() => controller.abort(), 15_000);
      try {
        const qs = new URLSearchParams();
        if (companyId) qs.set("companyId", companyId);
        if (departmentId != null) qs.set("departmentId", departmentId);
        if (nameQuery.trim()) qs.set("name", nameQuery.trim());
        qs.set("page", String(page));
        if (periodReady) {
          qs.set("from", periodFrom);
          qs.set("to", periodTo);
        } else {
          qs.set("year", String(year));
          qs.set("month", String(month));
        }
        const r = await fetch(`/api/admin/dashboard/monthly?${qs.toString()}`, {
          signal: controller.signal,
        });
        const j = (await r.json().catch(() => ({}))) as ApiPayload & {
          error?: string;
          code?: string;
        };
        if (!active) return;
        if (controller.signal.aborted) throw new Error("Monthly request timed out");
        if (!r.ok) {
          setData(null);
          if (j.code === "PERIOD_TOO_LONG") {
            setPeriodTooLong(true);
            setError(null);
            return;
          }
          setError(typeof j.error === "string" ? j.error : t("admin.monthlyLoadFail"));
          return;
        }
        setData(j);
        const selectable = j.canSelectDepartment !== false;
        setCanSelectDepartment(selectable);
        setViewerDepartmentId(j.viewerDepartmentId ?? null);
      } catch {
        if (!active) return;
        setData(null);
        setError(t("admin.monthlyLoadFail"));
      } finally {
        window.clearTimeout(timeoutId);
        if (active) setLoading(false);
      }
    }
    const delay = window.setTimeout(() => void load(), nameQuery.trim() ? 250 : 0);
    return () => {
      active = false;
      window.clearTimeout(delay);
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [
    year,
    month,
    t,
    companyId,
    departmentId,
    periodReady,
    periodFrom,
    periodTo,
    periodBlocked,
    nameQuery,
    page,
  ]);

  useEffect(() => {
    setSelectedDate(null);
    setMapOpen(false);
    setSelectedEmployee(null);
  }, [year, month, departmentId, periodFrom, periodTo, nameQuery, page]);

  const viewYear = periodReady ? Number(periodFrom.slice(0, 4)) : year;
  const viewMonth = periodReady ? Number(periodFrom.slice(5, 7)) : month;

  function shiftMonth(delta: number) {
    setPage(1);
    let m = viewMonth + delta;
    let y = viewYear;
    while (m < 1) {
      m += 12;
      y -= 1;
    }
    while (m > 12) {
      m -= 12;
      y += 1;
    }
    setYear(y);
    setMonth(m);
    setPeriodFrom("");
    setPeriodTo("");
    setPeriodTooLong(false);
  }

  function resetFilters() {
    setPage(1);
    setYear(viewYear);
    setMonth(viewMonth);
    setNameQuery("");
    setDepartmentId(null);
    setPeriodFrom("");
    setPeriodTo("");
    setPeriodTooLong(false);
  }

  function onPeriodFromChange(value: string) {
    setPage(1);
    setPeriodFrom(value);
    if (periodTo && value && periodTo < value) {
      setPeriodTo(value);
    }
  }

  const monthLabel =
    locale === "en"
      ? new Date(viewYear, viewMonth - 1, 1).toLocaleDateString("en-US", { year: "numeric", month: "long" })
      : `${viewYear}년 ${viewMonth}월`;

  const visibleDayKeys = useMemo(() => {
    if (!data) return [] as string[];
    if (data.dayKeys && data.dayKeys.length > 0) return data.dayKeys;
    return data.rows[0]?.days.map((d) => d.date) ?? [];
  }, [data]);

  const filteredRows = data?.rows ?? [];
  const filteredSummary = data?.summary ?? { employeeCount: 0, completeDays: 0, partialDays: 0, pendingDays: 0 };

  const departments = data?.departments ?? [];
  const selectDepartmentValue =
    canSelectDepartment
      ? departmentId ?? data?.effectiveDepartmentId ?? "all"
      : data?.effectiveDepartmentId ?? viewerDepartmentId ?? "";
  const defaultDepartmentValue = canSelectDepartment ? "all" : (viewerDepartmentId ?? "");
  const filtersActive =
    Boolean(nameQuery.trim()) ||
    (canSelectDepartment && selectDepartmentValue !== defaultDepartmentValue) ||
    Boolean(periodFrom) ||
    Boolean(periodTo);

  function selectDate(date: string) {
    setSelectedDate(date);
    setMapOpen(true);
  }

  function dateHasCheckIn(date: string): boolean {
    return data?.checkInDates.includes(date) ?? false;
  }

  function dayHeaderLabel(date: string): string {
    const mo = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    if (periodReady) return `${mo}/${day}`;
    return String(day);
  }

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <p className={sectionLabel}>{t("admin.monthlyTitle")}</p>
          <p className={pageSubtitle}>{t("admin.monthlyLead")}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => shiftMonth(-1)}
            className={btnIcon}
            aria-label={t("admin.monthlyPrev")}
          >
            ‹
          </button>
          <span className="min-w-[8rem] text-center text-[0.9375rem] font-semibold text-[var(--foreground)]">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => shiftMonth(1)}
            className={btnIcon}
            aria-label={t("admin.monthlyNext")}
          >
            ›
          </button>
        </div>
      </div>
      <div className={`${groupedCard} !border-black p-4 sm:p-5`}>

      {/* 비밀번호/폼 확장(data-sharkid 등)이 input에 속성을 붙여도 SSR 하이드레이션 경고가 나지 않게 */}
      <div className="flex flex-wrap items-end gap-3" suppressHydrationWarning>
        <label className="min-w-[10rem] flex-1">
          <span className={label}>{t("admin.monthlySearchLabel")}</span>
          <input
            type="search"
            className={`${inputCompact} mt-1`}
            value={nameQuery}
            onChange={(e) => {
              setPage(1);
              setNameQuery(e.target.value);
            }}
            placeholder={t("admin.monthlySearchPlaceholder")}
            suppressHydrationWarning
          />
        </label>
        <label className="min-w-[9rem]">
          <span className={label}>{t("admin.monthlyDepartmentLabel")}</span>
          <select
            className={`${selectSm} mt-1 w-full`}
            value={
              canSelectDepartment
                ? selectDepartmentValue
                : selectDepartmentValue === "all"
                  ? ""
                  : selectDepartmentValue
            }
            disabled={!canSelectDepartment}
            onChange={(e) => {
              setPage(1);
              setDepartmentId(e.target.value);
            }}
            title={
              !canSelectDepartment ? t("admin.monthlyDepartmentLockedHint") : undefined
            }
            suppressHydrationWarning
          >
            {canSelectDepartment ? (
              <option value="all">{t("admin.monthlyDepartmentAll")}</option>
            ) : null}
            {!canSelectDepartment && departments.length === 0 ? (
              <option value="">{t("admin.monthlyDepartmentUnassigned")}</option>
            ) : null}
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[9rem]">
          <span className={label}>{t("admin.monthlyPeriodFrom")}</span>
          <input
            type="date"
            className={`${inputCompact} mt-1`}
            value={periodFrom}
            onChange={(e) => onPeriodFromChange(e.target.value)}
            suppressHydrationWarning
          />
        </label>
        <label className="min-w-[9rem]">
          <span className={label}>{t("admin.monthlyPeriodTo")}</span>
          <input
            type="date"
            className={`${inputCompact} mt-1`}
            value={periodTo}
            min={periodFrom || undefined}
            onChange={(e) => {
              setPage(1);
              setPeriodTo(e.target.value);
            }}
            suppressHydrationWarning
          />
        </label>
        {filtersActive ? (
          <button type="button" className={btnSecondary} onClick={resetFilters}>
            {t("admin.monthlyFiltersReset")}
          </button>
        ) : null}
      </div>

      {!periodTooLong && !periodBlocked && data && (
        <div className="mt-4 flex flex-wrap gap-3 text-xs text-[var(--apple-label-secondary)]">
          <span>
            {t("admin.monthlyEmployees")}:{" "}
            <strong className="text-[var(--foreground)]">{filteredSummary.employeeCount}</strong>
          </span>
          <span>
            {t("admin.monthlyComplete")}:{" "}
            <strong className="text-[var(--apple-green-dark)]">{filteredSummary.completeDays}</strong>
          </span>
          <span>
            {t("admin.monthlyPartial")}:{" "}
            <strong className="text-amber-700">{filteredSummary.partialDays}</strong>
          </span>
          {filteredSummary.pendingDays > 0 && (
            <span>
              {t("admin.monthlyPending")}:{" "}
              <strong className="text-amber-800">{filteredSummary.pendingDays}</strong>
            </span>
          )}
          <span className="text-[var(--apple-label-tertiary)]">({data.timezone})</span>
        </div>
      )}

      {!periodTooLong && !periodBlocked ? (
        <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-[var(--apple-label-secondary)]">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded bg-[var(--apple-green)]/20 ring-1 ring-[var(--apple-green)]/30" />
            {t("admin.monthlyLegendComplete")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded bg-[var(--apple-orange)]/20 ring-1 ring-[var(--apple-orange)]/30" />
            {t("admin.monthlyLegendPartial")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded bg-[var(--fill-secondary)] ring-1 ring-[var(--separator)]" />
            {t("admin.monthlyLegendEmpty")}
          </span>
        </div>
      ) : null}

      {periodTooLong || periodBlocked ? (
        <div className="mt-6 rounded-xl bg-[var(--fill-tertiary)] px-4 py-5 text-center sm:px-5">
          <p className="text-[0.9375rem] text-[var(--foreground)]">
            {t("admin.monthlyPeriodTooLong")}
          </p>
          {!hideViewAllLink ? (
            <Link href="/admin/attendance" className={`${link} mt-3 inline-flex`}>
              {t("admin.monthlyPeriodTooLongLink")}
            </Link>
          ) : null}
        </div>
      ) : null}

      {!periodTooLong && !periodBlocked && loading && (
        <p className="mt-6 text-[0.9375rem] text-[var(--apple-label-secondary)]">{t("common.loading")}</p>
      )}
      {!periodTooLong && !periodBlocked && error && (
        <p className="mt-6 text-sm text-[var(--apple-red)]">{error}</p>
      )}

      {!periodTooLong && !periodBlocked && !loading && !error && data && data.rows.length === 0 && (
        <p className="mt-6 text-[0.9375rem] text-[var(--apple-label-secondary)]">{t("admin.monthlyNoEmployees")}</p>
      )}

      {!periodTooLong &&
        !periodBlocked &&
        !loading &&
        !error &&
        data &&
        data.rows.length > 0 &&
        filteredRows.length === 0 && (
          <p className="mt-6 text-[0.9375rem] text-[var(--apple-label-secondary)]">
            {t("admin.monthlyFilterEmpty")}
          </p>
        )}

      {!periodTooLong && !periodBlocked && !loading && !error && filteredRows.length > 0 && (
        <div className="mt-4 -mx-1 overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--separator)] text-[var(--apple-label-secondary)]">
                <th className="sticky left-0 z-10 min-w-[7rem] bg-[var(--grouped-bg)] px-2 py-2 font-medium">
                  {t("admin.monthlyColEmployee")}
                </th>
                {visibleDayKeys.map((dateKey) => {
                  const isSelected = selectedDate === dateKey;
                  const hasIn = dateHasCheckIn(dateKey);
                  return (
                    <th key={dateKey} className="w-9 px-0.5 py-2 text-center font-normal">
                      <button
                        type="button"
                        title={dateKey}
                        disabled={!hasIn}
                        onClick={() => hasIn && selectDate(dateKey)}
                        className={
                          isSelected
                            ? "rounded-lg bg-[var(--apple-blue)]/14 px-1 py-0.5 font-semibold text-[var(--apple-blue)] ring-1 ring-[var(--apple-blue)]/30"
                            : hasIn
                              ? "rounded-lg px-1 py-0.5 text-[var(--foreground)] hover:bg-[var(--fill-tertiary)]"
                              : "cursor-default text-[var(--apple-label-tertiary)]"
                        }
                      >
                        {dayHeaderLabel(dateKey)}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row, rowIndex) => (
                <tr key={row.id} className="border-t border-[var(--separator)]">
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-[var(--grouped-bg)] px-2 py-1.5 text-[var(--foreground)]">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-5 shrink-0 text-right tabular-nums text-[0.6875rem] text-[var(--apple-label-tertiary)]"
                        aria-hidden
                      >
                        {rowIndex + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedEmployee(row)}
                        className="truncate text-left font-medium text-[var(--apple-blue)] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--apple-blue)]/40 rounded-sm"
                        title={t("admin.monthlyEmployeeDetailOpen")}
                      >
                        {formatPersonDisplayName(row.name)}
                        {row.leftAt ? (
                          <span className="ml-1.5 inline-flex shrink-0 rounded bg-[var(--apple-label-tertiary)]/15 px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--apple-label-secondary)]">
                            {t("admin.monthlyResignedBadge")}
                          </span>
                        ) : null}
                      </button>
                    </div>
                  </td>
                  {row.days.map((d) => {
                    const st = cellState(d);
                    const title = [
                      d.date,
                      d.checkIn ? `${t("admin.monthlyIn")} ${d.checkIn}` : null,
                      d.checkOut ? `${t("admin.monthlyOut")} ${d.checkOut}` : null,
                    ]
                      .filter(Boolean)
                      .join("\n");
                    const clickable = Boolean(d.checkIn);
                    return (
                      <td key={d.date} className="px-0.5 py-1 text-center" title={title}>
                        <button
                          type="button"
                          disabled={!clickable}
                          onClick={() => clickable && selectDate(d.date)}
                          className={
                            clickable
                              ? "inline-flex min-h-[1.75rem] min-w-[1.75rem] touch-manipulation items-center justify-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--apple-blue)]/40"
                              : "inline-flex min-h-[1.75rem] min-w-[1.75rem] items-center justify-center"
                          }
                        >
                        <span
                          className={
                            st === "complete"
                              ? "inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--apple-green)]/12 text-[10px] font-semibold text-[var(--apple-green-dark)] ring-1 ring-[var(--apple-green)]/20"
                              : st === "partial"
                                ? "inline-flex h-7 w-7 flex-col items-center justify-center rounded-lg bg-[var(--apple-orange)]/12 text-[9px] leading-tight text-[var(--apple-orange-dark)] ring-1 ring-[var(--apple-orange)]/20"
                                : st === "pending"
                                  ? "inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--apple-orange)]/20 text-[10px] font-semibold text-[var(--apple-orange-dark)] ring-1 ring-[var(--apple-orange)]/30"
                                  : "inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--fill-tertiary)] text-[var(--apple-label-tertiary)]"
                          }
                        >
                          {st === "complete" && "✓"}
                          {st === "partial" && (
                            <>
                              <span>{d.checkIn ? t("admin.monthlyInMark") : "·"}</span>
                              <span>{d.checkOut ? t("admin.monthlyOutMark") : "·"}</span>
                            </>
                          )}
                          {st === "pending" && "!"}
                          {st === "empty" && "·"}
                        </span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs">
        <p className="text-[var(--apple-label-secondary)]">{t("admin.monthlyMapSelectDay")}</p>
        <div className="flex flex-wrap items-center gap-3">
          {selectedDate && dateHasCheckIn(selectedDate) && (
            <button
              type="button"
              onClick={() => setMapOpen((v) => !v)}
              className={link}
            >
              {mapOpen ? t("admin.monthlyMapClose") : t("admin.monthlyViewOnMap")}
              {selectedDate ? ` (${selectedDate})` : ""}
            </button>
          )}
          {!hideViewAllLink && (
            <Link href="/admin/attendance" className={link}>
              {t("admin.monthlyViewAll")}
            </Link>
          )}
        </div>
      </div>

      {data && !loading && data.pageCount > 1 && (
        <nav aria-label={t("admin.monthlyPagination")} className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button type="button" className={btnSecondary} disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>
            {t("admin.monthlyPreviousPage")}
          </button>
          <span className="text-sm tabular-nums">{data.page} / {data.pageCount}</span>
          <button type="button" className={btnSecondary} disabled={data.page >= data.pageCount} onClick={() => setPage(data.page + 1)}>
            {t("admin.monthlyNextPage")}
          </button>
        </nav>
      )}

      {selectedEmployee && (
        <MonthlyEmployeeDetailModal
          open
          onClose={() => setSelectedEmployee(null)}
          employee={selectedEmployee}
          monthLabel={monthLabel}
          workDays={data?.workDays ?? null}
          timeZone={data?.timezone}
        />
      )}

      {mapOpen && selectedDate && (
        <section className="mt-6 rounded-xl bg-[var(--fill-tertiary)] p-4 sm:p-5">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">
            {t("admin.monthlyMapTitle")} — {selectedDate}
          </h3>
          <p className="mt-1 text-xs text-[var(--apple-label-secondary)]">{t("admin.monthlyMapLead")}</p>
          <AdminDayAttendanceMap
            key={`${selectedDate}-${companyId ?? "self"}-${selectDepartmentValue}`}
            date={selectedDate}
            companyId={companyId}
            departmentId={selectDepartmentValue}
            className="mt-4"
          />
        </section>
      )}
      </div>
    </section>
  );
}
