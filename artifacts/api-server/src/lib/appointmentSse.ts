import type { Response } from "express";

const doctorClients = new Set<Response>();
const inhouseAdminClients = new Set<Response>();
const queueDisplayClients = new Set<Response>();

export function addInhouseAdminSseClient(res: Response) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const keepAlive = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25_000);

  inhouseAdminClients.add(res);

  res.on("close", () => {
    clearInterval(keepAlive);
    inhouseAdminClients.delete(res);
  });
}

export function broadcastInHouseQueueUpdated(payload: { id: number; status?: string; paymentStatus?: string }) {
  const msg = `event: queue_updated\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of inhouseAdminClients) {
    try { client.write(msg); } catch { inhouseAdminClients.delete(client); }
  }
  // Mirror every queue change to the public queue-display stream
  broadcastQueueDisplayChanged();
}

// ── Public queue-display SSE ─────────────────────────────────────────────────
export function addQueueDisplaySseClient(res: Response) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const keepAlive = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25_000);

  queueDisplayClients.add(res);

  res.on("close", () => {
    clearInterval(keepAlive);
    queueDisplayClients.delete(res);
  });
}

/** Tells every queue-display client to re-fetch the current queue snapshot. */
export function broadcastQueueDisplayChanged() {
  const msg = `event: queue_changed\ndata: {}\n\n`;
  for (const client of queueDisplayClients) {
    try { client.write(msg); } catch { queueDisplayClients.delete(client); }
  }
}

export function addAppointmentSseClient(res: Response) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const keepAlive = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25_000);

  doctorClients.add(res);

  res.on("close", () => {
    clearInterval(keepAlive);
    doctorClients.delete(res);
  });
}

function broadcast(event: string, data: object) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of doctorClients) {
    try { client.write(msg); } catch { doctorClients.delete(client); }
  }
}

export function broadcastNewOnlineAppointment(appt: object) {
  broadcast("new_online_appointment", appt);
}

export function broadcastAppointmentUpdated(payload: {
  id: number;
  joinEnabled?: boolean;
  status?: string;
  patientJoinedAt?: string | null;
  patientName?: string;
  patientCode?: string | null;
  roomName?: string;
  rescheduleDates?: string | null;
  rescheduleChosen?: string | null;
  slot?: any;
  tokenStatus?: string | null;
  tokenNumber?: number | null;
  sessionName?: string | null;
  schedulingType?: string | null;
  nextNotifiedAt?: string | null;
}) {
  broadcast("appointment_updated", payload);
}

export function broadcastPermissionUpdate(apptId: number, participants: object[]) {
  broadcast("permission_update", { apptId, participants });
}

export function broadcastDirectCallUpdated(payload: object) {
  broadcast("direct_call_updated", payload);
}

// ── Patient Portal Notification SSE ──────────────────────────────────────────
const patientNotificationClients = new Map<number, Set<Response>>();

export function registerPatientNotificationResponse(patientId: number, res: Response): () => void {
  let set = patientNotificationClients.get(patientId);
  if (!set) {
    set = new Set();
    patientNotificationClients.set(patientId, set);
  }
  set.add(res);

  return () => {
    const current = patientNotificationClients.get(patientId);
    if (current) {
      current.delete(res);
      if (current.size === 0) patientNotificationClients.delete(patientId);
    }
  };
}

export function addPatientNotificationSseClient(patientId: number, res: Response) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const keepAlive = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25_000);

  const cleanup = registerPatientNotificationResponse(patientId, res);

  res.on("close", () => {
    clearInterval(keepAlive);
    cleanup();
  });
}

export function broadcastPatientNotification(
  patientId: number,
  payload: { type: "new_notification" | "notifications_read"; notification?: any; unreadCount?: number }
) {
  const clients = patientNotificationClients.get(patientId);
  if (!clients || clients.size === 0) return;
  const msg = `event: patient_notification\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.write(msg);
    } catch {
      clients.delete(client);
    }
  }
}
