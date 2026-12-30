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
  const rawUrl = event.notification.data && event.notification.data.url;
  let target;
  try {
    target = new URL(rawUrl || "/portal/dashboard", self.location.origin);
    if (!["http:", "https:"].includes(target.protocol)) throw new Error("Unsupported URL");
  } catch {
    target = new URL("/portal/dashboard", self.location.origin);
  }
  const targetUrl = target.href;
  const portalTarget = target.origin === self.location.origin && target.pathname === "/portal/dashboard";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        const clientUrl = new URL(client.url);
        // Existing local admin notifications have no URL: keep their current window.
        if (!rawUrl && "focus" in client && clientUrl.origin === self.location.origin) return client.focus();
        if (portalTarget && "focus" in client && clientUrl.origin === self.location.origin && clientUrl.pathname === "/portal/dashboard") {
          client.postMessage({
            type: "SUSRUTA_NOTIFICATION_CLICK",
            url: targetUrl,
            targetUrl,
          });
          return client.focus();
        }
      }
      for (const client of list) {
        if (target.origin === self.location.origin && "focus" in client && new URL(client.url).origin === self.location.origin) {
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
