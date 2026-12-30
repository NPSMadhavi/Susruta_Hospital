import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from "crypto";
import { db, pushSubscriptionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { ensurePushNotificationsTables } from "../migrations/ensure_push_notifications_tables";

export interface WebPushStatus {
  configured: boolean;
  publicKeyConfigured: boolean;
  privateKeyConfigured: boolean;
  subjectConfigured: boolean;
  publicKey: string | null;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  icon?: string;
  tag?: string;
}

export interface WebPushSendResult {
  ok: boolean;
  httpStatus: number | null;
  expired?: boolean;
  error?: string;
}

export function getWebPushStatus(): WebPushStatus {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
  const subject = (process.env.VAPID_SUBJECT || "mailto:admin@susrutahospital.com").trim();
  const configured = Boolean(publicKey && privateKey && subject);
  return {
    configured,
    publicKeyConfigured: Boolean(publicKey),
    privateKeyConfigured: Boolean(privateKey),
    subjectConfigured: Boolean(subject),
    publicKey: publicKey || null,
  };
}

export function validateWebPushStartupConfig(): WebPushStatus {
  const status = getWebPushStatus();
  if (!status.configured) {
    console.warn("[WebPush] VAPID keys not configured. Browser push notifications disabled.");
  } else {
    console.info("[WebPush] VAPID configuration ready.");
  }
  return status;
}

function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(str: string): Buffer {
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  return Buffer.from((str + pad).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function createVapidAuthHeader(
  endpointUrl: string,
  subject: string,
  publicKeyB64: string,
  privateKeyB64: string,
): string {
  const u = new URL(endpointUrl);
  const audience = `${u.protocol}//${u.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const header = toBase64Url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = toBase64Url(Buffer.from(JSON.stringify({ aud: audience, exp, sub: subject })));
  const signingInput = `${header}.${claims}`;

  const pubRaw = fromBase64Url(publicKeyB64);
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
    throw new Error("Invalid VAPID_PUBLIC_KEY format.");
  }
  const x = toBase64Url(pubRaw.subarray(1, 33));
  const y = toBase64Url(pubRaw.subarray(33, 65));
  const d = toBase64Url(fromBase64Url(privateKeyB64));

  const keyObj = createPrivateKey({
    key: { kty: "EC", crv: "P-256", x, y, d },
    format: "jwk",
  });

  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: keyObj,
    dsaEncoding: "ieee-p1363",
  });

  return `vapid t=${signingInput}.${toBase64Url(signature)}, k=${publicKeyB64}`;
}

export function encryptWebPushPayload(
  payloadText: string,
  userPublicKeyB64: string,
  userAuthB64: string,
): Buffer {
  const uaPublic = fromBase64Url(userPublicKeyB64);
  const authSecret = fromBase64Url(userAuthB64);
  const salt = randomBytes(16);

  const asEcdh = createECDH("prime256v1");
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey();
  const sharedSecret = asEcdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));

  const cek = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16),
  );
  const nonce = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12),
  );

  const padded = Buffer.concat([Buffer.from(payloadText, "utf8"), Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);

  return Buffer.concat([
    salt,
    rs,
    Buffer.from([asPublic.length]),
    asPublic,
    encrypted,
  ]);
}

export async function sendWebPushNotification(
  subscription: { id?: number; endpoint: string; p256dh: string; auth: string },
  payload: WebPushPayload,
  timeoutMs = 15000,
): Promise<WebPushSendResult> {
  const status = getWebPushStatus();
  if (!status.configured || !status.publicKey) {
    return {
      ok: false,
      httpStatus: null,
      error: "Web Push VAPID keys are not configured on the backend.",
    };
  }

  const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
  const subject = (process.env.VAPID_SUBJECT || "mailto:admin@susrutahospital.com").trim();

  try {
    const authHeader = createVapidAuthHeader(
      subscription.endpoint,
      subject,
      status.publicKey,
      privateKey,
    );
    const body = encryptWebPushPayload(
      JSON.stringify({
        title: payload.title,
        body: payload.body,
        url: payload.url || "/portal/dashboard",
        icon: payload.icon || "/logo.png",
        ...(payload.tag ? { tag: payload.tag } : {}),
      }),
      subscription.p256dh,
      subscription.auth,
    );

    const res = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        TTL: "86400",
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 404 || res.status === 410) {
      if (subscription.id) {
        await ensurePushNotificationsTables();
        await db
          .delete(pushSubscriptionsTable)
          .where(eq(pushSubscriptionsTable.id, subscription.id))
          .catch(() => {});
      }
      return {
        ok: false,
        httpStatus: res.status,
        expired: true,
        error: "Push subscription expired or unregistered.",
      };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        ok: false,
        httpStatus: res.status,
        error: errText.slice(0, 300) || `Push service returned HTTP ${res.status}`,
      };
    }

    if (subscription.id) {
      await db
        .update(pushSubscriptionsTable)
        .set({ lastUsedAt: new Date() })
        .where(eq(pushSubscriptionsTable.id, subscription.id))
        .catch(() => {});
    }

    return { ok: true, httpStatus: res.status };
  } catch (err: any) {
    return {
      ok: false,
      httpStatus: null,
      error: err?.message || "Failed to send Web Push notification.",
    };
  }
}
