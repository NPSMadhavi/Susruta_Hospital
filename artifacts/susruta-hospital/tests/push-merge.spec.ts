import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const dictionaries = {
  en: JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8")),
  te: JSON.parse(readFileSync(new URL("../src/locales/te.json", import.meta.url), "utf8")),
};
const sourceKeys = JSON.parse(readFileSync(new URL("../src/locales/source-keys.json", import.meta.url), "utf8"));
const patient = { id: 4242, patientCode: "PT042", name: "Push Test Patient", email: "patient@example.test", emailVerified: true };

async function mockNetwork(page: Page, lang: "en" | "te") {
  await page.addInitScript(language => localStorage.setItem("susruta_language", language), lang);
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.endsWith("/sse") || url.pathname === "/api/appointments/notifications") return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (url.pathname === "/api/patient/me") return route.fulfill({ json: patient });
    if (url.pathname === "/api/admin/me") return route.fulfill({ json: { authenticated: true, id: 1, username: "Test Admin" } });
    if (url.pathname === "/api/patient/notifications" || url.pathname === "/api/admin/notifications") return route.fulfill({ json: { notifications: [], unreadCount: 0 } });
    if (url.pathname.includes("visitor")) return route.fulfill({ json: { totalUniqueVisitors: 10, todayVisitors: 1 } });
    if (url.pathname.includes("/settings")) return route.fulfill({ json: {} });
    if (url.pathname === "/api/direct-calls/patient/active") return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
  return (key: string) => dictionaries[lang][key] as string;
}

async function fakePush(page: Page, permission: "default" | "denied" = "default") {
  await page.addInitScript(initial => {
    const state = { permission: initial, permissionCalls: 0, subscription: null as any };
    const worker = new EventTarget();
    const registration = {
      pushManager: {
        getSubscription: async () => state.subscription,
        subscribe: async () => {
          state.subscription = { endpoint: "https://push.example.test/fake-device", toJSON: () => ({ keys: { p256dh: "TEST_PUBLIC", auth: "TEST_AUTH" } }), unsubscribe: async () => true };
          return state.subscription;
        },
      },
    };
    Object.defineProperty(window, "Notification", { configurable: true, value: {
      get permission() { return state.permission; },
      requestPermission: async () => { state.permissionCalls++; state.permission = "granted"; return "granted"; },
    } });
    Object.defineProperty(window, "PushManager", { configurable: true, value: class {} });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: Object.assign(worker, {
      getRegistration: async () => registration,
      register: async () => registration,
      ready: Promise.resolve(registration),
    }) });
    (window as any).__pushState = state;
  }, permission);
}

