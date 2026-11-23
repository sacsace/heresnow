import { prisma } from "@/lib/prisma";
import { DEFAULT_COMPANY_TIMEZONE } from "@/lib/companyTimezones";
import type { CompanyWorkSchedule } from "@/lib/companyWorkSchedule";
import {
  capCheckOutTimestamp,
  evaluatePunchEligibility,
  formatLateCheckOutBasisLabel,
  isCheckOutPastWindow,
  resolveLateCheckOutTimestamp,
} from "@/lib/attendancePunchRules";
import { acquireAttendanceEmployeeLock } from "@/lib/attendanceLock";
import { type FaceCredentialRow } from "@/lib/faceCredentials";
import {
  confirmMultiFrameIdentity,
  identifyEmployeeAmongCandidates,
} from "@/lib/faceIdentityMatch";
import { resolveFaceIdentityPolicy } from "@/lib/faceIdentityPolicy";
import { matchFaceHybrid } from "@/lib/faceMatchHybrid";
import {
  averageFaceDescriptors,
  FACE_DESCRIPTOR_LENGTH,
  parseFaceDescriptor,
} from "@/lib/faceMatch";
import { dedupeFaceProbes } from "@/lib/faceProbeDedupe";
import type { AttendanceType, Role } from "@prisma/client";

/**
 * 출입문 단말에서 안면 매칭·출퇴근 기록 가능한 역할.
 * 회사 소속 직원 전원 (DOOR 단말 계정·플랫폼 SUPER_ADMIN 제외).
 */
export const DOOR_PUNCHABLE_ROLES: Role[] = [
  "COMPANY_ADMIN",
  "HR_MANAGER",
  "APPROVER",
  "EMPLOYEE",
];

export function isDoorRole(role: Role | string | null | undefined): boolean {
  return role === "DOOR";
}

export type DoorPunchEligibility = {
  isCheckedIn: boolean;
  canCheckIn: boolean;
  canCheckOut: boolean;
  checkInBlock: "ALREADY_CHECKED_IN" | "COOLDOWN" | null;
  checkOutBlock: "NOT_CHECKED_IN" | "MIN_INTERVAL" | null;
  nextCheckInAt: string | null;
  nextCheckOutAt: string | null;
  lastType: AttendanceType | null;
  lastTimestamp: string | null;
};

type CachedDoorEmployee = {
  id: string;
  name: string;
  /** 1:N 식별용 128-d */
  descriptors: number[][];
  /** 1:1 하이브리드 검증용 (V1 + V2) */
  credentials: FaceCredentialRow[];
};

const DOOR_FACE_CACHE_TTL_MS = 60_000;
const doorEmployeeCache = new Map<
  string,
  { expiresAt: number; employees: CachedDoorEmployee[] }
>();

async function getDoorEmployeesForMatch(companyId: string): Promise<CachedDoorEmployee[]> {
  const now = Date.now();
  const cached = doorEmployeeCache.get(companyId);
  if (cached && cached.expiresAt > now) {
    return cached.employees;
  }

  const employees = await prisma.employee.findMany({
    where: {
      companyId,
      leftAt: null,
      faceEnrolledAt: { not: null },
      user: { role: { in: DOOR_PUNCHABLE_ROLES } },
    },
    select: {
      id: true,
      name: true,
      faceCredentials: {
        select: { id: true, descriptor: true, descriptorV2: true, previewUrl: true },
      },
    },
  });

  const normalizedEmployees = employees
    .map((employee) => {
      const credentials: FaceCredentialRow[] = employee.faceCredentials.map((cred) => ({
        id: cred.id,
        descriptor: cred.descriptor,
        descriptorV2: cred.descriptorV2,
        previewUrl: cred.previewUrl,
      }));
      const descriptors = credentials
        .map((cred) => parseFaceDescriptor(cred.descriptor))
        .filter((d): d is number[] => d != null);
      if (descriptors.length === 0) return null;
      return {
        id: employee.id,
        name: employee.name,
        descriptors,
        credentials,
      };
    })
    .filter((employee): employee is CachedDoorEmployee => Boolean(employee));

  doorEmployeeCache.set(companyId, {
    expiresAt: now + DOOR_FACE_CACHE_TTL_MS,
    employees: normalizedEmployees,
  });
  return normalizedEmployees;
}

