export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { auth } from "@/auth";
import { seatLoginForbiddenResponse } from "@/lib/requireSeatLogin";
import { applyPendingAutoCheckOutForEmployee } from "@/lib/autoCheckOut";
import {
  capCheckOutTimestamp,
  checkInErrorMessage,
  checkOutErrorMessage,
  evaluatePunchEligibility,
  formatLateCheckOutBasisLabel,
  isCheckOutPastWindow,
  resolveLateCheckOutTimestamp,
  THIRTY_H_MS,
  type LateCheckOutTimeBasis,
} from "@/lib/attendancePunchRules";
import { DEFAULT_COMPANY_TIMEZONE } from "@/lib/companyTimezones";
import {
  evaluateAttendanceWorkFlags,
  evaluateFreePunchCheckOutWorkFlags,
  scheduledShiftEndAt,
} from "@/lib/companyWorkSchedule";
import { resolveEmployeeWorkSchedule } from "@/lib/employeeWorkSchedule";
import { formatInTimeZone } from "date-fns-tz";
import { loadEmployeeFaceCredentials } from "@/lib/faceCredentials";
import { FACE_DESCRIPTOR_LENGTH, parseFaceDescriptor } from "@/lib/faceMatch";
import { matchFaceHybrid } from "@/lib/faceMatchHybrid";
import { resolveFaceIdentityPolicy } from "@/lib/faceIdentityPolicy";
import { isValidFacePreviewUrl } from "@/lib/facePreviewValidation";
import {
  enqueueMvsAttendanceIfEnabled,
  faceVerifiedForAttendance,
} from "@/lib/integrations/enqueueMvsAttendance";
import { prisma } from "@/lib/prisma";
import { acquireAttendanceEmployeeLock } from "@/lib/attendanceLock";
import { mapSiteRow, resolvePunchSiteContext } from "@/lib/attendanceSiteContext";
import {
  evaluateCheckoutOvertimeFlags,
  overtimeCalculationDisabled,
  overtimeRequiresApproval,
} from "@/lib/overtimePolicy";
import { subscriptionPunchForbiddenResponse } from "@/lib/requireActiveSubscriptionApi";
import {
  checkGeofencePolicy,
  geofenceErrorMessage,
  parseGeofenceMode,
} from "@/lib/siteGeofence";
import { getRequestLocale } from "@/lib/i18n/requestLocale";
import { AttendanceType } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";

const bodySchema = z
  .object({
    type: z.nativeEnum(AttendanceType),
    latitude: z.number().finite(),
    longitude: z.number().finite(),
    accuracy: z.number().finite().optional(),
    memo: z.string().max(2000).optional(),
    isBusinessTrip: z.boolean().optional().default(false),
    businessTripLocation: z.string().trim().min(1).max(200).optional(),
    businessTripReason: z.string().trim().min(1).max(2000).optional(),
    /** 정규 퇴근 시각 이전 퇴근 시 필수 — 관리자 승인 대상 */
    earlyLeaveReason: z.string().trim().min(1).max(2000).optional(),
    /** 정규 퇴근 시각 이후 퇴근(초과 근무) 시 필수 — 관리자 승인 대상 */
    overtimeReason: z.string().trim().min(1).max(2000).optional(),
    /** 퇴근 후 4시간 이내 재출근 시 필수 — 관리자 승인 대상 */
    reCheckInReason: z.string().trim().min(1).max(2000).optional(),
    photoUrl: z.string().max(2_000_000).optional().nullable(),
    deviceInfo: z.string().max(500).optional(),
    /** 출근 시 필수: 등록 얼굴과 일치 검증 */
    faceDescriptor: z.array(z.number().finite()).length(FACE_DESCRIPTOR_LENGTH).optional(),
    /** InsightFace 서버 매칭용 얼굴 JPEG data URL (선택) */
    faceImage: z.string().max(1_000_000).optional(),
    /** 출장·반경 밖 출퇴근 확인(WARN 모드) */
    acknowledgeGeofence: z.boolean().optional().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.type === "CHECK_IN" && data.isBusinessTrip) {
      if (!data.businessTripReason) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "출장 사유를 입력해 주세요.",
          path: ["businessTripReason"],
        });
      }
    }
  });

