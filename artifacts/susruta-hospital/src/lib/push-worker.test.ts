import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const workerSource = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

function worker(clients: any[] = []) {
  const listeners: Record<string, (event: any) => void> = {};
  const shown: any[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: "https://hospital.example.test" },
    addEventListener: (type: string, fn: any) => { listeners[type] = fn; },
    registration: { showNotification: async (...args: any[]) => { shown.push(args); } },
    clients: {
      matchAll: async () => clients,
      openWindow: async (url: string) => { opened.push(url); },
    },
  };
  vm.runInNewContext(workerSource, { self, URL });
  return {
    shown, opened,
    async emit(type: string, event: any) {
      let pending: Promise<unknown> | undefined;
      listeners[type]({ ...event, waitUntil: (promise: Promise<unknown>) => { pending = promise; } });
      await pending;
    },
  };
}

function client(path = "/portal/dashboard") {
  const messages: any[] = [];
  const navigations: string[] = [];
  let focused = 0;
  return {
    url: `https://hospital.example.test${path}`, messages, navigations,
    get focused() { return focused; },
    postMessage: (message: any) => messages.push(message),
    focus: async () => { focused++; },
    navigate: async (url: string) => { navigations.push(url); },
  };
}

test("push worker formats updates and informs open pages without real notifications", async () => {
  const tab = client();
  const sw = worker([tab]);
  await sw.emit("push", { data: { json: () => ({ title: "Clinic Update", body: "Test only", tag: "test-1" }) } });
  assert.equal(sw.shown[0][0], "Susruta Hospital — Clinic Update");
  assert.equal(sw.shown[0][1].tag, "test-1");
  assert.equal(tab.messages[0].type, "SUSRUTA_PUSH_RECEIVED");
});

test("push clicks preserve dashboard deep links and focus the existing portal", async () => {
  const tab = client();
  const sw = worker([tab]);
  await sw.emit("notificationclick", { notification: { close() {}, data: { url: "/portal/dashboard?tab=appointments&notificationId=42" } } });
  assert.equal(tab.messages[0].type, "SUSRUTA_NOTIFICATION_CLICK");
  assert.match(tab.messages[0].url, /tab=appointments&notificationId=42$/);
  assert.equal(tab.focused, 1);
  assert.equal(tab.navigations.length + sw.opened.length, 0);
});

test("broadcast destinations outside the dashboard are honored instead of silently focusing it", async () => {
  const tab = client();
  const sw = worker([tab]);
  await sw.emit("notificationclick", { notification: { close() {}, data: { url: "/contact" } } });
  assert.deepEqual(tab.navigations, ["https://hospital.example.test/contact"]);
  assert.equal(tab.messages.length, 0);
  await sw.emit("notificationclick", { notification: { close() {}, data: { url: "https://example.test/information" } } });
  assert.deepEqual(sw.opened, ["https://example.test/information"]);
});

test("admin local notifications retain their window and invalid URL schemes fall back to the portal", async () => {
  const tab = client("/admin/appointments");
  const sw = worker([tab]);
  await sw.emit("notificationclick", { notification: { close() {} } });
  assert.equal(tab.focused, 1);
  assert.equal(tab.navigations.length, 0);
  const closed = worker();
  await closed.emit("notificationclick", { notification: { close() {}, data: { url: "javascript:alert(1)" } } });
  assert.deepEqual(closed.opened, ["https://hospital.example.test/portal/dashboard"]);
});
