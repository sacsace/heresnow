export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { auth } from "@/auth";
import {
  buildMonthlyRows,
  buildRowsForDayKeys,
  dayRangeUtc,
  daysInMonth,
  enumerateDayKeys,
  inclusiveDayCount,
  isYmd,
  monthRangeUtc,
} from "@/lib/adminMonthlyAttendance";
import { resolveAdminDepartmentScope } from "@/lib/adminDepartmentScope";
import { applyPendingAutoCheckOutsForCompany } from "@/lib/autoCheckOut";
import { DEFAULT_COMPANY_TIMEZONE } from "@/lib/companyTimezones";
import {
  ATTENDANCE_EXCLUDED_ROLES,
  employeeAttendanceListWhere,
} from "@/lib/employeeActive";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";

const MAX_DASHBOARD_RANGE_DAYS = 30;
const PAGE_SIZE = 50;

function parseYearMonth(url: URL): { year: number; month: number } | null {
  const y = Number(url.searchParams.get("year"));
  const m = Number(url.searchParams.get("month"));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return null;
  if (!Number.isInteger(m) || m < 1 || m > 12) return null;
  return { year: y, month: m };
}

export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const role = session.user.role;
  if (
    role !== "COMPANY_ADMIN" &&
    role !== "HR_MANAGER" &&
    role !== "APPROVER" &&
    role !== "SUPER_ADMIN"
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  let companyId = session.user.companyId;
  if (role === "SUPER_ADMIN") {
    const q = url.searchParams.get("companyId");
    if (!q) return NextResponse.json({ error: "companyId required" }, { status: 400 });
    companyId = q;
  }
  if (!companyId) return NextResponse.json({ error: "No company" }, { status: 400 });

  const nameQuery = url.searchParams.get("name")?.trim().toLowerCase() ?? "";
  const rawPage = Number(url.searchParams.get("page") ?? 1);
  const requestedPage = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const departmentIdRaw = url.searchParams.get("departmentId");
  const scope = await resolveAdminDepartmentScope({
    role,
    companyId,
    employeeId: session.user.employeeId,
    requestedDepartmentId: departmentIdRaw,
  });
  const departmentId = scope.effectiveDepartmentId;

  const fromRaw = url.searchParams.get("from")?.trim() || "";
  const toRaw = url.searchParams.get("to")?.trim() || "";
  const useRange = Boolean(fromRaw && toRaw);

  let ym = parseYearMonth(url);
  let dayKeys: string[] | null = null;
  let rangeStart: Date;
  let rangeEnd: Date;

  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { timezone: true, name: true, workDays: true },
  });
  if (!company) {
    return NextResponse.json({ error: "Company not found" }, { status: 404 });
  }
  const tz = company.timezone?.trim() || DEFAULT_COMPANY_TIMEZONE;

  if (useRange) {
    if (!isYmd(fromRaw) || !isYmd(toRaw) || fromRaw > toRaw) {
      return NextResponse.json(
        { error: "invalid_period", code: "INVALID_PERIOD" },
        { status: 400 }
      );
    }
    const count = inclusiveDayCount(fromRaw, toRaw);
    if (count == null || count >= 31) {
      return NextResponse.json(
        {
          error: "period_too_long",
          code: "PERIOD_TOO_LONG",
          maxDays: MAX_DASHBOARD_RANGE_DAYS,
        },
        { status: 400 }
      );
    }
    dayKeys = enumerateDayKeys(fromRaw, toRaw);
    const spanned = dayRangeUtc(fromRaw, toRaw, tz);
    rangeStart = spanned.start;
    rangeEnd = spanned.end;
    const y = Number(fromRaw.slice(0, 4));
    const m = Number(fromRaw.slice(5, 7));
    ym = { year: y, month: m };
  } else {
    if (!ym) {
      return NextResponse.json({ error: "year and month (1–12) required" }, { status: 400 });
    }
    const spanned = monthRangeUtc(ym.year, ym.month, tz);
    rangeStart = spanned.start;
    rangeEnd = spanned.end;
  }

  await applyPendingAutoCheckOutsForCompany(companyId);

  const employeeWhere = employeeAttendanceListWhere({
    companyId,
    ...(departmentId ? { departmentId } : {}),
  });

  const [employees, records, departments] = await Promise.all([
    prisma.employee.findMany({
      where: employeeWhere,
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        leftAt: true,
        departmentId: true,
        department: { select: { id: true, name: true } },
      },
    }),
    prisma.attendanceRecord.findMany({
      where: {
        companyId,
        timestamp: { gte: rangeStart, lte: rangeEnd },
        employee: {
          user: { role: { notIn: ATTENDANCE_EXCLUDED_ROLES } },
          ...(departmentId ? { departmentId } : {}),
        },
      },
      select: {
        employeeId: true,
        type: true,
        timestamp: true,
        status: true,
        memo: true,
        recordTimezone: true,
      },
    }),
    prisma.department.findMany({
      where: {
        companyId,
        ...(scope.canSelectDepartment
          ? {}
          : scope.viewerDepartmentId
            ? { id: scope.viewerDepartmentId }
            : { id: "__none__" }),
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  const employeeInputs = employees.filter((employee) => employee.name.toLowerCase().includes(nameQuery)).map((e) => ({
    id: e.id,
    name: e.name,
    leftAt: e.leftAt,
    departmentId: e.departmentId,
    departmentName: e.department?.name ?? null,
  }));

  const rows = dayKeys
    ? buildRowsForDayKeys(employeeInputs, records, dayKeys, tz)
    : buildMonthlyRows(employeeInputs, records, ym!.year, ym!.month, tz);

  let completeDays = 0;
  let partialDays = 0;
  let pendingDays = 0;
  const checkInDates = new Set<string>();
  for (const row of rows) {
    for (const d of row.days) {
      if (d.pending) pendingDays++;
      if (d.checkIn) checkInDates.add(d.date);
      if (d.checkIn && d.checkOut && !d.incomplete) completeDays++;
      else if (d.checkIn || d.checkOut) partialDays++;
    }
  }

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * PAGE_SIZE;

  return NextResponse.json({
    page,
    pageCount,
    checkInDates: [...checkInDates],
    year: ym!.year,
    month: ym!.month,
    from: useRange ? fromRaw : null,
    to: useRange ? toRaw : null,
    timezone: tz,
    workDays: company.workDays ?? null,
    companyName: company.name,
    daysInMonth: daysInMonth(ym!.year, ym!.month),
    dayKeys: dayKeys ?? rows[0]?.days.map((d) => d.date) ?? [],
    departments,
    viewerDepartmentId: scope.viewerDepartmentId,
    /** UI 표시용 — 소속 없으면 null (조회는 서버에서 빈 결과로 처리) */
    effectiveDepartmentId: scope.emptyBecauseNoDepartment ? null : scope.effectiveDepartmentId,
    canSelectDepartment: scope.canSelectDepartment,
    summary: {
      employeeCount: employeeInputs.length,
      completeDays,
      partialDays,
      pendingDays,
    },
    rows: rows.slice(start, start + PAGE_SIZE),
  });
}