/** 도어 모드 로드 시 회사 갤러리 예열 */
export function prefetchDoorFaceGallery(companyId: string): void {
  void getDoorEmployeesForMatch(companyId).catch(() => {});
}

export function invalidateDoorFaceGallery(companyId: string): void {
  doorEmployeeCache.delete(companyId);
}

export async function getDoorPunchEligibility(
  companyId: string,
  employeeId: string,
  workSchedule?: CompanyWorkSchedule | null
): Promise<DoorPunchEligibility> {
  const [company, lastRecord] = await Promise.all([
    prisma.company.findUnique({
      where: { id: companyId },
      select: { timezone: true },
    }),
    prisma.attendanceRecord.findFirst({
      where: { companyId, employeeId },
      orderBy: { timestamp: "desc" },
      select: { type: true, timestamp: true },
    }),
  ]);
  const tz = company?.timezone?.trim() || DEFAULT_COMPANY_TIMEZONE;
  const eligibility = evaluatePunchEligibility(
    new Date(),
    tz,
    lastRecord ? { type: lastRecord.type, timestamp: lastRecord.timestamp } : null,
    workSchedule ? { workSchedule } : undefined
  );

  return {
    isCheckedIn: eligibility.isCheckedIn,
    canCheckIn: eligibility.canCheckIn,
    canCheckOut: eligibility.canCheckOut,
    checkInBlock: eligibility.checkInBlock,
    checkOutBlock: eligibility.checkOutBlock,
    nextCheckInAt: eligibility.nextCheckInAt,
    nextCheckOutAt: eligibility.nextCheckOutAt,
    lastType: lastRecord?.type ?? null,
    lastTimestamp: lastRecord?.timestamp.toISOString() ?? null,
  };
}

export async function createDoorAttendanceRecord(input: {
  companyId: string;
  employeeId: string;
  type: AttendanceType;
  timestamp?: Date;
  expectedLastType?: AttendanceType | null;
  expectedLastTimestamp?: string | null;
  workSchedule?: CompanyWorkSchedule | null;
}): Promise<{ id: string; type: AttendanceType; timestamp: Date }> {
  const company = await prisma.company.findUnique({
    where: { id: input.companyId },
    select: { timezone: true },
  });
  const tz = company?.timezone?.trim() || DEFAULT_COMPANY_TIMEZONE;
  const timestamp = input.timestamp ?? new Date();
  const expectedLastTsMs = input.expectedLastTimestamp
    ? new Date(input.expectedLastTimestamp).getTime()
    : null;

  const record = await prisma.$transaction(async (tx) => {
    await acquireAttendanceEmployeeLock(tx, input.companyId, input.employeeId);
    const latest = await tx.attendanceRecord.findFirst({
      where: { companyId: input.companyId, employeeId: input.employeeId },
      orderBy: { timestamp: "desc" },
      select: { type: true, timestamp: true },
    });

    const latestType = latest?.type ?? null;
    const latestTsMs = latest?.timestamp.getTime() ?? null;
    if (latestType !== (input.expectedLastType ?? null) || latestTsMs !== expectedLastTsMs) {
      throw { code: "PUNCH_STATE_CHANGED" } as const;
    }

    const eligibility = evaluatePunchEligibility(
      timestamp,
      tz,
      latest ? { type: latest.type, timestamp: latest.timestamp } : null,
      input.workSchedule ? { workSchedule: input.workSchedule } : undefined
    );
    if (input.type === "CHECK_IN" && !eligibility.canCheckIn) {
      throw { code: "CHECK_IN_BLOCKED" } as const;
    }
    if (input.type === "CHECK_OUT" && !eligibility.canCheckOut) {
      throw { code: "CHECK_OUT_BLOCKED" } as const;
    }

    let recordTimestamp = timestamp;
    let memo: string | null = null;
    if (input.type === "CHECK_OUT" && latest?.type === "CHECK_IN") {
      if (isCheckOutPastWindow(latest.timestamp, timestamp)) {
        const resolved = resolveLateCheckOutTimestamp(latest.timestamp, tz);
        recordTimestamp = resolved.timestamp;
        memo = `[SYSTEM_CORRECTION] reason=STALE_CHECK_IN actualRequestedAt=${timestamp.toISOString()} correctedRecordedAt=${recordTimestamp.toISOString()} basis=${formatLateCheckOutBasisLabel(resolved.basis, "en")}`;
      } else {
        const capped = capCheckOutTimestamp(latest.timestamp, timestamp);
        recordTimestamp = capped.timestamp;
        if (capped.capped) {
          memo = `[SYSTEM_CORRECTION] reason=MAX_SHIFT_WORK_21H actualRequestedAt=${timestamp.toISOString()} correctedRecordedAt=${recordTimestamp.toISOString()}`;
        }
      }
    }

    return tx.attendanceRecord.create({
      data: {
        companyId: input.companyId,
        employeeId: input.employeeId,
        type: input.type,
        timestamp: recordTimestamp,
        recordTimezone: tz,
        latitude: 0,
        longitude: 0,
        accuracy: null,
        distanceFromSite: 0,
        outsideGeofence: false,
        status: "APPROVED",
        memo,
        deviceInfo: "DOOR_TERMINAL",
        isLate: false,
        isEarlyLeave: false,
        isOvertime: false,
        isHolidayWork: false,
        lateMinutes: 0,
        overtimeMinutes: 0,
      },
      select: { id: true, type: true, timestamp: true },
    });
  });

  return record;
}

