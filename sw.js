const CACHE_NAME = "reem-liora-home-v1.6.13";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// ---- Background FIFO Action Queue (survives screen lock / app close) ----
const swActionQueue = [];
let swQueueRunning = false;

async function fetchActionWithRetry(act) {
  const headers = {
    "Content-Type": "application/json",
    "ngrok-skip-browser-warning": "true",
  };
  if (act.token) headers["Authorization"] = "Bearer " + act.token;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(act.url, {
        method: "POST",
        headers,
        body: JSON.stringify(act.body || {}),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      const retryable = res.status === 502 || res.status === 503 || res.status === 504;
      if (retryable && attempt === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      const ok = res.ok && data.ok !== false;
      const errMsg = ok
        ? ""
        : (data.detail || data.message || (!res.ok ? ("שגיאת שרת " + res.status) : "הפעולה נכשלה"));
      return { ok, data, error: errMsg };
    } catch (err) {
      clearTimeout(timer);
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      const msg = err && err.name === "AbortError"
        ? "חלף זמן ההמתנה מול השרת"
        : "אין תקשורת מול השרת";
      return { ok: false, data: {}, error: msg };
    }
  }
  return { ok: false, data: {}, error: "הפעולה נכשלה" };
}

async function drainSwActionQueue() {
  if (swQueueRunning) return;
  swQueueRunning = true;
  try {
    while (swActionQueue.length > 0) {
      const act = swActionQueue.shift();
      const result = await fetchActionWithRetry(act);
      const remaining = swActionQueue.length;
      const winClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const hasVisible = winClients.some((c) => c.visibilityState === "visible");

      for (const client of winClients) {
        client.postMessage({
          type: "ACTION_RESULT",
          id: act.id,
          ok: result.ok,
          label: act.label || "",
          data: result.data,
          error: result.error,
          remaining,
        });
      }

      if (!result.ok && !hasVisible) {
        try {
          await self.registration.showNotification("❌ הפעולה לא בוצעה", {
            body: `${act.label || "פקודה לבית"}${result.error ? " — " + result.error : ""}`,
            icon: "./icon-192.png",
            badge: "./icon-192.png",
            dir: "rtl",
            lang: "he",
            tag: `cmd-fail-${act.id}`,
            renotify: true,
            requireInteraction: true,
            data: { url: "./" },
          });
        } catch (_) {}
      }

      if (act.spaceMs > 0 && swActionQueue.length > 0) {
        await new Promise((r) => setTimeout(r, Number(act.spaceMs)));
      }
    }
  } finally {
    swQueueRunning = false;
  }
}

self.addEventListener("message", (event) => {
  const msg = event.data;
  if (msg && msg.type === "ENQUEUE_ACTION" && msg.action && msg.action.url) {
    swActionQueue.push(msg.action);
    event.waitUntil(drainSwActionQueue());
  }
});

self.addEventListener("push", (event) => {
  let data = { title: "ראם וליאורה — הבית", body: "התקבלה התראה מהבית.", tag: "home-alert", url: "./" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        data = { ...data, ...parsed };
      }
    }
  } catch (_) {
    try {
      if (event.data) data.body = event.data.text() || data.body;
    } catch (__) {}
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "ראם וליאורה — הבית", {
      body: data.body || "",
      icon: "./icon-192.png",
      badge: "./icon-192.png",
      dir: "rtl",
      lang: "he",
      tag: data.tag || "home-alert",
      renotify: true,
      requireInteraction: Boolean(data.requireInteraction),
      data: { url: data.url || "./" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "./";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((winClients) => {
      for (const client of winClients) {
        if ("focus" in client) {
          client.focus();
          if (targetUrl && targetUrl !== "./" && "navigate" in client) {
            client.navigate(targetUrl).catch(() => {});
          }
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});

// Stale-while-revalidate for static shell assets (instant 0ms boot!)
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/") || event.request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const netPromise = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return res;
        })
        .catch(() => cached);
      if (cached) {
        event.waitUntil(netPromise);
        return cached;
      }
      return netPromise;
    })
  );
});
