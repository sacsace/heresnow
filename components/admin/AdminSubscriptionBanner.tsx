"use client";

import { useI18n } from "@/components/LanguageProvider";
import { isSubscriptionExpired } from "@/lib/subscriptionAccess";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type SubscriptionInfo = {
  subscriptionEndsAt: string | null;
  timezone: string;
};

type Props = {
  companyId?: string;
};

function formatSubscriptionDate(
  iso: string,
  timeZone: string,
  locale: string
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(locale === "en" ? "en-IN" : "ko-KR", {
    timeZone: timeZone || "Asia/Kolkata",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function daysUntil(iso: string): number | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.ceil((d.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

/** 회사 시간대 기준으로 구독 만료일을 표시합니다. */
export function AdminSubscriptionBanner({ companyId }: Props = {}) {
  const { t, locale } = useI18n();
  const [info, setInfo] = useState<SubscriptionInfo | null>(null);

  const load = useCallback(async () => {
    const qs = companyId ? `?companyId=${encodeURIComponent(companyId)}` : "";
    const r = await fetch(`/api/admin/dashboard/today${qs}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return;
    setInfo({
      subscriptionEndsAt:
        typeof j.subscriptionEndsAt === "string" ? j.subscriptionEndsAt : null,
      timezone: typeof j.timezone === "string" ? j.timezone : "Asia/Kolkata",
    });
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!info) return null;

  const endsLabel = info.subscriptionEndsAt
    ? formatSubscriptionDate(info.subscriptionEndsAt, info.timezone, locale)
    : "—";
  const days = info.subscriptionEndsAt ? daysUntil(info.subscriptionEndsAt) : null;
  const expired = info.subscriptionEndsAt !== null && isSubscriptionExpired(new Date(info.subscriptionEndsAt));
  const expiresToday = info.subscriptionEndsAt !== null &&
    endsLabel === formatSubscriptionDate(new Date().toISOString(), info.timezone, locale);
  const expiringSoon = days !== null && days >= 0 && days <= 14;

  const tone = expired
    ? "text-[var(--apple-red)]"
    : expiringSoon
      ? "text-[var(--apple-orange)]"
      : "text-[var(--foreground)]";

  const placement = "block w-full min-w-0 rounded-xl border border-[var(--separator)] bg-[var(--grouped-bg)] px-4 py-3 sm:w-auto sm:shrink-0 sm:rounded-lg sm:border-transparent sm:bg-transparent sm:p-0";
  const body = (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 sm:block sm:text-right">
      <p className="text-xs font-medium text-[var(--apple-label-secondary)]">
        {expired
          ? t("admin.dashboardSubscriptionLabelExpired")
          : t("admin.dashboardSubscriptionLabel")}
      </p>
      <p className={`flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-sm font-semibold tabular-nums tracking-tight sm:mt-0.5 sm:justify-end ${tone}`}>
        {endsLabel}
        {days !== null && !expired ? (
          <span className="text-xs font-medium text-[var(--apple-label-secondary)]">
            {expiresToday
              ? t("admin.dashboardSubscriptionToday")
              : days === 1
                ? t("admin.dashboardSubscriptionOneDayLeft")
                : t("admin.dashboardSubscriptionDaysLeft").replace("{n}", String(days))}
          </span>
        ) : null}
      </p>
    </div>
  );

  if (companyId) {
    return <div className={placement}>{body}</div>;
  }

  return (
    <Link
      href="/admin/billing"
      className={`${placement} outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--apple-blue)]/30`}
      title={t("admin.billingRenewTitle")}
    >
      {body}
    </Link>
  );
}
