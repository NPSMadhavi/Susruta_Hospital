const inFlight = new Map<string, number>();
const inFlightGets = new Map<string, Promise<Response>>();
const DEFAULT_API_TIMEOUT_MS = 30_000;

function isUploadBody(body: BodyInit | null | undefined): boolean {
  return (
    typeof FormData !== "undefined" && body instanceof FormData ||
    typeof Blob !== "undefined" && body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  );
}

function classifyFetchError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "TimeoutError") return "timeout";
    if (error.name === "AbortError") return "aborted";
  }
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return "timeout";
    if (error.name === "AbortError") return "aborted";
    if (error.name === "TypeError") return "network_error";
    return error.name;
  }
  return "unknown";
}

/** Add bounded timeout, GET deduplication, and metadata-only diagnostics to every same-origin API fetch. */
export function installApiDiagnostics() {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.includes("/api/")) return originalFetch(input, init);

    const endpoint = url.pathname.split("/").map((part) => (/^\d+$/.test(part) || part.length > 32 ? ":id" : part)).join("/");
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const key = `${method} ${endpoint}`;
    const now = Date.now();
    const prior = inFlight.get(key);
    inFlight.set(key, now);

    const externalSignal = init.signal ?? (input instanceof Request ? input.signal : undefined);
    const body = init.body ?? (input instanceof Request ? input.body : undefined);

    // Deduplicate identical concurrent GET requests without external AbortSignals
    const canDedupe = method === "GET" && !externalSignal && !(input instanceof Request);
    const dedupeKey = canDedupe ? url.href : "";
    if (canDedupe) {
      const existing = inFlightGets.get(dedupeKey);
      if (existing) {
        const res = await existing;
        return res.clone();
      }
    }

    // Avoid aborting large file uploads or duplicating an existing caller signal/timeout.
    const signal =
      externalSignal || isUploadBody(body as BodyInit | null | undefined)
        ? externalSignal
        : AbortSignal.timeout(DEFAULT_API_TIMEOUT_MS);

    const startedAt = performance.now();
    const execPromise = originalFetch(input, signal ? { ...init, signal } : init);
    if (canDedupe) {
      inFlightGets.set(dedupeKey, execPromise);
    }

    try {
      const response = await execPromise;
      if (import.meta.env.DEV) {
        console.debug("[api] request", {
          method,
          endpoint,
          durationMs: Math.round(performance.now() - startedAt),
          status: response.status,
          duplicate: prior !== undefined && now - prior < 1000,
        });
      }
      return canDedupe ? response.clone() : response;
    } catch (error) {
      if (import.meta.env.DEV) {
        console.debug("[api] request failed", {
          method,
          endpoint,
          durationMs: Math.round(performance.now() - startedAt),
          duplicate: prior !== undefined && now - prior < 1000,
          reason: classifyFetchError(error),
        });
      }
      throw error;
    } finally {
      if (canDedupe && inFlightGets.get(dedupeKey) === execPromise) {
        inFlightGets.delete(dedupeKey);
      }
      if (inFlight.get(key) === now) inFlight.delete(key);
    }
  };
}

/** Fetch API data with a bounded wait and safe development diagnostics. */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { credentials: "include", ...init });
}
