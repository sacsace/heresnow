"use client";

import { useEffect, useState } from "react";

export type AdminTodayStats = {
  date: string;
  timezone: string;
  subscriptionEndsAt: string | null;
  checkedIn: number;
  completePairs: number;
  employeeCount: number;
  businessTrips: number;
  lateCount: number;
  pendingExceptions: number;
};

export function useAdminTodayStats(companyId?: string, enabled = true) {
  const [result, setResult] = useState<{ companyId?: string; stats: AdminTodayStats } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const query = companyId ? "?" + new URLSearchParams({ companyId }) : "";
    void fetch("/api/admin/dashboard/today" + query, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const stats = (await response.json()) as AdminTodayStats;
        if (!controller.signal.aborted) setResult({ companyId, stats });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [companyId, enabled]);

  return enabled && result?.companyId === companyId ? result?.stats ?? null : null;
}
