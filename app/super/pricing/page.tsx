"use client";

import { useI18n } from "@/components/LanguageProvider";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  bannerInfo,
  btnPrimary,
  card,
  cardBody,
  input,
  label,
  pageStackDetail,
} from "@/lib/uiStyles";
import { useCallback, useEffect, useState } from "react";

export default function SuperPricingPage() {
  const { t, locale } = useI18n();
  const [priceInput, setPriceInput] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setMsg(null);
    setLoading(true);
    try {
      const r = await fetch("/api/super/unit-price");
      const j = (await r.json().catch(() => ({}))) as {
        pricePerUser?: number;
        currency?: string;
      };
      if (!r.ok) {
        setMsg(t("super.unitPriceLoadFail"));
        return;
      }
      setPriceInput(String(j.pricePerUser ?? 0));
      setCurrency(j.currency ?? "INR");
    } catch {
      setMsg(t("super.unitPriceLoadFail"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    const pricePerUser = parseInt(priceInput, 10);
    if (!Number.isFinite(pricePerUser) || pricePerUser < 0) {
      setMsg(t("super.unitPriceInvalid"));
      return;
    }

    setMsg(null);
    setSaving(true);
    try {
      const r = await fetch("/api/super/unit-price", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pricePerUser }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        pricePerUser?: number;
      };
      if (!r.ok) {
        setMsg(t("super.unitPriceSaveFail"));
        return;
      }
      setPriceInput(String(j.pricePerUser ?? pricePerUser));
      setMsg(t("super.unitPriceSaved"));
    } catch {
      setMsg(t("super.unitPriceSaveFail"));
    } finally {
      setSaving(false);
    }
  }

  const amount = Math.max(0, parseInt(priceInput, 10) || 0);
  const numberFormat = new Intl.NumberFormat(locale === "en" ? "en-IN" : "ko-KR", { maximumFractionDigits: 0 });
  const example = t("super.unitPriceExample")
    .replace("{price}", currency + " " + numberFormat.format(amount))
    .replace("{total}", currency + " " + numberFormat.format(amount * 50 * 3));

  return (
    <div className={pageStackDetail}>
      <PageHeader
        title={t("super.unitPriceTitle")}
        subtitle={t("super.unitPriceLead")}
        subtitleWide
      />

      {msg && <p className={bannerInfo}>{msg}</p>}

      <div className={card}>
        <div className={`${cardBody} max-w-md space-y-6`}>
          {loading ? (
            <p className="text-[var(--apple-label-secondary)]">{t("common.loading")}</p>
          ) : (
            <>
              <div>
                <label className={label} htmlFor="unit-price">
                  {t("super.unitPriceLabel").replace("{currency}", currency)}
                </label>
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-[0.9375rem] text-[var(--apple-label-secondary)]">{currency}</span>
                  <input
                    id="unit-price"
                    type="number"
                    min={0}
                    step={1}
                    className={`${input} flex-1 text-[1.125rem] font-semibold`}
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                  />
                </div>
              </div>

              <div className="rounded-xl bg-[var(--fill-tertiary)] px-4 py-3 text-[0.8125rem] leading-relaxed text-[var(--apple-label-secondary)]">
                {example}
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className={btnPrimary + " w-full sm:w-auto min-w-[8rem]"}
              >
                {saving ? t("common.processing") : t("super.saveCompany")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
