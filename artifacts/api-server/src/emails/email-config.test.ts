import test from "node:test";
import assert from "node:assert/strict";
import { decryptSmtpPassword, encryptSmtpPassword, resolveSmtpConfig } from "./email-config";

const ENV_FALLBACK: NodeJS.ProcessEnv = {
  SMTP_HOST: "smtp.env-fallback.example",
  SMTP_PORT: "587",
  SMTP_USER: "env-user@example.com",
  SMTP_PASS: "env pass 1234",
  SMTP_SECURE: "false",
  SMTP_FROM_NAME: "Env Hospital",
  SMTP_FROM_EMAIL: "env-noreply@example.com",
};

test("prefers database SMTP settings over .env fallback", () => {
  const cfg = resolveSmtpConfig(
    {
      smtpHost: "smtp.admin-db.example",
      smtpPort: 465,
      smtpUser: "db-user@example.com",
      smtpPass: "db pass 5678",
      smtpSecure: true,
      smtpFromName: "DB Hospital",
      smtpFromEmail: "db-noreply@example.com",
      smtpSubscriberFrom: "db-updates@example.com",
    },
    ENV_FALLBACK,
  );

  assert.deepEqual(cfg, {
    host: "smtp.admin-db.example",
    port: 465,
    user: "db-user@example.com",
    pass: "dbpass5678",
    secure: true,
    fromName: "DB Hospital",
    fromEmail: "db-noreply@example.com",
    subscriberFrom: "db-updates@example.com",
  });
});

test("uses .env fallback only when no database SMTP configuration exists", () => {
  const cfg = resolveSmtpConfig(
    {
      smtpHost: null,
      smtpPort: 587,
      smtpUser: "",
      smtpPass: null,
    },
    ENV_FALLBACK,
  );

  assert.deepEqual(cfg, {
    host: "smtp.env-fallback.example",
    port: 587,
    user: "env-user@example.com",
    pass: "envpass1234",
    secure: false,
    fromName: "Env Hospital",
    fromEmail: "env-noreply@example.com",
    subscriberFrom: "env-noreply@example.com",
  });
});

test("falls back to .env when Admin SMTP has only default/partial host without user/pass", () => {
  const cfg = resolveSmtpConfig(
    {
      smtpHost: "smtp.gmail.com",
      smtpPort: 587,
      smtpUser: "",
      smtpPass: null,
    },
    ENV_FALLBACK,
  );

  assert.deepEqual(cfg, {
    host: "smtp.env-fallback.example",
    port: 587,
    user: "env-user@example.com",
    pass: "envpass1234",
    secure: false,
    fromName: "Env Hospital",
    fromEmail: "env-noreply@example.com",
    subscriberFrom: "env-noreply@example.com",
  });
});

test("returns null when neither database nor .env SMTP configuration exists", () => {
  assert.equal(resolveSmtpConfig(null, {}), null);
});

test("encrypts SMTP passwords at rest and supports different From Email vs SMTP Username", () => {
  const encrypted = encryptSmtpPassword("provider-secret-pass");
  assert.ok(encrypted.startsWith("enc:v1:"));
  assert.notEqual(encrypted, "provider-secret-pass");
  assert.equal(decryptSmtpPassword(encrypted), "provider-secret-pass");

  const cfg = resolveSmtpConfig(
    {
      smtpHost: "smtp.provider.example",
      smtpPort: 587,
      smtpUser: "apikey",
      smtpPass: encrypted,
      smtpSecure: false,
      smtpFromName: "Susruta Hospital",
      smtpFromEmail: "care@susrutahospital.com",
      smtpSubscriberFrom: "updates@susrutahospital.com",
    },
    ENV_FALLBACK,
  );

  assert.equal(cfg?.user, "apikey");
  assert.equal(cfg?.pass, "provider-secret-pass");
  assert.equal(cfg?.fromEmail, "care@susrutahospital.com");
  assert.equal(cfg?.subscriberFrom, "updates@susrutahospital.com");
});
