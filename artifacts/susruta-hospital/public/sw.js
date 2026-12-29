// Service Worker for Susruta Hospital — Web Push + Notification Click Routing
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {
    title: "Susruta Hospital",
    body: "You have a new update from Susruta Hospital.",
    url: "/portal/dashboard",
    icon: "/logo.png",
    tag: undefined,
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      const rawTitle = typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "";
      const formattedTitle = rawTitle
        ? /susruta\s+hospital/i.test(rawTitle)
          ? rawTitle
          : `Susruta Hospital — ${rawTitle}`
        : payload.title;
      payload = {
        title: formattedTitle,
        body: parsed.body || payload.body,
        url: parsed.url || payload.url,
        icon: parsed.icon || payload.icon,
        tag: typeof parsed.tag === "string" && parsed.tag.trim() ? parsed.tag.trim() : undefined,
      };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  const notificationOptions = {
    body: payload.body,
    icon: payload.icon,
    badge: "/favicon.png",
    data: { url: payload.url },
  };
  if (payload.tag) {
    notificationOptions.tag = payload.tag;
  }

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title, notificationOptions),
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
        for (const client of clients) {
          client.postMessage({
            type: "SUSRUTA_PUSH_RECEIVED",
            payload,
          });
        }
      }),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || "/portal/dashboard";
  const targetUrl = new URL(rawUrl, self.location.origin).href;
  const portalPrefix = new URL("/portal/dashboard", self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client && client.url.startsWith(portalPrefix)) {
          client.postMessage({
            type: "SUSRUTA_NOTIFICATION_CLICK",
            url: rawUrl,
            targetUrl,
          });
          return client.focus();
        }
      }
      for (const client of list) {
        if ("focus" in client && client.url.startsWith(self.location.origin)) {
          return client
            .navigate(targetUrl)
            .then(() => client.focus())
            .catch(() => self.clients.openWindow(targetUrl));
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
