import { patientText, usePatientLanguage } from "@/lib/patient-i18n";
import React, { useEffect, useState, useCallback } from "react";
import { AlertTriangle, Bell, BellOff, CheckCircle2, Loader2, RefreshCw, X } from "lucide-react";

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;
const DISMISS_KEY = "susruta.push.banner.dismissed.v1";

function isIosSafariNonStandalone(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const isStandalone =
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);
  return !isStandalone;
}

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function usePatientWebPush() {
  usePatientLanguage();
  const [supported] = useState(
    () =>
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window,
  );
  const [permission, setPermission] = useState<NotificationPermission>(
    () => (typeof Notification !== "undefined" ? Notification.permission : "default"),
  );
  const [vapidConfigured, setVapidConfigured] = useState(false);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [statusChecked, setStatusChecked] = useState(false);
  const [deviceCount, setDeviceCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refreshStatus = useCallback(async (): Promise<boolean> => {
    try {
      const [keyRes, statusRes] = await Promise.all([
        fetch(`${API_BASE}/push/vapid-public-key`),
        fetch(`${API_BASE}/push/status`, { credentials: "include" }),
      ]);
      if (keyRes.ok) {
        const kd = await keyRes.json();
        setVapidConfigured(Boolean(kd?.configured && kd?.publicKey));
        setPublicKey(kd?.publicKey || null);
      }

      let currentEndpoint: string | null = null;
      if (typeof window !== "undefined" && "serviceWorker" in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration("/sw.js");
          if (reg) {
            const existingSub = await reg.pushManager.getSubscription();
            currentEndpoint = existingSub?.endpoint || null;
          }
        } catch {}
      }

      if (statusRes.ok) {
        const sd = await statusRes.json();
        const endpoints: string[] = Array.isArray(sd?.endpoints) ? sd.endpoints : [];
        const isThisDeviceSubscribed = Boolean(currentEndpoint && endpoints.includes(currentEndpoint));
        setSubscribed(isThisDeviceSubscribed);
        setDeviceCount(typeof sd?.deviceCount === "number" ? sd.deviceCount : 0);
        return isThisDeviceSubscribed;
      }
      return false;
    } catch {
      return false;
    } finally {
      setStatusChecked(true);
    }
  }, []);

  useEffect(() => {
    if (!supported) return;
    refreshStatus();
  }, [supported, refreshStatus]);

  async function enablePush() {
    if (!supported || loading) return;
    setLoading(true);
    setError("");
    try {
      if (!vapidConfigured || !publicKey) {
        setError(patientText("Push notifications are not configured by the hospital yet."));
        return;
      }
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        setError(patientText("Notification permission was not granted in your browser."));
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }
      const json = sub.toJSON();
      const res = await fetch(`${API_BASE}/push/subscribe`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          keys: json.keys,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d?.message || patientText("Failed to save push subscription."));
        return;
      }
      const confirmed = await refreshStatus();
      if (!confirmed) {
        setError(patientText("Device registration could not be confirmed by the server. Please retry."));
      }
    } catch (err: any) {
      setError(err?.message || patientText("Unable to enable push notifications."));
    } finally {
      setLoading(false);
    }
  }

  async function disablePush() {
    if (!supported || loading) return;
    setLoading(true);
    setError("");
    try {
      let endpoint = "";
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      if (reg) {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
        }
      }
      await fetch(`${API_BASE}/push/unsubscribe`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint, all: !endpoint }),
      });
      await refreshStatus();
    } catch (err: any) {
      setError(err?.message || patientText("Unable to disable push notifications."));
    } finally {
      setLoading(false);
    }
  }

  return {
    supported,
    permission,
    vapidConfigured,
    subscribed,
    statusChecked,
    deviceCount,
    loading,
    error,
    enablePush,
    disablePush,
  };
}

export function PatientPushSidebarCard() {
  const {
    supported,
    permission,
    vapidConfigured,
    subscribed,
    statusChecked,
    loading,
    error,
    enablePush,
  } = usePatientWebPush();

  if (!supported || isIosSafariNonStandalone() || !statusChecked || !vapidConfigured || subscribed) {
    return null;
  }

  const hasFailure = Boolean(error) || permission === "denied";
  const failureMessage =
    permission === "denied"
      ? patientText("Notifications are blocked in your browser. Please allow notifications in site settings and click Retry.")
      : error;

  return (
    <div className="bg-white rounded-2xl p-3.5 border border-[#EDEFEB] shadow-sm space-y-2.5">
      <div className="flex items-center gap-2.5">
        <div className="w-7 h-7 rounded-full bg-orange-100 flex items-center justify-center shrink-0">
          <Bell size={15} className="text-[#D95B2F]" />
        </div>
        <div>
          <p className="font-bold text-xs text-gray-900 leading-snug">{patientText("Enable Notifications")}</p>
          <p className="text-[11px] text-gray-500 leading-tight mt-0.5">
            {patientText("Get important appointment updates and hospital notifications.")}
          </p>
        </div>
      </div>
      {hasFailure && failureMessage && (
        <p className="text-[11px] text-red-600 leading-tight font-medium">
          {failureMessage}
        </p>
      )}
      <button
        type="button"
        disabled={loading}
        onClick={enablePush}
        className="w-full py-2 bg-[#D95B2F] hover:bg-[#C84F27] text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-60"
      >
        {loading ? (
          <>
            <Loader2 size={13} className="animate-spin" /> {patientText("Enabling...")}
          </>
        ) : hasFailure ? (
          <>
            <RefreshCw size={13} /> {patientText("Retry")}
          </>
        ) : (
          <>
            <Bell size={13} /> {patientText("Enable Notifications")}
          </>
        )}
      </button>
    </div>
  );
}

