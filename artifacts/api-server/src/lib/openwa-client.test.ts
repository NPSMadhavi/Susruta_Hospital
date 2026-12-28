import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  formatOpenWaChatId,
  extractMessageId,
  getOpenWaStatus,
  sendWhatsAppText,
} from "./openwa-client";
import { buildWhatsAppMessage } from "../services/whatsapp/whatsapp.templates";

const SAVED_ENV = {
  OPENWA_BASE_URL: process.env.OPENWA_BASE_URL,
  OPENWA_SESSION_ID: process.env.OPENWA_SESSION_ID,
  OPENWA_API_KEY: process.env.OPENWA_API_KEY,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(SAVED_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

test("formatOpenWaChatId normalizes phone numbers and preserves JIDs", () => {
  assert.equal(formatOpenWaChatId("+91 98765-43210"), "919876543210@c.us");
  assert.equal(formatOpenWaChatId("+65 9123 4567"), "6591234567@c.us");
  assert.equal(formatOpenWaChatId("919876543210@c.us"), "919876543210@c.us");
  assert.equal(formatOpenWaChatId("120363012345678901@g.us"), "120363012345678901@g.us");
  assert.equal(formatOpenWaChatId("12345"), "");
  assert.equal(formatOpenWaChatId(""), "");
});

test("extractMessageId extracts ID from common OpenWA payloads", () => {
  assert.equal(extractMessageId({ messageId: "msg_1" }), "msg_1");
  assert.equal(extractMessageId({ data: { id: "msg_2" } }), "msg_2");
  assert.equal(extractMessageId({ key: { id: "msg_3" } }), "msg_3");
  assert.equal(extractMessageId(null), null);
});

test("sendWhatsAppText fails cleanly when env vars are missing", async () => {
  delete process.env.OPENWA_BASE_URL;
  delete process.env.OPENWA_SESSION_ID;
  delete process.env.OPENWA_API_KEY;

  const status = getOpenWaStatus();
  assert.equal(status.configured, false);
  assert.equal(status.apiKeyConfigured, false);
  assert.equal(status.baseUrlConfigured, false);
  assert.equal(status.sessionIdConfigured, false);

  const res = await sendWhatsAppText("+919876543210", "Hello");
  assert.equal(res.ok, false);
  assert.equal(res.httpStatus, null);
  assert.match(res.error || "", /Missing backend configuration/);
  restoreEnv();
});

test("sendWhatsAppText validates recipient number and empty message", async () => {
  process.env.OPENWA_BASE_URL = "http://127.0.0.1:9999";
  process.env.OPENWA_SESSION_ID = "main-session";
  process.env.OPENWA_API_KEY = "test-secret-key";

  const badPhone = await sendWhatsAppText("123", "Hello");
  assert.equal(badPhone.ok, false);
  assert.match(badPhone.error || "", /valid recipient phone number/i);

  const emptyMsg = await sendWhatsAppText("+919876543210", "   ");
  assert.equal(emptyMsg.ok, false);
  assert.match(emptyMsg.error || "", /empty/i);
  restoreEnv();
});

test("sendWhatsAppText handles valid send, 401 bad key, 404 bad session, and timeout against OpenWA v0.39.2 mock", async () => {
  let receivedHeaders: http.IncomingHttpHeaders = {};
  let receivedPath = "";
  let receivedBody: any = null;

  const server = http.createServer((req, res) => {
    receivedHeaders = req.headers;
    receivedPath = req.url || "";
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        receivedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        receivedBody = null;
      }

      if (req.headers["x-api-key"] !== "valid-key") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      if (!receivedPath.includes("/api/sessions/valid-session/messages/send-text")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session not found" }));
        return;
      }
      if (receivedBody?.text === "__TIMEOUT__") {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end("{}");
          }
        }, 400);
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, data: { messageId: "wamid.test.123" } }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Valid request
    process.env.OPENWA_BASE_URL = baseUrl;
    process.env.OPENWA_SESSION_ID = "valid-session";
    process.env.OPENWA_API_KEY = "valid-key";

    const okRes = await sendWhatsAppText("+91 98765 43210", "Susruta Hospital test");
    assert.equal(okRes.ok, true);
    assert.equal(okRes.httpStatus, 201);
    assert.equal(okRes.messageId, "wamid.test.123");
    assert.equal(okRes.chatId, "919876543210@c.us");
    assert.equal(receivedPath, "/api/sessions/valid-session/messages/send-text");
    assert.equal(receivedHeaders["x-api-key"], "valid-key");
    assert.deepEqual(receivedBody, {
      chatId: "919876543210@c.us",
      text: "Susruta Hospital test",
    });

    // 2. Incorrect API key
    process.env.OPENWA_API_KEY = "wrong-key";
    const badKey = await sendWhatsAppText("+919876543210", "Test");
    assert.equal(badKey.ok, false);
    assert.equal(badKey.httpStatus, 401);

    // 3. Incorrect session ID
    process.env.OPENWA_API_KEY = "valid-key";
    process.env.OPENWA_SESSION_ID = "wrong-session";
    const badSess = await sendWhatsAppText("+919876543210", "Test");
    assert.equal(badSess.ok, false);
    assert.equal(badSess.httpStatus, 404);

    // 4. Timeout
    process.env.OPENWA_SESSION_ID = "valid-session";
    const timeoutRes = await sendWhatsAppText("+919876543210", "__TIMEOUT__", 80);
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.httpStatus, null);
    assert.match(timeoutRes.error || "", /Timed out/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    restoreEnv();
  }
});

test("buildWhatsAppMessage formats OTP, TOKEN_BASED, reschedule, and privacy-safe prescription templates", () => {
  const otpMsg = buildWhatsAppMessage("LOGIN_OTP", { otp: "654321" });
  assert.match(otpMsg.text, /654321/);
  assert.match(otpMsg.text, /5 minutes/);
  assert.doesNotMatch(otpMsg.preview, /654321/);

  const tokenAppt = buildWhatsAppMessage("APPOINTMENT_BOOKED", {
    patientName: "Asha",
    date: "2026-12-30",
    schedulingType: "TOKEN_BASED",
    sessionName: "MORNING",
    tokenNumber: 12,
  });
  assert.match(tokenAppt.text, /MORNING Session/);
  assert.match(tokenAppt.text, /Token #12/);

  const resched = buildWhatsAppMessage("APPOINTMENT_RESCHEDULED", {
    patientName: "Asha",
    previousDate: "2026-12-29",
    previousTimeSlot: "10:00 AM",
    date: "2026-12-30",
    timeSlot: "11:00 AM",
    schedulingType: "TIME_BASED",
  });
  assert.match(resched.text, /Previous:/);
  assert.match(resched.text, /Updated:/);
  assert.match(resched.text, /11:00 AM/);

  const rx = buildWhatsAppMessage("PRESCRIPTION_AVAILABLE", { patientName: "Asha" });
  assert.match(rx.text, /Patient Portal/i);
});
