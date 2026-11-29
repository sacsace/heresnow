"use client";

import { useI18n } from "@/components/LanguageProvider";
import { fetchDevicePushStatus, isPushDisabledOnDevice, isPushSupported, syncPushSubscriptionToServer } from "@/lib/pushClient";
import { isStandaloneApp, needsIosHomeScreenForPush, PWA_INSTALLED_EVENT } from "@/lib/pwaPlatform";
import { useSession } from "next-auth/react";
import { useEffect, useRef } from "react";

/** Restore push on the installed app after the browser has granted permission. */
export function PushAutoEnabler() {
  const { data: session, status } = useSession();
  const { locale } = useI18n();
  const runningRef = useRef(false);

  useEffect(() => {
    if (status !== "authenticated" || !session?.user?.id) return;

    async function tryAutoEnable() {
      if (runningRef.current) return;
      if (!isPushSupported()) return;
      if (needsIosHomeScreenForPush()) return;
      if (Notification.permission !== "granted" || isPushDisabledOnDevice()) return;

      runningRef.current = true;
      try {
        const response = await fetchDevicePushStatus();
        if (!response.ok) return;
        const status = (await response.json()) as { configured: boolean; subscribed: boolean };
        if (status.configured && !status.subscribed) {
          await syncPushSubscriptionToServer(locale, { requestPermission: false });
        }
      } catch {
        /* ignore — 사용자는 내 계정에서 수동 설정 가능 */
      } finally {
        runningRef.current = false;
      }
    }

    if (isStandaloneApp()) {
      void tryAutoEnable();
    }

    function onInstalled() {
      void tryAutoEnable();
    }

    window.addEventListener(PWA_INSTALLED_EVENT, onInstalled);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener(PWA_INSTALLED_EVENT, onInstalled);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [status, session?.user?.id, locale]);

  return null;
}
