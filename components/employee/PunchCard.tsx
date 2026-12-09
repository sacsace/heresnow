"use client";

import { CheckInPushBanner } from "@/components/employee/CheckInPushBanner";
import { FaceVerificationCapture } from "@/components/employee/FaceVerificationCapture";
import { FaceEnrollmentCapture } from "@/components/employee/FaceEnrollmentCapture";
import { loadFaceModels } from "@/lib/faceRecognitionClient";
import { StaticMap } from "@/components/admin/StaticMap";
import { AttendanceTrustHero } from "@/components/ui/AttendanceTrustHero";
import { useI18n } from "@/components/LanguageProvider";
import { statusBadge } from "@/lib/statusBadge";
import {
  bannerInfo,
  bannerWarning,
  btnPrimary,
  btnSecondary,
  btnSuccessFull,
  card,
  cardBody,
  cardHeader,
  hint,
  input,
  label,
  segmentedBtn,
  segmentedWrap,
  bannerSuccess,
  errorText,
  table,
  tableHead,
  tableRow,
  tableWrap,
  td,
  th,
} from "@/lib/uiStyles";
import { usePunchStatus } from "@/hooks/usePunchStatus";
import { useAppleConfirm } from "@/hooks/useAppleConfirm";
import { formatDurationMinutes } from "@/components/admin/attendance/helpers";
import {
  DEFAULT_COMPANY_TIMEZONE,
  formatDateInCompanyTz,
  formatTimeInCompanyTz,
  recordDisplayTimezone,
} from "@/lib/companyTimezones";
import { formatCheckOutDisplay, isAutoCheckOutMemo } from "@/lib/autoCheckOutDisplay";
import type { AttendanceType } from "@prisma/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

function recordStatusLabel(
  status: string,
  t: (key: string) => string
): string {
  if (status === "PENDING") return t("employee.recordStatusPending");
  if (status === "APPROVED") return t("employee.recordStatusApproved");
  if (status === "REJECTED") return t("employee.recordStatusRejected");
  return status;
}

type RecordRow = {
  id: string;
  type: AttendanceType;
  timestamp: string;
  recordTimezone?: string | null;
  status: string;
  distanceFromSite: number;
  latitude: number;
  longitude: number;
  memo: string | null;
  isBusinessTrip: boolean;
  businessTripLocation: string | null;
  businessTripReason: string | null;
  isLate: boolean;
  isEarlyLeave: boolean;
  isOvertime: boolean;
  isHolidayWork: boolean;
  lateMinutes: number;
  overtimeMinutes: number;
  site: { name: string } | null;
  exception: { status: string } | null;
};

type PunchCardProps = {
  /** full: employee page · embedded: admin (no hero) */
  variant?: "full" | "embedded";
  showRecentRecords?: boolean;
};

