export type AdminAppointmentChannel = "offline" | "online";

export interface AdminAppointmentSeenState {
  offline: number[];
  online: number[];
}

export type AdminBadgeStorage = Pick<Storage, "getItem" | "setItem">;

export const ADMIN_APPT_SEEN_STORAGE_KEY = "susruta:admin:appointments-seen:v1";

export function emptyAdminAppointmentSeen(): AdminAppointmentSeenState {
  return { offline: [], online: [] };
}

export function readAdminAppointmentSeen(
  storage: AdminBadgeStorage | undefined,
): AdminAppointmentSeenState {
  try {
    const raw = storage?.getItem(ADMIN_APPT_SEEN_STORAGE_KEY);
    if (!raw) return emptyAdminAppointmentSeen();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyAdminAppointmentSeen();

    const record = parsed as Record<string, unknown>;
    const normalizeIds = (val: unknown): number[] => {
      if (!Array.isArray(val)) return [];
      const unique = new Set<number>();
      for (const item of val) {
        if (typeof item === "number" && Number.isInteger(item) && item > 0) {
          unique.add(item);
        }
      }
      return [...unique];
    };

    return {
      offline: normalizeIds(record.offline),
      online: normalizeIds(record.online),
    };
  } catch {
    return emptyAdminAppointmentSeen();
  }
}

export function saveAdminAppointmentSeen(
  storage: AdminBadgeStorage | undefined,
  state: AdminAppointmentSeenState,
): boolean {
  if (!storage) return false;
  try {
    const serialized = JSON.stringify(state);
    if (storage.getItem(ADMIN_APPT_SEEN_STORAGE_KEY) !== serialized) {
      storage.setItem(ADMIN_APPT_SEEN_STORAGE_KEY, serialized);
    }
    return true;
  } catch {
    return false;
  }
}

export function markAppointmentsSeen(
  state: AdminAppointmentSeenState,
  channel: AdminAppointmentChannel,
  ids: number[],
): AdminAppointmentSeenState {
  if (!ids.length) return state;
  const existing = new Set(state[channel]);
  const initialSize = existing.size;
  for (const id of ids) {
    if (Number.isInteger(id) && id > 0) {
      existing.add(id);
    }
  }
  if (existing.size === initialSize) return state;
  return {
    ...state,
    [channel]: [...existing],
  };
}

export function countUnseenAppointments<T extends { id: number }>(
  seenIds: number[],
  appts: T[],
  isEligible: (appt: T) => boolean,
): number {
  const seenSet = new Set(seenIds);
  let count = 0;
  for (const appt of appts) {
    if (isEligible(appt) && !seenSet.has(appt.id)) {
      count += 1;
    }
  }
  return count;
}
