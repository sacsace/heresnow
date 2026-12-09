"use client";

import { AdminTodayOverview } from "@/components/admin/AdminTodayOverview";
import { AdminSubscriptionBanner } from "@/components/admin/AdminSubscriptionBanner";
import { AdminMvsIntegrationHint } from "@/components/admin/AdminMvsIntegrationHint";
import { MonthlyAttendanceOverview } from "@/components/admin/MonthlyAttendanceOverview";
import { useI18n } from "@/components/LanguageProvider";
import { useAdminTodayStats } from "@/hooks/useAdminTodayStats";
import { pageStack, pageSubtitle, pageTitle } from "@/lib/uiStyles";

export default function AdminHomePage() {
  const { t } = useI18n();
  const stats = useAdminTodayStats();
  return (
    <div className={pageStack}>
      <header className="flex flex-col gap-3 border-b border-[var(--surface-outline)] pb-4 sm:flex-row sm:items-end sm:justify-between sm:pb-5">
        <div className="min-w-0">
          <h1 className={pageTitle}>{t("admin.homeTitle")}</h1>
          <p className={pageSubtitle}>{t("admin.homeLead")}</p>
        </div>
        <AdminSubscriptionBanner info={stats} />
      </header>

      <AdminTodayOverview stats={stats} />

      <MonthlyAttendanceOverview />

      <AdminMvsIntegrationHint />
    </div>
  );
}
