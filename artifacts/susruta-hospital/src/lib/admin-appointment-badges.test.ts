import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyAdminAppointmentSeen,
  readAdminAppointmentSeen,
  saveAdminAppointmentSeen,
  markAppointmentsSeen,
  countUnseenAppointments,
  type AdminBadgeStorage,
} from "./admin-appointment-badges";

function createMemoryStorage(): AdminBadgeStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
  };
}

test("admin appointment badge tracks offline and online seen state independently and persists", () => {
  const storage = createMemoryStorage();
  const offlineAppts = [
    { id: 1, status: "pending" },
    { id: 2, status: "pending" },
    { id: 3, status: "completed" },
  ];
  const onlineAppts = [
    { id: 101, status: "pending", joinEnabled: false },
    { id: 102, status: "confirmed", joinEnabled: false },
  ];

  const isOfflineNew = (a: { status: string }) => a.status === "pending";
  const isOnlineNew = (a: { status: string; joinEnabled?: boolean }) =>
    ["pending", "confirmed"].includes(a.status) || Boolean(a.joinEnabled);

  let state = emptyAdminAppointmentSeen();
  assert.equal(countUnseenAppointments(state.offline, offlineAppts, isOfflineNew), 2);
  assert.equal(countUnseenAppointments(state.online, onlineAppts, isOnlineNew), 2);

  // Viewing offline appt #1 reduces offline count to 1 without affecting online
  state = markAppointmentsSeen(state, "offline", [1]);
  assert.equal(countUnseenAppointments(state.offline, offlineAppts, isOfflineNew), 1);
  assert.equal(countUnseenAppointments(state.online, onlineAppts, isOnlineNew), 2);

  // Viewing offline appt #2 reduces offline count to 0
  state = markAppointmentsSeen(state, "offline", [2]);
  assert.equal(countUnseenAppointments(state.offline, offlineAppts, isOfflineNew), 0);

  // Persist and reload across browser refresh
  assert.equal(saveAdminAppointmentSeen(storage, state), true);
  const reloaded = readAdminAppointmentSeen(storage);
  assert.equal(countUnseenAppointments(reloaded.offline, offlineAppts, isOfflineNew), 0);
  assert.equal(countUnseenAppointments(reloaded.online, onlineAppts, isOnlineNew), 2);

  // Newly arrived offline appointment triggers badge again while previously viewed stay seen
  const withNewOffline = [...offlineAppts, { id: 4, status: "pending" }];
  assert.equal(countUnseenAppointments(reloaded.offline, withNewOffline, isOfflineNew), 1);
});

test("corrupt storage safely falls back to empty seen state", () => {
  const storage: AdminBadgeStorage = {
    getItem: () => "{not-json",
    setItem: () => {},
  };
  assert.deepEqual(readAdminAppointmentSeen(storage), emptyAdminAppointmentSeen());
});
