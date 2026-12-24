/**
 * Shared SSE (EventSource) Manager for Susruta Hospital.
 *
 * Solves HTTP/1.1 6-connection-per-origin exhaustion by:
 * 1. Sharing a single EventSource per URL across all components in the same tab (ref-counted).
 * 2. Electing a single leader tab per SSE URL via Web Locks + BroadcastChannel so multiple
 *    open tabs of the same portal share one physical HTTP/1.1 connection.
 */

type SseEventHandler = (event: MessageEvent<string>) => void;

export interface SseSubscriptionOptions {
  withCredentials?: boolean;
  onError?: (event: Event) => void;
}

interface ChannelEntry {
  url: string;
  withCredentials: boolean;
  handlers: Map<string, Set<SseEventHandler>>;
  errorHandlers: Set<(event: Event) => void>;
  registeredEvents: Set<string>;
  es: EventSource | null;
  isLeader: boolean;
  closed: boolean;
  releaseLock: (() => void) | null;
  refCount: number;
}

const CHANNEL_NAME = "susruta-sse-hub-v1";
const entries = new Map<string, ChannelEntry>();
let bc: BroadcastChannel | null = null;

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!bc) {
    bc = new BroadcastChannel(CHANNEL_NAME);
    bc.onmessage = (msg: MessageEvent) => {
      const payload = msg.data;
      if (!payload || typeof payload !== "object") return;

      if (payload.type === "sse_event") {
        const entry = entries.get(payload.url);
        if (!entry || entry.isLeader) return;
        dispatchLocal(entry, payload.eventName, payload.data);
      } else if (payload.type === "register_events") {
        const entry = entries.get(payload.url);
        if (entry && entry.isLeader && entry.es) {
          for (const ev of payload.events as string[]) {
            attachEventListener(entry, ev);
          }
        }
      } else if (payload.type === "sse_logout") {
        closeMatchingSseConnections(payload.prefix);
      }
    };
  }
  return bc;
}

function dispatchLocal(entry: ChannelEntry, eventName: string, data: string) {
  const set = entry.handlers.get(eventName);
  if (!set || set.size === 0) return;
  const syntheticEvent = new MessageEvent<string>(eventName, { data });
  for (const handler of set) {
    try {
      handler(syntheticEvent);
    } catch (err) {
      console.error(`[SSE] handler error for ${entry.url} (${eventName}):`, err);
    }
  }
}

function attachEventListener(entry: ChannelEntry, eventName: string) {
  if (!entry.es || entry.registeredEvents.has(eventName)) return;
  entry.registeredEvents.add(eventName);

  if (eventName === "message") {
    entry.es.onmessage = (e: MessageEvent<string>) => {
      dispatchLocal(entry, "message", e.data);
      getBroadcastChannel()?.postMessage({
        type: "sse_event",
        url: entry.url,
        eventName: "message",
        data: e.data,
      });
    };
    return;
  }

  entry.es.addEventListener(eventName, (e: Event) => {
    const data = (e as MessageEvent<string>).data;
    dispatchLocal(entry, eventName, data);
    getBroadcastChannel()?.postMessage({
      type: "sse_event",
      url: entry.url,
      eventName,
      data,
    });
  });
}

function openLeaderEventSource(entry: ChannelEntry) {
  if (entry.closed || entry.es) return;
  entry.isLeader = true;
  entry.registeredEvents.clear();
  const es = new EventSource(entry.url, { withCredentials: entry.withCredentials });
  entry.es = es;

  for (const eventName of entry.handlers.keys()) {
    attachEventListener(entry, eventName);
  }

  es.onerror = (ev) => {
    for (const errHandler of entry.errorHandlers) {
      try {
        errHandler(ev);
      } catch {
        // ignore
      }
    }
  };
}

function startLeaderElection(entry: ChannelEntry) {
  const canCoordinate =
    typeof navigator !== "undefined" &&
    "locks" in navigator &&
    typeof navigator.locks?.request === "function" &&
    typeof BroadcastChannel !== "undefined";

  if (!canCoordinate) {
    openLeaderEventSource(entry);
    return;
  }

  getBroadcastChannel();
  const lockName = `susruta-sse:${entry.url}`;

  navigator.locks
    .request(lockName, { mode: "exclusive" }, () => {
      if (entry.closed) return Promise.resolve();
      openLeaderEventSource(entry);
      return new Promise<void>((resolve) => {
        entry.releaseLock = resolve;
      });
    })
    .catch(() => {
      if (!entry.closed && !entry.es) {
        openLeaderEventSource(entry);
      }
    });
}

function teardownEntry(entry: ChannelEntry) {
  entry.closed = true;
  if (entry.es) {
    entry.es.close();
    entry.es = null;
  }
  entry.isLeader = false;
  if (entry.releaseLock) {
    entry.releaseLock();
    entry.releaseLock = null;
  }
  entries.delete(entry.url);
}

/**
 * Subscribe to an SSE endpoint, sharing the underlying EventSource within the tab
 * and across same-origin tabs. Returns an unsubscribe cleanup function.
 */
export function subscribeSse(
  url: string,
  listeners: Record<string, SseEventHandler>,
  options: SseSubscriptionOptions = {},
): () => void {
  const withCredentials = options.withCredentials ?? true;
  let entry = entries.get(url);

  if (!entry) {
    entry = {
      url,
      withCredentials,
      handlers: new Map(),
      errorHandlers: new Set(),
      registeredEvents: new Set(),
      es: null,
      isLeader: false,
      closed: false,
      releaseLock: null,
      refCount: 0,
    };
    entries.set(url, entry);
    startLeaderElection(entry);
  }

  entry.refCount += 1;
  const newEvents: string[] = [];

  for (const [eventName, handler] of Object.entries(listeners)) {
    let set = entry.handlers.get(eventName);
    if (!set) {
      set = new Set();
      entry.handlers.set(eventName, set);
      newEvents.push(eventName);
    }
    set.add(handler);
    if (entry.isLeader && entry.es) {
      attachEventListener(entry, eventName);
    }
  }

  if (options.onError) {
    entry.errorHandlers.add(options.onError);
  }

  if (newEvents.length > 0 && !entry.isLeader) {
    getBroadcastChannel()?.postMessage({
      type: "register_events",
      url,
      events: newEvents,
    });
  }

  const capturedEntry = entry;
  let unsubscribed = false;

  return () => {
    if (unsubscribed) return;
    unsubscribed = true;

    for (const [eventName, handler] of Object.entries(listeners)) {
      capturedEntry.handlers.get(eventName)?.delete(handler);
    }
    if (options.onError) {
      capturedEntry.errorHandlers.delete(options.onError);
    }

    capturedEntry.refCount = Math.max(0, capturedEntry.refCount - 1);
    if (capturedEntry.refCount === 0) {
      teardownEntry(capturedEntry);
    }
  };
}

/**
 * Returns true if the given SSE URL currently has an active connection in this tab
 * or is coordinated via an active entry.
 */
export function isSseConnected(url: string): boolean {
  const entry = entries.get(url);
  if (!entry) return false;
  if (entry.isLeader) {
    return entry.es?.readyState === EventSource.OPEN;
  }
  return !entry.closed;
}

/**
 * Close SSE connections matching a URL prefix (e.g. on logout) and notify other tabs.
 */
export function closeMatchingSseConnections(prefix?: string, broadcast = false) {
  for (const entry of Array.from(entries.values())) {
    if (!prefix || entry.url.includes(prefix)) {
      teardownEntry(entry);
    }
  }
  if (broadcast) {
    getBroadcastChannel()?.postMessage({ type: "sse_logout", prefix });
  }
}