export function PunchCard({ variant = "full", showRecentRecords }: PunchCardProps) {
  const embedded = variant === "embedded";
  const showRecords = showRecentRecords ?? !embedded;
  const { t, locale } = useI18n();
  const { confirm, dialog: confirmDialog } = useAppleConfirm();
  const dateLocale = locale === "en" ? "en-US" : "ko-KR";
  const photoInputRef = useRef<HTMLInputElement>(null);
  const enrollSectionRef = useRef<HTMLDivElement>(null);
  const [checkInMode, setCheckInMode] = useState<"normal" | "businessTrip">("normal");
  const [businessTripLocation, setBusinessTripLocation] = useState("");
  const [businessTripReason, setBusinessTripReason] = useState("");
  const [earlyLeaveReason, setEarlyLeaveReason] = useState("");
  const [overtimeReason, setOvertimeReason] = useState("");
  const [reCheckInReason, setReCheckInReason] = useState("");
  const [checkOutFaceStarted, setCheckOutFaceStarted] = useState(false);
  const [memo, setMemo] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [faceRecognitionEnabled, setFaceRecognitionEnabled] = useState<boolean | null>(null);
  const [faceEnrolled, setFaceEnrolled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [mapBusy, setMapBusy] = useState(false);
  const [feedback, setFeedback] = useState<
    | { kind: "punch"; data: Record<string, unknown> }
    | { kind: "success"; key: string }
    | { kind: "error"; text: string; locale: typeof locale }
    | null
  >(null);
  const setPunchError = useCallback((text: string) => setFeedback({ kind: "error", text, locale }), [locale]);
  const [previewCoords, setPreviewCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [companyTimezone, setCompanyTimezone] = useState(DEFAULT_COMPANY_TIMEZONE);
  const { status: punchStatus, loading: punchStatusLoading, reload: reloadPunchStatus } =
    usePunchStatus();

  /**
   * records 는 timestamp DESC 정렬. 인접한 CHECK_IN ↔ CHECK_OUT 을 한 줄로 묶어
   * (출근, 퇴근) 쌍을 만든다. 매칭되지 않은 단독 기록은 한쪽이 null 인 쌍으로 표시.
   */
  const pairedRecords = useMemo(() => {
    const asc = [...records].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
    const pairs: { key: string; checkIn: RecordRow | null; checkOut: RecordRow | null }[] = [];
    let openCheckIn: RecordRow | null = null;
    for (const r of asc) {
      if (r.type === "CHECK_IN") {
        if (openCheckIn) {
          pairs.push({ key: openCheckIn.id, checkIn: openCheckIn, checkOut: null });
        }
        openCheckIn = r;
      } else {
        if (openCheckIn) {
          pairs.push({ key: `${openCheckIn.id}-${r.id}`, checkIn: openCheckIn, checkOut: r });
          openCheckIn = null;
        } else {
          pairs.push({ key: r.id, checkIn: null, checkOut: r });
        }
      }
    }
    if (openCheckIn) {
      pairs.push({ key: openCheckIn.id, checkIn: openCheckIn, checkOut: null });
    }
    return pairs.reverse();
  }, [records]);

  function checkInBlockMessage(): string | null {
    if (!punchStatus?.checkInBlock) return punchStatus?.checkInMessage ?? null;
    if (punchStatus.checkInBlock === "ALREADY_CHECKED_IN") return t("employee.alreadyCheckedIn");
    if (punchStatus.checkInBlock === "COOLDOWN") return t("employee.cooldownBlocked");
    return punchStatus.checkInMessage;
  }

  const loadFaceStatus = useCallback(async () => {
    const r = await fetch("/api/employee/face");
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      const enabled = Boolean((j as { faceRecognitionEnabled?: boolean }).faceRecognitionEnabled);
      setFaceRecognitionEnabled(enabled);
      setFaceEnrolled(
        enabled ? Boolean((j as { enrolled?: boolean }).enrolled) : true
      );
      if (enabled) {
        void loadFaceModels().catch(() => {
          /* FaceCapture 에서 재시도 */
        });
      }
    } else {
      setFaceRecognitionEnabled(true);
      setFaceEnrolled(false);
    }
  }, []);

  const loadRecords = useCallback(async () => {
    try {
      const r = await fetch("/api/attendance/me?limit=20");
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        const tz =
          typeof j.timezone === "string" && j.timezone.trim()
            ? j.timezone.trim()
            : DEFAULT_COMPANY_TIMEZONE;
        setCompanyTimezone(tz);
        setRecords(Array.isArray(j.records) ? j.records : []);
      }
    } catch (e) {
      console.error("[PunchCard loadRecords]", e);
    }
  }, []);

  useEffect(() => {
    void loadFaceStatus();
    void loadRecords();
  }, [loadFaceStatus, loadRecords]);

  useEffect(() => {
    if (!punchStatus?.canCheckOut) {
      setCheckOutFaceStarted(false);
    }
  }, [punchStatus?.canCheckOut]);

  useEffect(() => {
    const faceRequired = faceRecognitionEnabled !== false;
    const faceStatusReady = faceRecognitionEnabled !== null && faceEnrolled !== null;
    const needsEnroll =
      faceRequired && faceStatusReady && faceEnrolled === false && !punchStatusLoading;
    if (needsEnroll && checkOutFaceStarted) {
      setCheckOutFaceStarted(false);
    }
  }, [
    faceRecognitionEnabled,
    faceEnrolled,
    punchStatusLoading,
    checkOutFaceStarted,
  ]);

  useEffect(() => {
    const faceRequired = faceRecognitionEnabled !== false;
    const faceStatusReady = faceRecognitionEnabled !== null && faceEnrolled !== null;
    const needsEnroll =
      faceRequired && faceStatusReady && faceEnrolled === false && !punchStatusLoading;
    const canCheckInNow = Boolean(punchStatus?.canCheckIn);
    const canCheckOutNow = Boolean(punchStatus?.canCheckOut);
    if (!needsEnroll || canCheckInNow || !canCheckOutNow) return;
    const timer = window.setTimeout(() => {
      enrollSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    faceRecognitionEnabled,
    faceEnrolled,
    punchStatusLoading,
    punchStatus?.canCheckIn,
    punchStatus?.canCheckOut,
  ]);

  useEffect(() => {
    if (!photoFile) {
      setPhotoPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photoFile]);

  function clearPhoto() {
    setPhotoFile(null);
    if (photoInputRef.current) photoInputRef.current.value = "";
  }

  function onPhotoSelected(file: File | null) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPunchError(t("employee.photoInvalidType"));
      return;
    }
    if (file.size > 900_000) {
      setPunchError(t("employee.photoTooLarge"));
      clearPhoto();
      return;
    }
    setFeedback(null);
    setPhotoFile(file);
  }

  function readPositionOnce(): Promise<GeolocationPosition> {
    return new Promise((resolve, reject) => {
      if (typeof window !== "undefined" && !window.isSecureContext) {
        reject(new Error(t("employee.geoInsecureContext")));
        return;
      }
      if (!navigator.geolocation) {
        reject(new Error(t("employee.geoUnsupported")));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        resolve,
        (err) => {
          // iOS Safari 의 권한 거부/측위 실패에 사람이 읽을 수 있는 메시지 부여
          let msg = t("employee.geoFail");
          if (err && typeof err === "object" && "code" in err) {
            const code = (err as GeolocationPositionError).code;
            if (code === 1) msg = t("employee.geoPermissionDenied");
            else if (code === 2) msg = t("employee.geoPositionUnavailable");
            else if (code === 3) msg = t("employee.geoTimeout");
          }
          reject(new Error(msg));
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 20000,
        }
      );
    });
  }

  /** 캐시·저정밀 GPS — 출퇴근 API를 먼저 보낼 때 사용 */
  function readPositionFast(): Promise<GeolocationPosition | null> {
    return new Promise((resolve) => {
      if (typeof window !== "undefined" && !window.isSecureContext) {
        resolve(null);
        return;
      }
      if (!navigator.geolocation) {
        resolve(null);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve(pos),
        () => resolve(null),
        {
          enableHighAccuracy: false,
          maximumAge: 300_000,
          timeout: 4000,
        }
      );
    });
  }

  async function resolveCoordsForPunch(): Promise<{
    lat: number;
    lng: number;
    accuracy?: number;
    needsRefine: boolean;
  }> {
    if (previewCoords) {
      return {
        lat: previewCoords.lat,
        lng: previewCoords.lng,
        needsRefine: true,
      };
    }
    const fast = await readPositionFast();
    if (fast) {
      return {
        lat: fast.coords.latitude,
        lng: fast.coords.longitude,
        accuracy: fast.coords.accuracy,
        needsRefine: true,
      };
    }
    return { lat: 0, lng: 0, needsRefine: true };
  }

  async function refineAttendanceLocation(recordId: string) {
    try {
      const pos = await readPositionOnce();
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      setPreviewCoords({ lat, lng });
      await fetch(`/api/attendance/${recordId}/location`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          latitude: lat,
          longitude: lng,
          accuracy: pos.coords.accuracy,
        }),
      });
      await loadRecords();
    } catch {
      // 출퇴근은 이미 저장됨 — 위치 보정만 실패
    }
  }

  async function fileToDataUrl(f: File): Promise<string | null> {
    if (f.size > 900_000) {
      setPunchError(t("employee.photoTooLarge"));
      return null;
    }
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
      r.onerror = () => reject(new Error("read fail"));
      r.readAsDataURL(f);
    });
  }

  async function loadMapPreview() {
    setMapBusy(true);
    setFeedback(null);
    try {
      const pos = await readPositionOnce();
      setPreviewCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    } catch (e: unknown) {
      if (e && typeof e === "object" && "message" in e) {
        setPunchError(String((e as { message?: string }).message));
      } else {
        setPunchError(t("employee.geoFail"));
      }
    }
    setMapBusy(false);
  }

  function validateBusinessTripFields(): boolean {
    if (checkInMode !== "businessTrip") return true;
    if (!businessTripReason.trim()) {
      setPunchError(t("employee.businessTripReasonRequired"));
      return false;
    }
    return true;
  }

  async function postAttendance(
    body: Record<string, unknown>,
    acknowledgeGeofence = false
  ): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; message: string }> {
    const res = await fetch("/api/attendance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, acknowledgeGeofence }),
    });
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (res.status === 409 && j.code === "GEOFENCE_WARNING" && !acknowledgeGeofence) {
      const siteName = typeof j.siteName === "string" ? j.siteName : "";
      const distance =
        typeof j.distanceMeters === "number" ? Math.round(j.distanceMeters) : "?";
      const allowed =
        typeof j.allowedRadius === "number" ? Math.round(j.allowedRadius) : "?";
      const confirmMsg = t("employee.geofenceConfirm")
        .replace("{site}", siteName)
        .replace("{distance}", String(distance))
        .replace("{radius}", String(allowed));
      const ok = await confirm({
        title: t("employee.geofenceConfirmTitle"),
        message: confirmMsg,
        confirmLabel: t("common.confirm"),
        cancelLabel: t("common.cancel"),
      });
      if (ok) {
        return postAttendance(body, true);
      }
      return {
        ok: false,
        message:
          typeof j.error === "string" ? j.error : t("employee.geofenceCancelled"),
      };
    }

    if (!res.ok) {
      const code = typeof j.code === "string" ? j.code : "";
      if (code === "EARLY_LEAVE_REASON_REQUIRED") {
        return { ok: false, message: t("employee.earlyLeaveReasonRequired") };
      }
      if (code === "OVERTIME_REASON_REQUIRED") {
        return { ok: false, message: t("employee.overtimeReasonRequired") };
      }
      if (code === "RECHECK_IN_REASON_REQUIRED") {
        return { ok: false, message: t("employee.reCheckInReasonRequired") };
      }
      if (code === "MIN_INTERVAL" || code === "CHECK_OUT_BLOCKED") {
        return { ok: false, message: t("employee.checkOutCooldown") };
      }
      if (code === "ALREADY_CHECKED_IN") {
        return { ok: false, message: t("employee.alreadyCheckedIn") };
      }
      if (code === "COOLDOWN") {
        return { ok: false, message: t("employee.cooldownBlocked") };
      }
      if (code === "NOT_CHECKED_IN") {
        return { ok: false, message: t("employee.notCheckedIn") };
      }
      if (code === "CHECK_IN_BLOCKED") {
        return { ok: false, message: t("employee.checkInBlocked") };
      }
      if (code === "PUNCH_STATE_CHANGED") {
        return { ok: false, message: t("employee.punchStateChanged") };
      }
      const err = j.error as unknown;
      return {
        ok: false,
        message:
          typeof err === "string" ? err : t("employee.saveFail"),
      };
    }

    return { ok: true, data: j };
  }

  function punchSuccessMessage(data: Record<string, unknown>): string {
    const code = typeof data.messageCode === "string" ? data.messageCode : "";
    if (code === "EARLY_LEAVE_PENDING") return t("employee.earlyLeavePending");
    if (code === "OVERTIME_PENDING") return t("employee.overtimePending");
    if (code === "RECHECK_IN_PENDING") return t("employee.reCheckInPending");
    if (code === "OUTSIDE_GEOFENCE") return t("employee.outsideGeofenceRecorded");
    if (code === "LATE_CHECK_OUT") {
      return formatLateCheckOutMessage(data.lateCheckOutRecordedAt, data.lateCheckOutTimeBasis) ?? t("employee.punchOk");
    }
    return t("employee.punchOk");
  }

  async function submitCheckIn(
    faceDescriptor?: number[],
    faceImage?: string | null
  ): Promise<boolean> {
    if (!punchStatus?.canCheckIn) {
      setPunchError(checkInBlockMessage() ?? t("employee.alreadyCheckedIn"));
      return false;
    }
    if (!validateBusinessTripFields()) return false;
    if (punchStatus?.reCheckInApprovalRequired && !reCheckInReason.trim()) {
      setPunchError(t("employee.reCheckInReasonRequired"));
      return false;
    }

    setFeedback(null);
    setBusy(true);
    try {
      const { lat, lng, accuracy: acc, needsRefine } = await resolveCoordsForPunch();
      if (lat !== 0 || lng !== 0) {
        setPreviewCoords({ lat, lng });
      }

      let photoUrl: string | null = null;
      if (photoFile) {
        photoUrl = await fileToDataUrl(photoFile);
        if (!photoUrl) {
          setBusy(false);
          return false;
        }
      }
      const result = await postAttendance({
        type: "CHECK_IN",
        latitude: lat,
        longitude: lng,
        accuracy: acc,
        isBusinessTrip: checkInMode === "businessTrip",
        businessTripLocation:
          checkInMode === "businessTrip" ? businessTripLocation.trim() : undefined,
        businessTripReason:
          checkInMode === "businessTrip" ? businessTripReason.trim() : undefined,
        memo: checkInMode === "normal" ? memo.trim() || undefined : undefined,
        reCheckInReason: reCheckInReason.trim() || undefined,
        photoUrl: photoUrl || undefined,
        ...(faceDescriptor ? { faceDescriptor } : {}),
        ...(faceImage ? { faceImage } : {}),
      });
      if (!result.ok) {
        setPunchError(result.message);
        setBusy(false);
        return false;
      }
      const j = result.data;
      setFeedback({ kind: "punch", data: j });
      setMemo("");
      setBusinessTripLocation("");
      setBusinessTripReason("");
      setReCheckInReason("");
      setCheckInMode("normal");
      clearPhoto();
      const recordId = typeof j.id === "string" ? j.id : null;
      setBusy(false);
      void loadRecords();
      void reloadPunchStatus();
      if (recordId && needsRefine) {
        void refineAttendanceLocation(recordId);
      }
      return true;
    } catch (e: unknown) {
      if (e && typeof e === "object" && "message" in e) {
        setPunchError(String((e as { message?: string }).message));
      } else {
        setPunchError(t("employee.networkError"));
      }
      setBusy(false);
      return false;
    }
  }

  async function submitCheckOut(
    faceDescriptor?: number[],
    faceImage?: string | null
  ): Promise<boolean> {
    if (punchStatus?.earlyLeaveExpected && !punchStatus?.lateCheckOutPastWindow && !earlyLeaveReason.trim()) {
      setPunchError(t("employee.earlyLeaveReasonRequired"));
      return false;
    }
    if (punchStatus?.overtimeExpected && !punchStatus?.lateCheckOutPastWindow && !overtimeReason.trim()) {
      setPunchError(t("employee.overtimeReasonRequired"));
      return false;
    }

    setFeedback(null);
    setBusy(true);
    try {
      const { lat, lng, accuracy: acc, needsRefine } = await resolveCoordsForPunch();
      if (lat !== 0 || lng !== 0) {
        setPreviewCoords({ lat, lng });
      }

      const result = await postAttendance({
        type: "CHECK_OUT",
        latitude: lat,
        longitude: lng,
        accuracy: acc,
        memo: memo.trim() || undefined,
        earlyLeaveReason: earlyLeaveReason.trim() || undefined,
        overtimeReason: overtimeReason.trim() || undefined,
        ...(faceDescriptor ? { faceDescriptor } : {}),
        ...(faceImage ? { faceImage } : {}),
      });
      if (!result.ok) {
        if (
          result.message === t("employee.earlyLeaveReasonRequired") ||
          result.message === t("employee.overtimeReasonRequired")
        ) {
          await reloadPunchStatus();
        }
        setPunchError(result.message);
        setBusy(false);
        return false;
      }
      const j = result.data;
      setFeedback({ kind: "punch", data: j });
      setMemo("");
      setEarlyLeaveReason("");
      setOvertimeReason("");
      const recordId = typeof j.id === "string" ? j.id : null;
      setBusy(false);
      void loadRecords();
      void reloadPunchStatus();
      if (recordId && needsRefine) {
        void refineAttendanceLocation(recordId);
      }
      return true;
    } catch (e: unknown) {
      if (e && typeof e === "object" && "message" in e) {
        setPunchError(String((e as { message?: string }).message));
      } else {
        setPunchError(t("employee.networkError"));
      }
      setBusy(false);
      return false;
    }
  }

  const faceRequired = faceRecognitionEnabled !== false;
  const faceStatusReady = faceRecognitionEnabled !== null && faceEnrolled !== null;
  const readyForPunch =
    faceStatusReady && (!faceRequired || faceEnrolled === true);
  const canCheckIn = Boolean(punchStatus?.canCheckIn);
  const canCheckOut = Boolean(punchStatus?.canCheckOut);
  const needsFaceEnroll =
    faceRequired &&
    faceStatusReady &&
    faceEnrolled === false &&
    !punchStatusLoading;
  const showCheckIn = readyForPunch && canCheckIn && !punchStatusLoading;
  /** 출근·퇴근 모두 안면 등록이 필요할 때 등록 UI를 노출한다. */
  const showFaceEnroll = needsFaceEnroll;

  function focusFaceEnroll() {
    enrollSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const checkInNotice = checkInBlockMessage();
  /** busy(저장 중)로 FaceCapture 를 끄면 카메라 루프가 끊겨 재시도가 멈춤 — 폼 검증만 반영 */
  const checkInFaceDisabled =
    (Boolean(punchStatus?.reCheckInApprovalRequired) && !reCheckInReason.trim()) ||
    (checkInMode === "businessTrip" &&
      (!businessTripLocation.trim() || !businessTripReason.trim()));
  const checkOutSubmitLabel =
    punchStatus?.earlyLeaveExpected && !punchStatus?.lateCheckOutPastWindow
      ? t("employee.earlyLeaveSubmitButton")
      : punchStatus?.overtimeExpected && !punchStatus?.lateCheckOutPastWindow
        ? t("employee.overtimeSubmitButton")
        : t("employee.checkOutOnly");
  const checkOutFaceDisabled =
    (Boolean(punchStatus?.earlyLeaveExpected) &&
      !punchStatus?.lateCheckOutPastWindow &&
      !earlyLeaveReason.trim()) ||
    (Boolean(punchStatus?.overtimeExpected) &&
      !punchStatus?.lateCheckOutPastWindow &&
      !overtimeReason.trim());

  function formatLateCheckOutMessage(timestamp: unknown, basis: unknown): string | null {
    if (typeof timestamp !== "string" || (basis !== "MAX_WORK_HOURS" && basis !== "END_OF_DAY")) return null;
    const time = formatTimeInCompanyTz(timestamp, companyTimezone, dateLocale);
    const basisText = t(basis === "MAX_WORK_HOURS" ? "employee.lateCheckOutBasisMaxWork" : "employee.lateCheckOutBasisEndOfDay");
    return t("employee.lateCheckOutRecordedPreview")
      .replace("{time}", time)
      .replace("{basis}", basisText);
  }

  const lateCheckOutRecordedPreview = formatLateCheckOutMessage(
    punchStatus?.lateCheckOutRecordedAt,
    punchStatus?.lateCheckOutTimeBasis
  );

  const memoSection =
    checkInMode === "normal" ? (
      <div className="mt-4 border-t border-[var(--separator)] pt-4">
        <label className={label}>{t("employee.memoOptional")}</label>
        <textarea
          className={`${input} mt-1.5`}
          rows={2}
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder={t("employee.memoPlaceholder")}
          disabled={busy}
        />
      </div>
    ) : null;

  const locationPreviewSection = (
    <div className="mt-4 border-t border-[var(--separator)] pt-4">
      <p className="text-[0.9375rem] font-semibold text-[var(--foreground)]">{t("employee.locationMap")}</p>
      <p className={`mt-0.5 ${hint}`}>{t("employee.locationMapLead")}</p>
      <button
        type="button"
        disabled={busy || mapBusy}
        onClick={() => void loadMapPreview()}
        className={`mt-2 ${btnSecondary}`}
      >
        {mapBusy ? t("employee.readingLocation") : t("employee.showOnMap")}
      </button>
      {previewCoords && (
        <div className="mt-3">
          <StaticMap
            lat={previewCoords.lat}
            lng={previewCoords.lng}
            label={t("employee.currentLocation")}
            noKeyFallback="embed"
          />
          <p className="mt-1 break-all text-[0.6875rem] text-[var(--apple-label-tertiary)]">
            {previewCoords.lat.toFixed(6)}, {previewCoords.lng.toFixed(6)}
          </p>
        </div>
      )}
    </div>
  );

  const showCheckOut = canCheckOut && !punchStatusLoading;
  const punchFeedback = (
    <div role="status" aria-atomic="true">
      {busy ? (
        <p className={`mt-3 ${bannerInfo}`}>{t("common.processing")}</p>
      ) : feedback && (feedback.kind !== "error" || feedback.locale === locale) ? (
        <p className={`mt-3 break-words ${feedback.kind === "error" ? errorText : bannerSuccess}`}>
          {feedback.kind === "punch" ? punchSuccessMessage(feedback.data) : feedback.kind === "success" ? t(feedback.key) : feedback.text}
        </p>
      ) : null}
    </div>
  );

  return (
    <div className={embedded ? "min-w-0" : "min-w-0 space-y-6 sm:space-y-8"}>
      {!embedded && <AttendanceTrustHero variant="employee" />}
      {!embedded && <CheckInPushBanner />}

      <section className={card}>
        <div className={cardHeader}>
          <p className="text-[0.9375rem] font-semibold text-[var(--foreground)]">{t("employee.punchSection")}</p>
          <p className="mt-0.5 text-[0.75rem] text-[var(--apple-label-secondary)]">
            {faceRequired ? t("employee.checkInLeadWithFace") : t("employee.checkInLeadNoFace")}
          </p>
        </div>

        <div className={cardBody}>
        {punchStatusLoading && (
          <p className="text-[0.9375rem] text-[var(--apple-label-secondary)]">{t("common.loading")}</p>
        )}

        {!punchStatusLoading && punchStatus?.isCheckedIn && (
          <p className={`${bannerInfo} mt-4`}>{t("employee.alreadyCheckedIn")}</p>
        )}

        {!punchStatusLoading &&
          punchStatus?.isCheckedIn &&
          !canCheckOut &&
          punchStatus?.checkOutBlock === "MIN_INTERVAL" && (
            <p className={`${bannerWarning} mt-4`}>{t("employee.checkOutCooldown")}</p>
          )}

        {!punchStatusLoading && !canCheckIn && checkInNotice && !punchStatus?.isCheckedIn && (
          <p className={`${bannerInfo} mt-4`}>{checkInNotice}</p>
        )}

        {faceRecognitionEnabled === null && !punchStatusLoading && (
          <p className="text-[0.9375rem] text-[var(--apple-label-secondary)]">{t("common.loading")}</p>
        )}

        {!showCheckIn && !showCheckOut && punchFeedback}

        {showFaceEnroll && (
          <div ref={enrollSectionRef} className="mt-4">
            <FaceEnrollmentCapture
              disabled={busy}
              title={
                canCheckOut && !canCheckIn
                  ? t("employee.faceEnrollTitleCheckout")
                  : undefined
              }
              onEnrolled={() => {
                setFaceEnrolled(true);
                setFeedback({ kind: "success", key: "employee.faceEnrollOk" });
              }}
              onError={setPunchError}
            />
          </div>
        )}

        {showCheckIn && (
          <>
            <div className={`mt-4 ${segmentedWrap}`}>
              <button
                type="button"
                disabled={busy}
                onClick={() => setCheckInMode("normal")}
                className={segmentedBtn(checkInMode === "normal")}
              >
                {t("employee.checkInModeNormal")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setCheckInMode("businessTrip")}
                className={segmentedBtn(checkInMode === "businessTrip")}
              >
                {t("employee.checkInModeBusinessTrip")}
              </button>
            </div>

            {checkInMode === "businessTrip" && (
              <div className={`mt-4 space-y-3 border-t border-[var(--separator)] pt-4 ${bannerWarning}`}>
                <p className="!bg-transparent !p-0 text-[0.8125rem]">
                  {faceRequired ? t("employee.businessTripHint") : t("employee.businessTripHintNoFace")}
                </p>
                <label className={label}>
                  {t("employee.businessTripLocationLabel")}
                  <span className="text-[var(--apple-red)]"> *</span>
                </label>
                <input
                  type="text"
                  className={input}
                  value={businessTripLocation}
                  onChange={(e) => setBusinessTripLocation(e.target.value)}
                  placeholder={t("employee.businessTripLocationPlaceholder")}
                  maxLength={200}
                  disabled={busy}
                />
                <label className={label}>
                  {t("employee.businessTripReasonLabel")}
                  <span className="text-[var(--apple-red)]"> *</span>
                </label>
                <textarea
                  className={`${input} min-h-[5rem]`}
                  rows={3}
                  value={businessTripReason}
                  onChange={(e) => setBusinessTripReason(e.target.value)}
                  placeholder={t("employee.businessTripReasonPlaceholder")}
                  maxLength={2000}
                  disabled={busy}
                />
              </div>
            )}

            {punchStatus?.reCheckInApprovalRequired && checkInMode === "normal" && (
              <div className={`mt-4 space-y-3 border-t border-[var(--separator)] pt-4 ${bannerWarning}`}>
                <p className="!bg-transparent !p-0 text-[0.8125rem]">
                  {t("employee.reCheckInNotice")}
                </p>
                <label className={label}>
                  {t("employee.reCheckInReasonLabel")}
                  <span className="text-[var(--apple-red)]"> *</span>
                </label>
                <textarea
                  className={`${input} min-h-[5rem]`}
                  rows={3}
                  value={reCheckInReason}
                  onChange={(e) => setReCheckInReason(e.target.value)}
                  placeholder={t("employee.reCheckInReasonPlaceholder")}
                  maxLength={2000}
                  disabled={busy}
                />
              </div>
            )}

            {faceRequired ? (
              <div className="mt-4">
                <FaceVerificationCapture
                  disabled={checkInFaceDisabled}
                  onVerified={(descriptor, ctx) =>
                    submitCheckIn(descriptor, ctx?.previewUrl)
                  }
                  onError={setPunchError}
                />
              </div>
            ) : (
              <div className="mt-4">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submitCheckIn()}
                  className={btnSuccessFull}
                >
                  {punchStatus?.reCheckInApprovalRequired
                    ? t("employee.reCheckInSubmitButton")
                    : t("employee.checkInButton")}
                </button>
              </div>
            )}
          </>
        )}

        {showCheckIn && punchFeedback}
        {showCheckIn && checkInMode === "normal" && memoSection}

        {showCheckIn && (
          <div className="mt-4 border-t border-[var(--separator)] pt-4">
            <p className="text-[0.9375rem] font-semibold text-[var(--foreground)]">{t("employee.photoCheckInLabel")}</p>
            <p className={`mt-0.5 ${hint}`}>{t("employee.photoAttached")}</p>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              onChange={(e) => onPhotoSelected(e.target.files?.[0] ?? null)}
            />
            {!photoPreviewUrl ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => photoInputRef.current?.click()}
                className={`mt-3 flex min-h-[2.75rem] w-full touch-manipulation items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--separator-opaque)] bg-[var(--grouped-bg)] py-2.5 text-sm font-medium text-[var(--foreground)] active:bg-[var(--fill-tertiary)] disabled:opacity-50`}
              >
                <CameraIcon />
                {t("employee.photoTakeButton")}
              </button>
            ) : (
              <div className="mt-3 space-y-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photoPreviewUrl}
                  alt=""
                  className="mx-auto max-h-40 w-full rounded-xl object-contain ring-1 ring-black/[0.06]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => photoInputRef.current?.click()}
                    className={`${btnSecondary} w-full py-2.5 text-[0.9375rem]`}
                  >
                    {t("employee.photoRetake")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={clearPhoto}
                    className={`${btnSecondary} w-full py-2.5 text-[0.9375rem] text-[var(--apple-red)]`}
                  >
                    {t("employee.photoRemove")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {showCheckIn && locationPreviewSection}

        {showCheckOut && (
          <div className="mt-6 border-t border-[var(--separator)] pt-5">
            {punchStatus?.lateCheckOutPastWindow && (
              <div className={`${bannerInfo} mb-3 space-y-2`}>
                <p className="!bg-transparent !p-0 text-[0.8125rem] font-semibold">
                  {t("employee.lateCheckOutNotice")}
                </p>
                {lateCheckOutRecordedPreview && (
                  <p className="!bg-transparent !p-0 text-[0.8125rem] font-medium text-[var(--foreground)]">
                    {lateCheckOutRecordedPreview}
                  </p>
                )}
              </div>
            )}
            {punchStatus?.earlyLeaveExpected && !punchStatus?.lateCheckOutPastWindow && (
              <div className={`${bannerWarning} mb-3 space-y-2`}>
                <p className="!bg-transparent !p-0 text-[0.8125rem] font-semibold">
                  {punchStatus.workEndTime
                    ? t("employee.earlyLeaveNoticeWithTime").replace(
                        "{time}",
                        punchStatus.workEndTime
                      )
                    : t("employee.earlyLeaveNotice")}
                </p>
                <label className={label}>
                  {t("employee.earlyLeaveReasonLabel")}
                  <span className="text-[var(--apple-red)]"> *</span>
                </label>
                <textarea
                  className={`${input} min-h-[5rem]`}
                  rows={3}
                  value={earlyLeaveReason}
                  onChange={(e) => setEarlyLeaveReason(e.target.value)}
                  placeholder={t("employee.earlyLeaveReasonPlaceholder")}
                  maxLength={2000}
                  disabled={busy}
                />
              </div>
            )}
            {punchStatus?.overtimeExpected && !punchStatus?.lateCheckOutPastWindow && (
              <div className={`${bannerInfo} mb-3 space-y-2`}>
                <p className="!bg-transparent !p-0 text-[0.8125rem] font-semibold">
                  {punchStatus.workEndTime
                    ? t("employee.overtimeNoticeWithTime").replace(
                        "{time}",
                        punchStatus.workEndTime
                      )
                    : t("employee.overtimeNotice")}
                </p>
                <label className={label}>
                  {t("employee.overtimeReasonLabel")}
                  <span className="text-[var(--apple-red)]"> *</span>
                </label>
                <textarea
                  className={`${input} min-h-[5rem]`}
                  rows={3}
                  value={overtimeReason}
                  onChange={(e) => setOvertimeReason(e.target.value)}
                  placeholder={t("employee.overtimeReasonPlaceholder")}
                  maxLength={2000}
                  disabled={busy}
                />
              </div>
            )}
            {faceRequired ? (
              needsFaceEnroll ? (
                <button
                  type="button"
                  disabled={checkOutFaceDisabled}
                  onClick={focusFaceEnroll}
                  className={
                    btnPrimary + " w-full min-h-[3rem] py-3.5 text-[1.0625rem] sm:min-h-[3.25rem]"
                  }
                >
                  {t("employee.faceEnrollFirstForCheckout")}
                </button>
              ) : !checkOutFaceStarted ? (
                <button
                  type="button"
                  disabled={checkOutFaceDisabled}
                  onClick={() => setCheckOutFaceStarted(true)}
                  className={
                    btnPrimary + " w-full min-h-[3rem] py-3.5 text-[1.0625rem] sm:min-h-[3.25rem]"
                  }
                >
                  {checkOutSubmitLabel}
                </button>
              ) : (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCheckOutFaceStarted(false)}
                    className={`${btnSecondary} w-full sm:w-auto`}
                  >
                    {t("common.cancel")}
                  </button>
                  <FaceVerificationCapture
                    disabled={checkOutFaceDisabled}
                    verifyTitle={t("employee.faceVerifyCheckoutTitle")}
                    verifyLead={t("employee.faceVerifyCheckoutLead")}
                    verifyButton={t("employee.faceVerifyCheckoutButton")}
                    onVerified={async (descriptor, ctx) => {
                      const ok = await submitCheckOut(descriptor, ctx?.previewUrl);
                      if (ok) setCheckOutFaceStarted(false);
                      return ok;
                    }}
                    onError={setPunchError}
                  />
                </div>
              )
            ) : (
              <button
                type="button"
                disabled={checkOutFaceDisabled}
                onClick={() => void submitCheckOut()}
                className={btnPrimary + " w-full min-h-[3rem] py-3.5 text-[1.0625rem] sm:min-h-[3.25rem]"}
              >
                {checkOutSubmitLabel}
              </button>
            )}
            {!showCheckIn && punchFeedback}
            {memoSection}
            {locationPreviewSection}
          </div>
        )}

        </div>
      </section>

      {showRecords && (
      <section className="!mt-10 sm:!mt-12">
        <p className="mb-3 px-1 text-[0.8125rem] font-semibold uppercase tracking-wide text-[var(--apple-label-secondary)]">
          {t("employee.recentRecords")}
        </p>
        <div className={tableWrap}>
          <table className={`${table} text-[0.875rem] sm:text-[0.9375rem]`}>
            <thead className={tableHead}>
              <tr>
                <th className={th}>{t("employee.recordsHeaderDate")}</th>
                <th className={th}>{t("employee.recordsHeaderCheckIn")}</th>
                <th className={th}>{t("employee.recordsHeaderCheckOut")}</th>
                <th className={`${th} hidden sm:table-cell`}>
                  {t("employee.recordsHeaderWorkHours")}
                </th>
                <th className={`${th} hidden md:table-cell`}>
                  {t("employee.recordsHeaderLocation")}
                </th>
                <th className={`${th} hidden sm:table-cell`}>
                  {t("employee.recordsHeaderFlags")}
                </th>
                <th className={`${th} text-right sm:text-left`}>
                  {t("employee.recordsHeaderStatus")}
                </th>
              </tr>
            </thead>
            <tbody>
              {pairedRecords.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-8 text-center text-[0.875rem] text-[var(--apple-label-tertiary)] sm:px-6"
                  >
                    {t("employee.recordsEmpty")}
                  </td>
                </tr>
              ) : (
                pairedRecords.map((pair) => {
                  const anchor = pair.checkIn ?? pair.checkOut!;
                  const anchorTz = recordDisplayTimezone(anchor, companyTimezone);
                  const dateText = formatDateInCompanyTz(
                    anchor.timestamp,
                    anchorTz,
                    dateLocale
                  );
                  const formatTime = (r: RecordRow) =>
                    formatTimeInCompanyTz(
                      r.timestamp,
                      recordDisplayTimezone(r, companyTimezone),
                      dateLocale
                    );
                  const locationName = anchor.isBusinessTrip && anchor.businessTripLocation
                    ? `${t("employee.recordBusinessTrip")} ${anchor.businessTripLocation}`
                    : anchor.site?.name ?? null;
                  const distanceText =
                    anchor.site && anchor.distanceFromSite > 0
                      ? t("employee.recordDistance").replace(
                          "{m}",
                          String(Math.round(anchor.distanceFromSite))
                        )
                      : !anchor.site
                        ? `${anchor.latitude.toFixed(5)}, ${anchor.longitude.toFixed(5)}`
                        : null;
                  const status = pair.checkOut?.status ?? pair.checkIn?.status ?? "APPROVED";
                  const isLate = pair.checkIn?.isLate;
                  const lateMin = pair.checkIn?.lateMinutes ?? 0;
                  const isEarly = pair.checkOut?.isEarlyLeave;
                  const isOvertime = pair.checkOut?.isOvertime;
                  const overtimeMin = pair.checkOut?.overtimeMinutes ?? 0;
                  const isHoliday = pair.checkIn?.isHolidayWork ?? pair.checkOut?.isHolidayWork;
                  const trip = pair.checkIn?.isBusinessTrip ? pair.checkIn : null;
                  const exception = pair.checkOut?.exception ?? pair.checkIn?.exception ?? null;

                  // 근무 시간 — 출근/퇴근이 모두 있을 때만 산출
                  let workHoursText: string | null = null;
                  let workTotalMin: number | null = null;
                  if (pair.checkIn && pair.checkOut) {
                    const diffMs =
                      new Date(pair.checkOut.timestamp).getTime() -
                      new Date(pair.checkIn.timestamp).getTime();
                    workTotalMin = Math.max(0, Math.round(diffMs / 60000));
                    if (workTotalMin < 60) {
                      workHoursText = t("admin.attendanceDurationMinutes").replace(
                        "{n}",
                        String(workTotalMin)
                      );
                    } else {
                      const h = Math.floor(workTotalMin / 60);
                      const m = workTotalMin % 60;
                      workHoursText =
                        m === 0
                          ? t("admin.attendanceDurationHours").replace("{h}", String(h))
                          : t("admin.attendanceDurationHm")
                              .replace("{h}", String(h))
                              .replace("{m}", String(m));
                    }
                  }
                  const STANDARD_WORK_MIN = 9 * 60;
                  const isUnderHours =
                    workTotalMin !== null && workTotalMin < STANDARD_WORK_MIN;

                  return (
                    <tr key={pair.key} className={tableRow}>
                      <td className={`${td} whitespace-nowrap text-[var(--apple-label-secondary)]`}>
                        {dateText}
                      </td>
                      <td className={`${td} whitespace-nowrap font-semibold tabular-nums`}>
                        {pair.checkIn ? (
                          formatTime(pair.checkIn)
                        ) : (
                          <span className="font-normal text-[var(--apple-label-tertiary)]">—</span>
                        )}
                      </td>
                      <td className={`${td} whitespace-nowrap font-semibold tabular-nums`}>
                        {pair.checkOut ? (
                          formatCheckOutDisplay(
                            formatTime(pair.checkOut),
                            isAutoCheckOutMemo(pair.checkOut.memo),
                            t
                          )
                        ) : (
                          <span className="font-normal text-[var(--apple-label-tertiary)]">—</span>
                        )}
                      </td>
                      <td
                        className={`${td} hidden whitespace-nowrap font-medium tabular-nums sm:table-cell ${
                          isUnderHours ? "!text-[var(--apple-red)]" : ""
                        }`}
                        title={
                          isUnderHours ? t("admin.attendanceWorkUnderTooltip") : undefined
                        }
                      >
                        {workHoursText ? (
                          isUnderHours ? (
                            <span className="font-semibold text-[var(--apple-red)]">
                              {workHoursText}
                            </span>
                          ) : (
                            workHoursText
                          )
                        ) : (
                          <span className="font-normal text-[var(--apple-label-tertiary)]">—</span>
                        )}
                      </td>
                      <td className={`${td} hidden md:table-cell`}>
                        {locationName || distanceText ? (
                          <div className="flex flex-col leading-tight">
                            {locationName && (
                              <span className="text-[var(--foreground)]">{locationName}</span>
                            )}
                            {distanceText && (
                              <span className="text-[0.75rem] text-[var(--apple-label-tertiary)]">
                                {distanceText}
                              </span>
                            )}
                            {trip?.businessTripReason && (
                              <span className="text-[0.75rem] text-[var(--apple-label-tertiary)]">
                                {t("employee.recordReason")}: {trip.businessTripReason}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[var(--apple-label-tertiary)]">—</span>
                        )}
                      </td>
                      <td className={`${td} hidden text-[0.75rem] sm:table-cell`}>
                        <div className="flex flex-col gap-0.5 leading-tight">
                          {isHoliday && (
                            <span className="font-medium text-violet-700">
                              {t("employee.flagHolidayWork")}
                            </span>
                          )}
                          {isLate && (
                            <span className="font-medium text-amber-800">
                              {lateMin > 0
                                ? t("employee.flagLateBy").replace(
                                    "{d}",
                                    formatDurationMinutes(lateMin, t)
                                  )
                                : t("employee.flagLate")}
                            </span>
                          )}
                          {isEarly && (
                            <span className="font-medium text-amber-800">
                              {t("employee.flagEarlyLeave")}
                            </span>
                          )}
                          {isOvertime && (
                            <span className="font-medium text-[var(--apple-blue)]">
                              {overtimeMin > 0
                                ? t("employee.flagOvertimeBy").replace(
                                    "{d}",
                                    formatDurationMinutes(overtimeMin, t)
                                  )
                                : t("employee.flagOvertime")}
                            </span>
                          )}
                          {exception && (
                            <span className="text-[var(--apple-label-tertiary)]">
                              {t("employee.recordExceptionApproval").replace(
                                "{status}",
                                recordStatusLabel(exception.status, t)
                              )}
                            </span>
                          )}
                          {!isHoliday && !isLate && !isEarly && !isOvertime && !exception && (
                            <span className="text-[var(--apple-label-tertiary)]">—</span>
                          )}
                        </div>
                      </td>
                      <td className={`${td} whitespace-nowrap text-right sm:text-left`}>
                        <span className={statusBadge(status)}>
                          {recordStatusLabel(status, t)}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}
      {confirmDialog}
    </div>
  );
}

function CameraIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5 shrink-0"
      aria-hidden
    >
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}
