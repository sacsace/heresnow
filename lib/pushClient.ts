import type { Locale } from "@/lib/i18n/dictionaries";

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

export async function getPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null;
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) return existing;
  return registerPushServiceWorker();
}

export type PushSubscriptionJson = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

function bufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return "";
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function subscriptionToJson(sub: PushSubscription): PushSubscriptionJson {
  const json = sub.toJSON();
  const keys = json.keys ?? {};
  return {
    endpoint: json.endpoint ?? sub.endpoint,
    keys: {
      p256dh: keys.p256dh ?? bufferToBase64Url(sub.getKey("p256dh")),
      auth: keys.auth ?? bufferToBase64Url(sub.getKey("auth")),
    },
  };
}


const PUSH_API = "/api/user/push-subscription";
const PUSH_DISABLED_KEY = "heresnow_push_disabled";
export const PUSH_STATUS_CHANGED = "heresnow-push-status-changed";

let subscriptionSync: Promise<{ ok: boolean; error?: string }> | null = null;

function notifyPushStatusChanged() {
  window.dispatchEvent(new Event(PUSH_STATUS_CHANGED));
}

export function isPushDisabledOnDevice(): boolean {
  try {
    return localStorage.getItem(PUSH_DISABLED_KEY) === "1";
  } catch {
    return false;
  }
}

function setPushDisabledOnDevice(disabled: boolean) {
  try {
    if (disabled) localStorage.setItem(PUSH_DISABLED_KEY, "1");
    else localStorage.removeItem(PUSH_DISABLED_KEY);
  } catch {
    // Storage can be unavailable in private browser contexts.
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function fetchDevicePushStatus(): Promise<Response> {
  const subscription = await getCurrentPushSubscription();
  const query = new URLSearchParams({ device: "" });
  if (subscription && Notification.permission === "granted" && !isPushDisabledOnDevice()) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subscription.endpoint));
    query.set("device", Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""));
    const deviceKey = subscription.options?.applicationServerKey;
    if (deviceKey) query.set("deviceKey", bufferToBase64Url(deviceKey));
  }
  return fetch(PUSH_API + "?" + query, { cache: "no-store" });
}

async function savePushSubscription(locale: Locale): Promise<{ ok: boolean; error?: string }> {
  const vapidRes = await fetch(PUSH_API, { cache: "no-store" });
  const vapid = (await vapidRes.json().catch(() => ({}))) as {
    configured?: boolean;
    vapidPublicKey?: string | null;
    error?: string;
  };
  if (!vapidRes.ok) return { ok: false, error: vapid.error ?? "SAVE_FAILED" };
  if (!vapid.configured || !vapid.vapidPublicKey) return { ok: false, error: "NOT_CONFIGURED" };

  const registration = await getPushRegistration();
  if (!registration) return { ok: false, error: "SUBSCRIBE_FAILED" };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const active = registration.active ? registration : await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 10_000); }),
    ]);
    if (!active) return { ok: false, error: "SUBSCRIBE_FAILED" };

    const key = urlBase64ToUint8Array(vapid.vapidPublicKey);
    let sub = await active.pushManager.getSubscription();
    const oldKey = sub?.options?.applicationServerKey;
    let replaceEndpoint: string | undefined;
    if (sub && oldKey) {
      const previous = new Uint8Array(oldKey);
      if (previous.length !== key.length || previous.some((byte, index) => byte !== key[index])) {
        const expired = sub;
        if (!(await expired.unsubscribe()) && await active.pushManager.getSubscription()) {
          return { ok: false, error: "SUBSCRIBE_FAILED" };
        }
        replaceEndpoint = expired.endpoint;
        sub = null;
      }
    }
    sub ??= await active.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key as BufferSource,
    });

    const response = await fetch(PUSH_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...subscriptionToJson(sub), locale, replaceEndpoint }),
    });
    return response.ok ? { ok: true } : { ok: false, error: "SAVE_FAILED" };
  } finally {
    clearTimeout(timer);
  }
}

export async function syncPushSubscriptionToServer(
  locale: Locale,
  { requestPermission = true }: { requestPermission?: boolean } = {}
): Promise<{ ok: boolean; error?: string }> {
  if (!isPushSupported()) return { ok: false, error: "SUBSCRIBE_FAILED" };

  // Called directly from the toggle/banner gesture. Safari can reject a prompt after network I/O.
  const permission = Notification.permission === "default" && requestPermission
    ? await Notification.requestPermission()
    : Notification.permission;
  if (permission !== "granted") return { ok: false, error: "PERMISSION_DENIED" };
  if (!requestPermission && isPushDisabledOnDevice()) return { ok: false };

  if (!subscriptionSync) {
    subscriptionSync = savePushSubscription(locale).finally(() => { subscriptionSync = null; });
  }
  const result = await subscriptionSync;
  if (result.ok) {
    if (requestPermission) setPushDisabledOnDevice(false);
    notifyPushStatusChanged();
  }
  return result;
}

export async function removePushSubscriptionFromServer(): Promise<boolean> {
  const wasDisabled = isPushDisabledOnDevice();
  setPushDisabledOnDevice(true);
  let removed = false;
  try {
    await subscriptionSync?.catch(() => {});
    const sub = await getCurrentPushSubscription();
    if (sub) {
      const res = await fetch(PUSH_API, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      if (!res.ok) return false;
      await sub.unsubscribe().catch(() => false);
    }
    removed = true;
    notifyPushStatusChanged();
    return true;
  } finally {
    if (!removed) setPushDisabledOnDevice(wasDisabled);
  }
}
