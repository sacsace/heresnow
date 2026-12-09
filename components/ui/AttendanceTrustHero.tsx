"use client";

import { useI18n } from "@/components/LanguageProvider";
import { trustHero, trustHeroLead, trustHeroTitle } from "@/lib/uiStyles";

type Variant = "employee" | "admin";

export function AttendanceTrustHero({ variant = "employee" }: { variant?: Variant }) {
  const { t } = useI18n();

  const titleKey = variant === "admin" ? "trust.adminTitle" : "trust.employeeTitle";
  const leadKey = variant === "admin" ? "trust.adminLead" : "trust.employeeLead";

  const details = [t("trust.pillGps"), t("trust.pillNoTrack"), t("trust.pillVerified")];

  return (
    <div className={trustHero}>
      <h2 className={trustHeroTitle}>{t(titleKey)}</h2>
      <p className={trustHeroLead}>{t(leadKey)}</p>
      <ul className="mt-4 grid gap-2 border-t border-[var(--separator)] pt-3 text-sm text-[var(--apple-label-secondary)] sm:grid-cols-3">
        {details.map((detail) => <li key={detail}>{detail}</li>)}
      </ul>
    </div>
  );
}