function checkInBlockCode(block: ReturnType<typeof evaluatePunchEligibility>["checkInBlock"]): string {
  if (block === "ALREADY_CHECKED_IN") return "ALREADY_CHECKED_IN";
  if (block === "COOLDOWN") return "COOLDOWN";
  return "CHECK_IN_BLOCKED";
}

function checkOutBlockCode(block: ReturnType<typeof evaluatePunchEligibility>["checkOutBlock"]): string {
  if (block === "NOT_CHECKED_IN") return "NOT_CHECKED_IN";
  if (block === "MIN_INTERVAL") return "MIN_INTERVAL";
  return "CHECK_OUT_BLOCKED";
}

/**
 * 출근/퇴근: 회사 geofenceMode에 따라 반경 밖 경고·차단. 출장 출근은 반경 검사 생략.
 */
export async function POST(req: Request) {
  const locale = await getRequestLocale();
  const en = locale === "en";
  const session = await auth();
  const seatDenied = await seatLoginForbiddenResponse(session);
  if (seatDenied) return seatDenied;
  const subscriptionDenied = await subscriptionPunchForbiddenResponse(session?.user?.companyId);
  if (subscriptionDenied) return subscriptionDenied;
  if (!session?.user?.id || !session.user.employeeId) {
    return NextResponse.json(
      { error: en ? "Employee profile is required." : "직원 프로필이 필요합니다." },
      { status: 403 }
    );
  }

  if (!session.user.companyId) {
    return NextResponse.json(
      { error: en ? "Company information is missing." : "회사 정보가 없습니다." },
      { status: 400 }
    );
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: en ? "Invalid request." : "요청 형식이 올바르지 않습니다." }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const {
    type,
    latitude,
    longitude,
    accuracy,
    memo,
    isBusinessTrip,
    businessTripLocation,
    businessTripReason,
    earlyLeaveReason,
    overtimeReason,
    reCheckInReason,
    photoUrl,
    deviceInfo,
    faceDescriptor,
    faceImage,
    acknowledgeGeofence,
  } = parsed.data;

  const employee = await prisma.employee.findFirst({
    where: { id: session.user.employeeId, companyId: session.user.companyId },
    select: {
      id: true,
      departmentId: true,
      faceDescriptor: true,
      faceEnrolledAt: true,
      workScheduleType: true,
      shiftCode: true,
      workStartTime: true,
      workEndTime: true,
      workScheduleByDay: true,
      punchWithoutFace: true,
      department: {
        select: {
          workScheduleMode: true,
          shiftCode: true,
          workStartTime: true,
          workEndTime: true,
        },
      },
    },
  });
  if (!employee) {
    return NextResponse.json({ error: en ? "Employee information is invalid." : "직원 정보가 올바르지 않습니다." }, { status: 403 });
  }

  await applyPendingAutoCheckOutForEmployee({
    employeeId: employee.id,
    companyId: session.user.companyId,
  });

  const [company, lastRecord, sites] = await Promise.all([
    prisma.company.findUnique({
      where: { id: session.user.companyId },
      select: {
        timezone: true,
        faceRecognitionEnabled: true,
        freePunchEnabled: true,
        freePunchRequiredMinutes: true,
        overtimeMode: true,
        geofenceMode: true,
        workStartTime: true,
        workEndTime: true,
        workDays: true,
        workScheduleByDay: true,
        shiftPresets: true,
      },
    }),
    prisma.attendanceRecord.findFirst({
      where: { employeeId: employee.id, companyId: session.user.companyId },
      orderBy: { timestamp: "desc" },
      select: { type: true, timestamp: true },
    }),
    prisma.site.findMany({
      where: { companyId: session.user.companyId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        allowedRadius: true,
        workScheduleMode: true,
        shiftCode: true,
        workStartTime: true,
        workEndTime: true,
        departments: { select: { departmentId: true } },
      },
    }),
  ]);

  if (!company) {
    return NextResponse.json({ error: en ? "Company information was not found." : "회사 정보를 찾을 수 없습니다." }, { status: 400 });
  }

  const tz = company.timezone?.trim() || DEFAULT_COMPANY_TIMEZONE;
  const now = new Date();
  const freePunchEnabled =
    Boolean(company.freePunchEnabled) && employee.workScheduleType === "FREE";
  const overtimeApprovalRequired = overtimeRequiresApproval({
    overtimeMode: company.overtimeMode,
    freePunchEnabled,
  });

  const faceRequired = company.faceRecognitionEnabled && !employee.punchWithoutFace;
  let faceMatched = false;

  // 안면 인식 검증 — 출근/퇴근 모두 동일 정책 적용
  if (faceRequired) {
    if (!employee.faceEnrolledAt) {
      return NextResponse.json(
        {
          error:
            type === "CHECK_IN"
              ? (en ? "Register your face before checking in." : "출근 전 안면 등록이 필요합니다.")
              : (en ? "Register your face before checking out." : "퇴근 전 안면 등록이 필요합니다."),
        },
        { status: 400 }
      );
    }
    const probe = parseFaceDescriptor(faceDescriptor);
    const faceImageUrl =
      typeof faceImage === "string" && isValidFacePreviewUrl(faceImage) ? faceImage : null;
    if (!probe && !faceImageUrl) {
      return NextResponse.json(
        { error: en ? "Face capture is missing. Please try again." : "안면 인식 정보가 없습니다. 다시 인식해 주세요." },
        { status: 400 }
      );
    }
    const credentials = await loadEmployeeFaceCredentials(employee.id);
    const match = await matchFaceHybrid({
      credentials,
      probe128: probe,
      faceImageDataUrl: faceImageUrl,
      purpose: "punch",
    });
    if (!match.matched) {
      const pct = match.confidencePercent;
      const minPct = resolveFaceIdentityPolicy().punchMinConfidencePercent;
      const lowConfidence = Number.isFinite(pct) && pct > 0 && pct < minPct;
      const body: Record<string, unknown> = {
        error: en
          ? lowConfidence
            ? "Face match score: " + pct + "%. At least " + minPct + "% is required. Face the camera in good light and try again."
            : "Your face does not match your enrollment. Please try again."
          : lowConfidence
          ? type === "CHECK_IN"
            ? `얼굴 일치율이 ${pct}%입니다. ${minPct}% 이상이어야 출근할 수 있습니다. 밝은 곳에서 정면을 맞춰 주세요.`
            : `얼굴 일치율이 ${pct}%입니다. ${minPct}% 이상이어야 퇴근할 수 있습니다. 밝은 곳에서 정면을 맞춰 주세요.`
          : type === "CHECK_IN"
            ? "등록된 얼굴과 일치하지 않습니다. 본인만 출근할 수 있습니다."
            : "등록된 얼굴과 일치하지 않습니다. 본인만 퇴근할 수 있습니다.",
        code: lowConfidence ? "FACE_LOW_CONFIDENCE" : "FACE_NOT_MATCHED",
        matchPath: match.path,
        confidencePercent: pct,
      };
      if (process.env.NODE_ENV === "development") {
        body.distance = match.distance;
      }
      return NextResponse.json(body, { status: 403 });
    }
    faceMatched = true;
  }

  const effectiveScheduleForEligibility = resolveEmployeeWorkSchedule(
    employee,
    company,
    null,
    employee.department
  );
  const punchOptions = { workSchedule: effectiveScheduleForEligibility };
  const lastPunch = lastRecord
    ? { type: lastRecord.type, timestamp: lastRecord.timestamp }
    : null;
  const eligibility = evaluatePunchEligibility(now, tz, lastPunch, punchOptions);
  const reCheckInApprovalRequired = freePunchEnabled ? false : eligibility.reCheckInApprovalRequired;

  if (type === "CHECK_IN") {
    if (!eligibility.canCheckIn) {
      const msg =
        checkInErrorMessage(eligibility.checkInBlock, locale) ??
        (en ? "You cannot check in right now." : "출근할 수 없습니다.");
      return NextResponse.json(
        {
          error: msg,
          code: checkInBlockCode(eligibility.checkInBlock),
          nextCheckInAt: eligibility.nextCheckInAt,
        },
        { status: 409 }
      );
    }
  } else {
    if (!eligibility.canCheckOut) {
      const msg =
        checkOutErrorMessage(eligibility.checkOutBlock, locale) ??
        (en ? "You cannot check out right now." : "퇴근할 수 없습니다.");
      return NextResponse.json(
        {
          error: msg,
          code: checkOutBlockCode(eligibility.checkOutBlock),
          nextCheckOutAt: eligibility.nextCheckOutAt,
        },
        { status: 409 }
      );
    }
  }

  const checkInAt =
    lastRecord?.type === "CHECK_IN" ? lastRecord.timestamp : null;
  const checkOutPastWindow =
    type === "CHECK_OUT" && checkInAt != null && isCheckOutPastWindow(checkInAt, now);

  const ua = req.headers.get("user-agent") ?? "";
  const mergedDevice = deviceInfo?.trim() || ua.slice(0, 500);

  const skipSiteLink = isBusinessTrip && type === "CHECK_IN";
  const siteRows = sites.map(mapSiteRow);
  const siteCtx = resolvePunchSiteContext(
    siteRows,
    employee.departmentId,
    latitude,
    longitude,
    skipSiteLink
  );

  const geofenceMode = parseGeofenceMode(company.geofenceMode);
  const geofence = checkGeofencePolicy(
    geofenceMode,
    siteCtx.nearestSite,
    latitude,
    longitude,
    { skip: skipSiteLink, acknowledgeGeofence }
  );

  if (geofence.action === "block") {
    return NextResponse.json(
      {
        error: geofenceErrorMessage(geofence.distanceMeters, geofence.allowedRadius, locale),
        code: "GEOFENCE_BLOCKED",
        siteName: geofence.siteName,
        distanceMeters: geofence.distanceMeters,
        allowedRadius: geofence.allowedRadius,
      },
      { status: 400 }
    );
  }

  if (geofence.action === "warn") {
    return NextResponse.json(
      {
        error: geofenceErrorMessage(geofence.distanceMeters, geofence.allowedRadius, locale),
        code: "GEOFENCE_WARNING",
        siteName: geofence.siteName,
        distanceMeters: geofence.distanceMeters,
        allowedRadius: geofence.allowedRadius,
      },
      { status: 409 }
    );
  }

  const effectiveSchedule = resolveEmployeeWorkSchedule(
    employee,
    company,
    siteCtx.nearestSite,
    employee.department
  );

  let lateCheckOutResolved: ReturnType<typeof resolveLateCheckOutTimestamp> | null =
    null;
  const staleCheckOutNoOvertime =
    type === "CHECK_OUT" &&
    checkInAt != null &&
    now.getTime() - checkInAt.getTime() >= THIRTY_H_MS;
  if (checkOutPastWindow && checkInAt) {
    lateCheckOutResolved = resolveLateCheckOutTimestamp(checkInAt, tz);
  }

  let recordTimestamp = now;
  let checkOutWorkCapped = false;
  let staleCheckOutAutoScheduled = false;
  if (type === "CHECK_OUT" && checkInAt) {
    if (lateCheckOutResolved) {
      recordTimestamp = lateCheckOutResolved.timestamp;
    } else if (staleCheckOutNoOvertime) {
      const scheduledEnd = scheduledShiftEndAt(checkInAt, tz, effectiveSchedule);
      if (scheduledEnd) {
        recordTimestamp = new Date(Math.max(checkInAt.getTime(), scheduledEnd.getTime()));
        staleCheckOutAutoScheduled = true;
      } else {
        const capped = capCheckOutTimestamp(checkInAt, now);
        recordTimestamp = capped.timestamp;
        checkOutWorkCapped = capped.capped;
      }
    } else {
      const capped = capCheckOutTimestamp(checkInAt, now);
      recordTimestamp = capped.timestamp;
      checkOutWorkCapped = capped.capped;
    }
  }

  const workFlags =
    type === "CHECK_OUT" && checkInAt
      ? freePunchEnabled
        ? evaluateFreePunchCheckOutWorkFlags(
            recordTimestamp,
            checkInAt,
            tz,
            effectiveSchedule,
            company.freePunchRequiredMinutes
          )
        : evaluateCheckoutOvertimeFlags({
            checkOutAt: recordTimestamp,
            checkInAt,
            timeZone: tz,
            schedule: effectiveSchedule,
            overtimeMode: company.overtimeMode,
            freePunchEnabled,
          })
      : evaluateAttendanceWorkFlags(recordTimestamp, tz, type, effectiveSchedule);
  let normalizedWorkFlags =
    freePunchEnabled && type === "CHECK_IN"
      ? { ...workFlags, isLate: false, lateMinutes: 0 }
      : staleCheckOutNoOvertime && type === "CHECK_OUT"
        ? { ...workFlags, isOvertime: false, overtimeMinutes: 0 }
        : workFlags;

  if (type === "CHECK_OUT" && overtimeCalculationDisabled(company.overtimeMode)) {
    normalizedWorkFlags = { ...normalizedWorkFlags, isOvertime: false, overtimeMinutes: 0 };
  }

  const siteId = siteCtx.siteId;
  const distanceFromSite = siteCtx.distanceFromSite;
  const outsideGeofence = geofence.outsideGeofence;

  // 조퇴(정규 퇴근시각 이전 퇴근) — 48시간 초과 예외 퇴근과 별도
  const earlyLeavePending =
    type === "CHECK_OUT" && normalizedWorkFlags.isEarlyLeave && !checkOutPastWindow && !freePunchEnabled;
  const overtimePending =
    type === "CHECK_OUT" &&
    normalizedWorkFlags.isOvertime &&
    !normalizedWorkFlags.isEarlyLeave &&
    !checkOutPastWindow &&
    overtimeApprovalRequired &&
    !staleCheckOutNoOvertime;
  const trimmedEarlyReason = earlyLeaveReason?.trim() || null;
  if (earlyLeavePending && !trimmedEarlyReason) {
    return NextResponse.json(
      {
        error: en
          ? "An early-leave reason is required. After you enter a reason, manager approval is needed."
          : "조퇴 사유가 필요합니다. 사유를 입력하면 관리자 승인 후 처리됩니다.",
        code: "EARLY_LEAVE_REASON_REQUIRED",
      },
      { status: 400 }
    );
  }
  const trimmedOvertimeReason = overtimeReason?.trim() || null;
  if (overtimePending && !trimmedOvertimeReason) {
    return NextResponse.json(
      {
        error: en
          ? "An overtime reason is required. After you enter a reason, manager approval is needed."
          : "초과 근무 사유가 필요합니다. 사유를 입력하면 관리자 승인 후 처리됩니다.",
        code: "OVERTIME_REASON_REQUIRED",
      },
      { status: 400 }
    );
  }

  // 퇴근 후 4시간 이내 재출근 — 사유 필수 + 관리자 승인
  const reCheckInPending = type === "CHECK_IN" && reCheckInApprovalRequired;
  const trimmedReCheckInReason = reCheckInReason?.trim() || null;
  if (reCheckInPending && !trimmedReCheckInReason) {
    return NextResponse.json(
      {
        error: en
          ? "A re-check-in reason is required. After you enter a reason, manager approval is needed."
          : "재출근 사유가 필요합니다. 사유를 입력하면 관리자 승인 후 처리됩니다.",
        code: "RECHECK_IN_REASON_REQUIRED",
      },
      { status: 400 }
    );
  }

  const pendingApproval = earlyLeavePending || overtimePending || reCheckInPending;
  const pendingReason = earlyLeavePending
    ? trimmedEarlyReason
    : overtimePending
      ? trimmedOvertimeReason
      : reCheckInPending
        ? trimmedReCheckInReason
        : null;

  const userMemo = memo?.trim() || "";
  let recordMemo = userMemo;
  if (type === "CHECK_OUT" && checkInAt) {
    const actualAt = formatInTimeZone(now, tz, "yyyy-MM-dd HH:mm");
    const recordedAt = formatInTimeZone(recordTimestamp, tz, "yyyy-MM-dd HH:mm");
    if (checkOutPastWindow && lateCheckOutResolved) {
      const basisLabel = formatLateCheckOutBasisLabel(lateCheckOutResolved.basis, "ko");
      const systemNote = `[SYSTEM_CORRECTION] reason=STALE_CHECK_IN actualRequestedAt=${actualAt} correctedRecordedAt=${recordedAt} basis=${basisLabel}`;
      recordMemo = userMemo ? `${userMemo}\n${systemNote}` : systemNote;
    } else if (staleCheckOutAutoScheduled) {
      const systemNote = `[SYSTEM_CORRECTION] reason=STALE_CHECK_IN_30H_NO_OT actualRequestedAt=${actualAt} correctedRecordedAt=${recordedAt} basis=scheduled_shift_end`;
      recordMemo = userMemo ? `${userMemo}\n${systemNote}` : systemNote;
    } else if (checkOutWorkCapped) {
      const systemNote = `[근무시간 상한] 실제 처리 ${actualAt} → 기록 ${recordedAt} (최대 21시간)`;
      recordMemo = userMemo ? `${userMemo}\n${systemNote}` : systemNote;
    }
  }

  const baselineLastType = lastRecord?.type ?? null;
  const baselineLastTs = lastRecord?.timestamp.getTime() ?? null;
  let result: {
    record: {
      id: string;
      status: "APPROVED" | "PENDING" | "REJECTED";
      timestamp: Date;
      distanceFromSite: number;
      outsideGeofence: boolean;
      site: { name: string } | null;
      isBusinessTrip: boolean;
      businessTripLocation: string | null;
      type: AttendanceType;
      isLate: boolean;
      isEarlyLeave: boolean;
      isOvertime: boolean;
      isHolidayWork: boolean;
      lateMinutes: number;
      overtimeMinutes: number;
    };
    exceptionId: string | null;
  };
  try {
    result = await prisma.$transaction(async (tx) => {
      await acquireAttendanceEmployeeLock(tx, session.user.companyId!, employee.id);
      const latest = await tx.attendanceRecord.findFirst({
        where: { employeeId: employee.id, companyId: session.user.companyId! },
        orderBy: { timestamp: "desc" },
        select: { type: true, timestamp: true },
      });
      const latestType = latest?.type ?? null;
      const latestTs = latest?.timestamp.getTime() ?? null;
      if (latestType !== baselineLastType || latestTs !== baselineLastTs) {
        throw { code: "PUNCH_STATE_CHANGED" } as const;
      }

      const txEligibility = evaluatePunchEligibility(
        new Date(),
        tz,
        latest ? { type: latest.type, timestamp: latest.timestamp } : null,
        punchOptions
      );
      if (type === "CHECK_IN" && !txEligibility.canCheckIn) {
        throw {
          code: checkInBlockCode(txEligibility.checkInBlock),
          message:
            checkInErrorMessage(txEligibility.checkInBlock, locale) ??
            (en ? "You cannot check in right now." : "출근할 수 없습니다."),
        } as const;
      }
      if (type === "CHECK_OUT" && !txEligibility.canCheckOut) {
        throw {
          code: checkOutBlockCode(txEligibility.checkOutBlock),
          message:
            checkOutErrorMessage(txEligibility.checkOutBlock, locale) ??
            (en ? "You cannot check out right now." : "퇴근할 수 없습니다."),
        } as const;
      }

      const record = await tx.attendanceRecord.create({
        data: {
          company: { connect: { id: session.user.companyId! } },
          employee: { connect: { id: employee.id } },
          ...(siteId ? { site: { connect: { id: siteId } } } : {}),
          type,
          timestamp: recordTimestamp,
          latitude,
          longitude,
          accuracy: accuracy ?? null,
          distanceFromSite,
          outsideGeofence,
          // 조퇴·단기 재출근 시 PENDING — 관리자 승인 후 APPROVED 로 전환
          status: pendingApproval ? "PENDING" : "APPROVED",
          memo: recordMemo || null,
          isBusinessTrip: type === "CHECK_IN" ? isBusinessTrip : false,
          businessTripLocation:
            type === "CHECK_IN" && isBusinessTrip ? businessTripLocation?.trim() || null : null,
          businessTripReason:
            type === "CHECK_IN" && isBusinessTrip ? businessTripReason!.trim() : null,
          photoUrl: photoUrl?.trim() || null,
          deviceInfo: mergedDevice || null,
          isLate: normalizedWorkFlags.isLate,
          isEarlyLeave: normalizedWorkFlags.isEarlyLeave,
          isOvertime: overtimePending ? false : normalizedWorkFlags.isOvertime,
          isHolidayWork: normalizedWorkFlags.isHolidayWork,
          lateMinutes: normalizedWorkFlags.lateMinutes,
          overtimeMinutes: overtimePending ? 0 : normalizedWorkFlags.overtimeMinutes,
          recordTimezone: tz,
        },
        include: { site: { select: { name: true } } },
      });

      let exceptionId: string | null = null;
      if (pendingApproval && pendingReason) {
        const ex = await tx.attendanceException.create({
          data: {
            companyId: session.user.companyId!,
            attendanceId: record.id,
            reason: pendingReason,
            status: "PENDING",
          },
          select: { id: true },
        });
        exceptionId = ex.id;
      }

      return { record, exceptionId };
    });
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error) {
      const code = (error as { code?: string }).code;
      if (code === "PUNCH_STATE_CHANGED") {
        return NextResponse.json(
          {
            error: en
              ? "Your attendance status just changed. Refresh and try again."
              : "직전 출퇴근 상태가 방금 변경되었습니다. 상태를 새로고침한 뒤 다시 시도해 주세요.",
            code,
          },
          { status: 409 }
        );
      }
      if (
        (code === "CHECK_IN_BLOCKED" ||
          code === "CHECK_OUT_BLOCKED" ||
          code === "ALREADY_CHECKED_IN" ||
          code === "COOLDOWN" ||
          code === "NOT_CHECKED_IN" ||
          code === "MIN_INTERVAL") &&
        "message" in error &&
        typeof (error as { message?: unknown }).message === "string"
      ) {
        return NextResponse.json(
          { error: (error as { message: string }).message, code },
          { status: 409 }
        );
      }
    }
    throw error;
  }

  void enqueueMvsAttendanceIfEnabled(
    result.record.id,
    faceVerifiedForAttendance(type, faceRequired, faceMatched)
  );

  const lateCheckOutBasis: LateCheckOutTimeBasis | null =
    lateCheckOutResolved?.basis ?? null;

  return NextResponse.json({
    id: result.record.id,
    status: result.record.status,
    timestamp: result.record.timestamp.toISOString(),
    lateCheckOutRecordedAt: lateCheckOutResolved?.timestamp.toISOString() ?? null,
    lateCheckOutTimeBasis: lateCheckOutBasis,
    distanceFromSite: result.record.distanceFromSite,
    outsideGeofence: result.record.outsideGeofence,
    siteName: result.record.site?.name ?? null,
    isBusinessTrip: result.record.isBusinessTrip,
    businessTripLocation: result.record.businessTripLocation,
    type: result.record.type,
    isLate: result.record.isLate,
    isEarlyLeave: result.record.isEarlyLeave,
    isOvertime: result.record.isOvertime,
    isHolidayWork: result.record.isHolidayWork,
    lateMinutes: result.record.lateMinutes,
    overtimeMinutes: result.record.overtimeMinutes,
    exceptionId: result.exceptionId,
    pendingApproval,
    messageCode: checkOutPastWindow && lateCheckOutResolved
      ? "LATE_CHECK_OUT"
      : earlyLeavePending
        ? "EARLY_LEAVE_PENDING"
        : overtimePending
          ? "OVERTIME_PENDING"
          : reCheckInPending
            ? "RECHECK_IN_PENDING"
            : outsideGeofence
              ? "OUTSIDE_GEOFENCE"
              : "OK",
    message: checkOutPastWindow && lateCheckOutResolved
      ? en
        ? `Check-out recorded. Because more than 48 hours passed since check-in, the recorded time is ${formatLateCheckOutBasisLabel(lateCheckOutResolved.basis, "en")} (${formatInTimeZone(lateCheckOutResolved.timestamp, tz, "HH:mm")}).`
        : `퇴근 처리되었습니다. 출근 후 48시간이 지나 퇴근 시각은 출근일 기준 ${formatLateCheckOutBasisLabel(lateCheckOutResolved.basis, "ko")}(${formatInTimeZone(lateCheckOutResolved.timestamp, tz, "HH:mm")})으로 기록됩니다.`
      : earlyLeavePending
        ? en
          ? "Early-leave request submitted. It will be confirmed after manager approval."
          : "조퇴 요청이 접수되었습니다. 관리자 승인 후 확정됩니다."
        : overtimePending
          ? en
            ? "Overtime request submitted. It will be confirmed after manager approval."
            : "초과 근무 요청이 접수되었습니다. 관리자 승인 후 확정됩니다."
          : reCheckInPending
            ? en
              ? "Re-check-in request submitted. It will be confirmed after manager approval."
              : "재출근 요청이 접수되었습니다. 관리자 승인 후 확정됩니다."
            : outsideGeofence
              ? en
                ? "Recorded outside the worksite radius."
                : "근무지 반경 밖에서 기록되었습니다."
              : en
                ? "Processed successfully."
                : "정상 처리되었습니다.",
  });
}