for (const lang of ["en", "te"] as const) {
  for (const width of [320, 768, 1440]) {
    test(`patient push opt-in is explicit, localized and responsive: ${lang}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const t = await mockNetwork(page, lang);
      await fakePush(page);
      let registered = false;
      let requests = 0;
      await page.route("**/api/push/**", route => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/vapid-public-key")) return route.fulfill({ json: { configured: true, publicKey: "AQID" } });
        if (path.endsWith("/status")) return route.fulfill({ json: { endpoints: registered ? ["https://push.example.test/fake-device"] : [], deviceCount: registered ? 1 : 0 } });
        expect(path).toBe("/api/push/subscribe");
        expect(route.request().postDataJSON()).toEqual({ endpoint: "https://push.example.test/fake-device", keys: { p256dh: "TEST_PUBLIC", auth: "TEST_AUTH" } });
        requests++; registered = true;
        return route.fulfill({ json: { success: true, subscriptionId: 123 } });
      });
      await page.goto("/portal/dashboard");
      const button = page.getByRole("button", { name: t(sourceKeys["Enable Notifications"]), exact: true });
      await expect(button).toBeVisible();
      expect(await page.evaluate(() => (window as any).__pushState.permissionCalls)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await button.click();
      await expect(button).toHaveCount(0);
      expect(requests).toBe(1);
      expect(await page.evaluate(() => (window as any).__pushState.permissionCalls)).toBe(1);
    });
  }

  test(`push click read counts remain correct on repeats and tab navigation: ${lang}`, async ({ page }) => {
    const t = await mockNetwork(page, lang);
    await fakePush(page, "denied");
    const read = new Set([1]);
    let reads = 0;
    await page.route("**/api/patient/notifications**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/read")) {
        reads++; read.add(Number(path.split("/").at(-2)));
        return route.fulfill({ json: { success: true } });
      }
      return route.fulfill({ json: { unreadCount: 2 - read.size, notifications: [1,2].map(id => ({ id, patientId: patient.id, notificationType: "HOSPITAL_ANNOUNCEMENT", title: `Test Update ${id}`, message: "Mocked announcement", isRead: read.has(id), createdAt: "2026-12-20T00:00:00Z" })) } });
    });
    await page.goto("/portal/dashboard?tab=appointments&notificationId=1");
    await expect.poll(() => reads).toBe(1);
    const bell = page.getByRole("button", { name: t("notifications.notifications"), exact: true });
    await expect(bell).toHaveText("1");
    const click = async (tab: string, id: number) => page.evaluate(({tab, id}) => {
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "SUSRUTA_NOTIFICATION_CLICK", url: `/portal/dashboard?tab=${tab}&notificationId=${id}` } }));
    }, {tab, id});
    await click("dashboard", 1);
    await expect.poll(() => reads).toBe(2);
    await expect(bell).toHaveText("1");
    await click("prescriptions", 2);
    await expect.poll(() => reads).toBe(3);
    await expect(page.getByRole("heading", { name: t("portal.prescriptions"), exact: true })).toBeVisible();
    await click("dashboard", 1);
    await expect.poll(() => reads).toBe(4);
    await expect(bell).toHaveText("");
    await expect(page.getByRole("heading", { name: t("notifications.all_notifications"), exact: true })).toBeVisible();
  });
}

test("error fallback translates live and retries successfully", async ({ page }) => {
  const t = await mockNetwork(page, "en");
  const html = `<!doctype html><html><body><div id="root"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';
    RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const {default: React} = await import('/node_modules/.vite/deps/react.js');
    const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
    const {createRoot} = ReactDOM;
    const {ErrorBoundary} = await import('/src/components/ErrorBoundary.tsx');
    const {useLanguage} = await import('/src/store/use-language.ts');
    window.languageStore = useLanguage;
    let fail = true;
    window.recover = () => { fail = false; };
    function Child() { if(fail) throw new Error('Synthetic merge regression'); return React.createElement('p',{},'Recovered'); }
    createRoot(document.getElementById('root')).render(React.createElement(ErrorBoundary,{},React.createElement(Child)));
  </script></body></html>`;
  await page.route("**/portal/merge-error-fixture", route => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("/portal/merge-error-fixture");
  await expect(page.getByRole("heading")).toHaveText(t("public.something_went_wrong"));
  await page.evaluate(() => (window as any).languageStore.setState({ lang: "te" }));
  await expect(page.getByRole("heading")).toHaveText(dictionaries.te["public.something_went_wrong"]);
  await expect(page.getByRole("button", { name: dictionaries.te["public.reload_page"], exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).recover());
  await page.getByRole("button", { name: dictionaries.te["public.try_again"], exact: true }).click();
  await expect(page.getByText("Recovered", { exact: true })).toBeVisible();
});

test("admin broadcast validation, confirmation, submission and history use matching contracts", async ({ page }) => {
  await mockNetwork(page, "te");
  await fakePush(page, "denied");
  let sends = 0;
  const campaign = { id: 17, title: "Test Hospital Update", message: "Mocked message only", channelsJson: '["push","whatsapp","email"]', targetedPatientCount: 2, subscribedDeviceCount: 1, pushSent: 1, pushFailed: 0, whatsappSent: 1, whatsappFailed: 0, emailSent: 2, emailFailed: 0, status: "COMPLETED", createdAt: "2026-12-20T00:00:00Z" };
  await page.route("**/api/admin/push-notifications/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/locations")) return route.fulfill({ json: { locations: ["Tirupati"], channels: { push: { configured: true, activeDeviceCount: 1 }, whatsapp: { configured: true }, email: { configured: true } } } });
    if (path.endsWith("/estimate")) return route.fulfill({ json: { targetedPatientCount: 2, subscribedDeviceCount: 1, withEmail: 2, withPhone: 1 } });
    if (path.endsWith("/send")) {
      sends++;
      expect(route.request().postDataJSON()).toMatchObject({ title: campaign.title, message: campaign.message, recipientType: "all_patients" });
      return route.fulfill({ json: { campaign } });
    }
    if (path.endsWith("/campaigns")) return route.fulfill({ json: { campaigns: [campaign], total: 1 } });
    return route.fulfill({ json: { campaign, deliveries: [{ id: 1, patientId: 4242, patientName: patient.name, channel: "push", status: "ACCEPTED", httpStatus: 201 }] } });
  });
  await page.goto("/admin/notifications");
  await page.getByRole("button", { name: "Send Notification", exact: true }).click();
  await expect(page.getByText("Title is required.", { exact: true })).toBeVisible();
  await page.getByPlaceholder("Hospital Update – Hyderabad").fill(campaign.title);
  await page.locator("textarea").fill(campaign.message);
  await page.getByRole("button", { name: "Send Notification", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Confirm Notification", exact: true })).toBeVisible();
  expect(sends).toBe(0);
  await page.getByRole("button", { name: "Confirm & Send", exact: true }).click();
  await expect.poll(() => sends).toBe(1);
  await page.goto("/admin/notifications/history");
  await expect(page.getByRole("heading", { name: "Notification History", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByText("ACCEPTED", { exact: true })).toBeVisible();
  expect(sends).toBe(1);
});
