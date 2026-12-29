export interface OpenWaConfigStatus {
  configured: boolean;
  apiKeyConfigured: boolean;
  baseUrlConfigured: boolean;
  sessionIdConfigured: boolean;
}

export interface SendWhatsAppResult {
  ok: boolean;
  chatId?: string;
  httpStatus: number | null;
  messageId: string | null;
  error?: string;
  response?: unknown;
}

/**
 * Normalizes a phone number into OpenWA chatId format (digits + @c.us).
 * Preserves existing @c.us or @g.us suffixes.
 */
export function formatOpenWaChatId(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.endsWith("@c.us") || trimmed.endsWith("@g.us")) {
    const [prefix, suffix] = trimmed.split("@");
    const digits = prefix.replace(/\D/g, "");
    return digits ? `${digits}@${suffix}` : "";
  }
  const digits = trimmed.replace(/\D/g, "");
  // Reject implausibly short numbers (e.g. < 8 digits) or non-numeric garbage
  if (digits.length < 8 || digits.length > 15) return "";
  return `${digits}@c.us`;
}

/**
 * Extracts message ID from OpenWA Gateway response payloads.
 */
export function extractMessageId(parsed: any): string | null {
  if (!parsed || typeof parsed !== "object") return null;
  const candidates = [
    parsed.messageId,
    parsed.id,
    parsed.data?.messageId,
    parsed.data?.id,
    parsed.message?.id,
    parsed.key?.id,
    parsed.data?.key?.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
    if (typeof c === "number") return String(c);
  }
  return null;
}

/**
 * Returns boolean configuration status without exposing any secret values.
 */
export function getOpenWaStatus(): OpenWaConfigStatus {
  const apiKeyConfigured = Boolean((process.env.OPENWA_API_KEY || "").trim());
  const baseUrlConfigured = Boolean((process.env.OPENWA_BASE_URL || "").trim());
  const sessionIdConfigured = Boolean((process.env.OPENWA_SESSION_ID || "").trim());
  return {
    configured: apiKeyConfigured && baseUrlConfigured && sessionIdConfigured,
    apiKeyConfigured,
    baseUrlConfigured,
    sessionIdConfigured,
  };
}

/**
 * Validates OpenWA Gateway configuration at startup without logging any secret values.
 */
export function validateOpenWaStartupConfig(): OpenWaConfigStatus {
  const status = getOpenWaStatus();
  const baseUrl = (process.env.OPENWA_BASE_URL || "").trim();
  if (!status.configured) {
    const missing: string[] = [];
    if (!status.baseUrlConfigured) missing.push("OPENWA_BASE_URL");
    if (!status.sessionIdConfigured) missing.push("OPENWA_SESSION_ID");
    if (!status.apiKeyConfigured) missing.push("OPENWA_API_KEY");
    console.warn(`[OpenWA] Gateway configuration incomplete. Missing: ${missing.join(", ")}`);
  } else if (!/^https?:\/\//i.test(baseUrl)) {
    console.warn("[OpenWA] OPENWA_BASE_URL must start with http:// or https://");
  } else {
    console.info("[OpenWA] Gateway v0.39.2 configuration ready.");
  }
  return status;
}

/**
 * Sends a text message via self-hosted OpenWA Gateway v0.39.2.
 * Uses strictly backend env vars — never accepts an untrusted baseUrl.
 */
export async function sendWhatsAppText(
  to: string,
  text: string,
  timeoutMs = 15000,
): Promise<SendWhatsAppResult> {
  const apiKey = (process.env.OPENWA_API_KEY || "").trim();
  const baseUrl = (process.env.OPENWA_BASE_URL || "").trim();
  const sessionId = (process.env.OPENWA_SESSION_ID || "").trim();

  const missing: string[] = [];
  if (!apiKey) missing.push("OPENWA_API_KEY");
  if (!baseUrl) missing.push("OPENWA_BASE_URL");
  if (!sessionId) missing.push("OPENWA_SESSION_ID");

  if (missing.length > 0) {
    return {
      ok: false,
      httpStatus: null,
      messageId: null,
      error: `Missing backend configuration: ${missing.join(", ")}`,
    };
  }

  if (!/^https?:\/\//i.test(baseUrl)) {
    return {
      ok: false,
      httpStatus: null,
      messageId: null,
      error: "OPENWA_BASE_URL must start with http:// or https://.",
    };
  }

  const chatId = formatOpenWaChatId(to);
  if (!chatId) {
    return {
      ok: false,
      httpStatus: null,
      messageId: null,
      error: "Enter a valid recipient phone number with country code (e.g. +919876543210).",
    };
  }

  const message = String(text || "").trim();
  if (!message) {
    return {
      ok: false,
      httpStatus: null,
      messageId: null,
      error: "Message text cannot be empty.",
    };
  }

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/api/sessions/${encodeURIComponent(sessionId)}/messages/send-text`;

  try {
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify({ chatId, text: message }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const rawBody = await upstream.text();
    let parsed: any = rawBody;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      // Keep plain text response
    }

    const messageId = extractMessageId(parsed);

    if (!upstream.ok) {
      const upstreamErr =
        (typeof parsed === "object" && parsed && (parsed.error || parsed.message)) ||
        (typeof parsed === "string" && parsed.trim()) ||
        `OpenWA Gateway returned HTTP ${upstream.status}`;
      return {
        ok: false,
        chatId,
        httpStatus: upstream.status,
        messageId,
        error: String(upstreamErr).slice(0, 500),
        response: parsed,
      };
    }

    return {
      ok: true,
      chatId,
      httpStatus: upstream.status,
      messageId,
      response: parsed,
    };
  } catch (err: any) {
    const msg =
      err?.name === "TimeoutError" || err?.name === "AbortError"
        ? `Timed out after ${Math.round(timeoutMs / 1000)}s trying to reach OPENWA_BASE_URL.`
        : err?.cause?.message || err?.message || "Could not connect to OpenWA Gateway.";
    return {
      ok: false,
      chatId,
      httpStatus: null,
      messageId: null,
      error: msg,
    };
  }
}