export function PatientPushBanner() {
  const { supported, permission, vapidConfigured, subscribed, loading, error, enablePush } =
    usePatientWebPush();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });

  if (!supported || !vapidConfigured || subscribed || permission === "denied" || dismissed) {
    return null;
  }

  return (
    <div className="mb-6 bg-[#F2F9F5] border border-[#BFE3CE] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
      <div className="flex items-start gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-[#14533C] text-white flex items-center justify-center shrink-0">
          <Bell size={17} />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#143628]">{patientText("Enable Notifications")}</p>
          <p className="text-xs text-[#4A5A52] mt-0.5">
            {patientText("Notifications provide appointment updates and important hospital announcements from Susruta Hospital.")}
          </p>
          {error && (
            <p className="text-xs text-red-600 mt-1 font-medium">
              {patientText("Registration Failed")}: {error}
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={loading}
          onClick={enablePush}
          className="px-3.5 py-2 rounded-xl bg-[#14533C] text-white text-xs font-semibold hover:bg-[#0f422f] disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
        >
          {loading && <Loader2 size={13} className="animate-spin" />}
          {error ? patientText("Retry") : patientText("Enable Notifications")}
        </button>
        <button
          type="button"
          aria-label={patientText("Dismiss notification prompt")}
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(DISMISS_KEY, "1");
            } catch {}
          }}
          className="p-1.5 rounded-lg text-[#5C6B63] hover:text-[#143628] cursor-pointer"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

export function PatientPushSettingsRow() {
  const {
    supported,
    permission,
    vapidConfigured,
    subscribed,
    deviceCount,
    loading,
    error,
    enablePush,
    disablePush,
  } = usePatientWebPush();

  const iosNeedsHomeScreen = isIosSafariNonStandalone();
  const browserUnsupported = !supported || iosNeedsHomeScreen;

  return (
    <div className="py-3.5">
      <div className="flex items-start gap-3">
        <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600 shrink-0 mt-0.5">
          {subscribed ? (
            <Bell size={16} className="text-[#14533C]" />
          ) : error ? (
            <AlertTriangle size={16} className="text-red-600" />
          ) : (
            <BellOff size={16} />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-gray-500">
              {patientText("Browser Push Notifications")}
            </span>
            {!browserUnsupported && vapidConfigured && permission !== "denied" && (
              <button
                type="button"
                disabled={loading}
                onClick={subscribed ? disablePush : enablePush}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold border transition-colors shrink-0 cursor-pointer ${
                  subscribed
                    ? "text-red-700 bg-red-50 border-red-200 hover:bg-red-100"
                    : error
                      ? "text-red-700 bg-red-50 border-red-200 hover:bg-red-100"
                      : "text-[#14533C] bg-[#EEF6F1] border-[#BFE3CE] hover:bg-[#DFF0E6]"
                }`}
              >
                {loading ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : error && !subscribed ? (
                  <RefreshCw size={12} />
                ) : null}
                {subscribed ? patientText("Disable") : error ? patientText("Retry") : patientText("Enable Notifications")}
              </button>
            )}
          </div>
          <div className="mt-1 text-xs text-gray-700">
            {browserUnsupported ? (
              <div className="text-amber-700 space-y-0.5">
                <p className="font-semibold">{patientText("Unsupported Browser")}</p>
                <p>
                  {iosNeedsHomeScreen
                    ? patientText("On iPhone/iPad Safari, tap the Share icon and select \"Add to Home Screen\", then open the installed app to enable notifications.")
                    : patientText("Your current browser does not support Web Push notifications. Please use Android Chrome, Desktop Chrome, Desktop Edge, or iPhone Safari (via Add to Home Screen).")}
                </p>
              </div>
            ) : permission === "denied" ? (
              <div className="text-amber-700 space-y-0.5">
                <p className="font-semibold">{patientText("Permission Denied")}</p>
                <p>
                  {patientText("Notifications are blocked in your browser. Open your browser site settings for Susruta Hospital, set Notifications to Allow, and reload this page.")}
                </p>
              </div>
            ) : error ? (
              <div className="text-red-600 space-y-0.5">
                <p className="font-semibold">{patientText("Registration Failed")}</p>
                <p>{error}</p>
              </div>
            ) : subscribed ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                <CheckCircle2 size={13} /> {patientText("Notifications Enabled ({{count}} devices registered)", { count: deviceCount })}
              </span>
            ) : (
              <span>
                {patientText("Notifications provide appointment updates and important hospital announcements on this device.")}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
