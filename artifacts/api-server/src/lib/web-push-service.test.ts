import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import {
  getWebPushStatus,
  encryptWebPushPayload,
  sendWebPushNotification,
} from "./web-push-service";

function toB64Url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function generateTestVapidKeys() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" }) as { x: string; y: string; d: string };
  const pad = (s: string) => "=".repeat((4 - (s.length % 4)) % 4);
  const fromB64Url = (s: string) =>
    Buffer.from((s + pad(s)).replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const pubRaw = Buffer.concat([Buffer.from([0x04]), fromB64Url(jwk.x), fromB64Url(jwk.y)]);
  return {
    publicKey: toB64Url(pubRaw),
    privateKey: jwk.d,
  };
}

test("getWebPushStatus reports missing VAPID keys cleanly", () => {
  const prevPub = process.env.VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;

  const status = getWebPushStatus();
  assert.equal(status.configured, false);
  assert.equal(status.publicKeyConfigured, false);
  assert.equal(status.privateKeyConfigured, false);

  if (prevPub !== undefined) process.env.VAPID_PUBLIC_KEY = prevPub;
  if (prevPriv !== undefined) process.env.VAPID_PRIVATE_KEY = prevPriv;
});

test("encryptWebPushPayload and sendWebPushNotification handle valid push, 410 expired, and 500 failure", async () => {
  const vapid = generateTestVapidKeys();
  const uaKeys = generateTestVapidKeys();
  const authSecret = toB64Url(randomBytes(16));

  process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@susrutahospital.com";

  const encrypted = encryptWebPushPayload(
    JSON.stringify({ title: "Hospital Update", body: "Clinic open", url: "/portal/dashboard" }),
    uaKeys.publicKey,
    authSecret,
  );
  assert.ok(encrypted.length > 86);

  let lastAuthHeader = "";
  let lastEncoding = "";

  const server = http.createServer((req, res) => {
    lastAuthHeader = String(req.headers.authorization || "");
    lastEncoding = String(req.headers["content-encoding"] || "");
    if (req.url === "/expired") {
      res.writeHead(410);
      res.end("Gone");
      return;
    }
    if (req.url === "/error") {
      res.writeHead(500);
      res.end("Push Gateway Error");
      return;
    }
    res.writeHead(201);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const okRes = await sendWebPushNotification(
      { endpoint: `${baseUrl}/push`, p256dh: uaKeys.publicKey, auth: authSecret },
      { title: "Hospital Update", body: "Clinic open", url: "/portal/dashboard" },
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.httpStatus, 201);
    assert.match(lastAuthHeader, /^vapid t=[^,]+, k=/);
    assert.equal(lastEncoding, "aes128gcm");

    const expRes = await sendWebPushNotification(
      { endpoint: `${baseUrl}/expired`, p256dh: uaKeys.publicKey, auth: authSecret },
      { title: "Hospital Update", body: "Clinic open" },
    );
    assert.equal(expRes.ok, false);
    assert.equal(expRes.httpStatus, 410);
    assert.equal(expRes.expired, true);

    const errRes = await sendWebPushNotification(
      { endpoint: `${baseUrl}/error`, p256dh: uaKeys.publicKey, auth: authSecret },
      { title: "Hospital Update", body: "Clinic open" },
    );
    assert.equal(errRes.ok, false);
    assert.equal(errRes.httpStatus, 500);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
  }
});