type DoorMatchOpts = {
  /** InsightFace V2용 JPEG data URL — 있으면 1:1 하이브리드 검증 */
  faceImageDataUrl?: string | null;
};

/**
 * 출입문 1:N — V1으로 식별 후 출퇴근 1:1 하이브리드(V1+V2) 검증.
 * (기존 doorMatchThreshold 단독은 로그인보다 엄격해 동일 얼굴이 거절될 수 있었음)
 */
export async function matchFaceDoorEmployee(
  probe: number[],
  companyId: string,
  opts?: DoorMatchOpts
): Promise<{ id: string; name: string } | null> {
  const employees = await getDoorEmployeesForMatch(companyId);
  if (employees.length === 0) return null;

  const policy = resolveFaceIdentityPolicy();
  const candidates = employees.map((e) => ({
    id: e.id,
    name: e.name,
    descriptors: e.descriptors,
  }));

  const result = identifyEmployeeAmongCandidates(candidates, probe, policy, {
    purpose: "door",
    thresholdOverride: policy.loginMatchThreshold,
  });
  if (result.status !== "PASS") return null;

  const emp = employees.find((e) => e.id === result.employeeId);
  if (!emp) return null;

  const hybrid = await matchFaceHybrid({
    credentials: emp.credentials,
    probe128: probe,
    faceImageDataUrl: opts?.faceImageDataUrl,
    purpose: "punch",
  });
  if (!hybrid.matched) return null;

  return { id: emp.id, name: emp.name };
}

/** Multi-frame door identification — 합의 실패 시 평균 단일 프레임으로 폴백(로그인과 동일 경로) */
export async function matchFaceDoorEmployeeMultiFrame(
  probes: number[][],
  companyId: string,
  opts?: DoorMatchOpts
): Promise<{ id: string; name: string } | null> {
  const unique = dedupeFaceProbes(probes);
  const policy = resolveFaceIdentityPolicy();

  if (unique.length >= policy.multiFrameRequiredMatches) {
    const employees = await getDoorEmployeesForMatch(companyId);
    const candidates = employees.map((e) => ({
      id: e.id,
      name: e.name,
      descriptors: e.descriptors,
    }));

    const mf = confirmMultiFrameIdentity(unique, candidates, policy, {
      purpose: "door",
      thresholdOverride: policy.loginMatchThreshold,
      minConfidencePercent: policy.loginMinConfidencePercent,
    });
    if (mf.status === "PASS") {
      const emp = employees.find((e) => e.id === mf.employeeId);
      if (emp) {
        const averaged = averageFaceDescriptors(unique);
        if (averaged) {
          const hybrid = await matchFaceHybrid({
            credentials: emp.credentials,
            probe128: averaged,
            faceImageDataUrl: opts?.faceImageDataUrl,
            purpose: "punch",
          });
          if (hybrid.matched) return { id: emp.id, name: emp.name };
        }
      }
    }
  }

  const averaged = averageFaceDescriptors(unique.length > 0 ? unique : probes);
  if (!averaged) return null;
  return matchFaceDoorEmployee(averaged, companyId, opts);
}

export function parseDoorFaceDescriptor(raw: unknown): number[] | null {
  if (Array.isArray(raw)) {
    return parseFaceDescriptor(raw);
  }
  return null;
}

export { FACE_DESCRIPTOR_LENGTH };
