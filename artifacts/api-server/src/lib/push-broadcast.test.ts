import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformSync } from "esbuild";

// Execute the actual broadcast service with in-memory DB/operators and fake providers.
// The VM has no process, network, real timers or access to application dependencies.
function sandbox() {
  const names = ["patientsTable", "pushBroadcastCampaignsTable", "pushBroadcastDeliveriesTable", "pushSubscriptionsTable", "siteSettingsTable"];
  const tables = Object.fromEntries(names.map(name => [name, new Proxy({ name }, { get: (obj, key) => key === "name" ? obj.name : `${name}.${String(key)}` })]));
  const rows: Record<string, any[]> = Object.fromEntries(names.map(name => [name, []]));
  const pending: Array<() => void> = [];
  const pushes: any[] = [];
  const messages: any[] = [];
  const conditions = {
    eq: (column: string, value: any) => (row: any) => row[column.split(".")[1]] === value,
    inArray: (column: string, values: any[]) => (row: any) => values.includes(row[column.split(".")[1]]),
    and: (...parts: any[]) => (row: any) => parts.every(fn => fn(row)),
    isNotNull: (column: string) => (row: any) => row[column.split(".")[1]] != null,
    lt: (column: string, value: any) => (row: any) => row[column.split(".")[1]] < (typeof value === "string" && value.includes("Table.") ? row[value.split(".")[1]] : value),
    lte: (column: string, value: any) => (row: any) => row[column.split(".")[1]] <= value,
    desc: (column: string) => column,
  };
  const db = {
    select() {
      let table = "";
      let predicate = (_: any) => true;
      let limit = Infinity;
      const query: any = {
        from: (target: any) => { table = target.name; return query; },
        where: (filter: any) => { predicate = filter; return query; },
        limit: (count: number) => { limit = count; return query; },
        then: (resolve: any, reject: any) => Promise.resolve(rows[table].filter(predicate).slice(0, limit)).then(resolve, reject),
      };
      return query;
    },
    insert(target: any) {
      let values: any[] = [];
      let done = false;
      const save = () => {
        if (!done) {
          values = values.map(value => ({ id: rows[target.name].length + 1, retryCount: 0, maxRetries: 3, ...value }));
          rows[target.name].push(...values); done = true;
        }
        return values;
      };
      const query: any = {
        values: (value: any) => { values = Array.isArray(value) ? value : [value]; return query; },
        returning: async () => save(),
        onConflictDoNothing: () => query,
        then: (resolve: any, reject: any) => Promise.resolve(save()).then(resolve, reject),
      };
      return query;
    },
    update(target: any) {
      return { set: (value: any) => ({ where: async (filter: any) => { rows[target.name].filter(filter).forEach(row => Object.assign(row, value)); } }) };
    },
  };
  const dependencies: Record<string, any> = {
    "@workspace/db": { db, ...tables },
    "drizzle-orm": conditions,
    "../migrations/ensure_push_notifications_tables": { ensurePushNotificationsTables: async () => {} },
    "../lib/openwa-client": { getOpenWaStatus: () => ({ configured: true }), sendWhatsAppText: async (...args: any[]) => { messages.push(args); return { ok: true }; } },
    "../lib/web-push-service": { getWebPushStatus: () => ({ configured: true }), sendWebPushNotification: async (...args: any[]) => { pushes.push(args); return { ok: true, httpStatus: 201 }; } },
    "../lib/email": { getBaseUrl: () => "https://hospital.example.test", emailWrapper: (value: string) => value, sendMailSafely: async (value: any) => { messages.push(value); return { ok: true }; } },
    "../lib/notification-service": { isValidEmailAddress: (value: string) => Boolean(value?.includes("@")) },
    "../lib/audit-logger": { logAuditEvent: () => {} },
  };
  const source = readFileSync(new URL("../services/push-broadcast.service.ts", import.meta.url), "utf8");
  const compiled = transformSync(source, { loader: "ts", format: "cjs", target: "es2022" }).code;
  const module = { exports: {} as any };
  vm.runInNewContext(compiled, {
    module, exports: module.exports, console,
    setImmediate: (fn: () => void) => { pending.push(fn); },
    setInterval: () => { throw new Error("Real retry timers must not start in tests"); },
    require: (name: string) => {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected real dependency: ${name}`);
      return dependencies[name];
    },
  });
  return { service: module.exports, rows, pending, pushes, messages };
}

test("broadcast audience filters deleted patients, locations and inactive devices", async () => {
  const { service, rows } = sandbox();
  rows.patientsTable.push({ id: 1, address: "Tirupati", deleteColumn: 0 }, { id: 2, address: "Hyderabad", deleteColumn: 0 }, { id: 3, address: "Tirupati", deleteColumn: 1 });
  rows.pushSubscriptionsTable.push({ id: 1, patientId: 1, isActive: true }, { id: 2, patientId: 1, isActive: false }, { id: 3, patientId: 3, isActive: true });
  const result = await service.resolveTargetPatients({ recipientType: "by_location", locations: ["tirupati"] });
  assert.equal(result.patients.length, 1);
  assert.equal(result.patients[0].id, 1);
  assert.equal(result.subscribedDeviceCount, 1);
  assert.equal((await service.resolveTargetPatients({ recipientType: "by_location", locations: [] })).patients.length, 0);
});

test("broadcast queues once for an idempotent replay and does not send during submission", async () => {
  const { service, rows, pending, pushes, messages } = sandbox();
  rows.patientsTable.push({ id: 1, name: "Test Patient", deleteColumn: 0, email: "patient@example.test", phone: "+919876543210" });
  rows.pushSubscriptionsTable.push({ id: 1, patientId: 1, isActive: true });
  const input = { senderAdmin: "Test Admin", title: "Test only", message: "No real delivery", recipientType: "all_patients", channels: ["push", "email"], idempotencyKey: "merge-test-key" };
  const first = await service.createAndQueuePushBroadcast(input);
  const second = await service.createAndQueuePushBroadcast(input);
  assert.equal(first.campaign.id, second.campaign.id);
  assert.equal(second.deduped, true);
  assert.equal(rows.pushBroadcastCampaignsTable.length, 1);
  assert.equal(rows.pushBroadcastDeliveriesTable.length, 2);
  assert.equal(pending.length, 1);
  assert.equal(pushes.length + messages.length, 0);
});

test("queued push cannot reach a device reassigned to a different patient", async () => {
  const { service, rows, pushes } = sandbox();
  rows.pushBroadcastCampaignsTable.push({ id: 1, title: "Test", message: "Private update" });
  rows.pushSubscriptionsTable.push({ id: 9, patientId: 2, isActive: true });
  rows.pushBroadcastDeliveriesTable.push({ id: 1, campaignId: 1, patientId: 1, subscriptionId: 9, channel: "push", status: "PENDING", retryCount: 0, maxRetries: 3 });
  await service.processCampaignDeliveries(1);
  assert.equal(pushes.length, 0);
  assert.equal(rows.pushBroadcastDeliveriesTable[0].status, "FAILED");
  assert.equal(rows.pushBroadcastDeliveriesTable[0].retryCount, 3);
});

test("push acceptance updates counters and WhatsApp opt-out is honored", async () => {
  const { service, rows, pushes, messages } = sandbox();
  rows.patientsTable.push({ id: 1, whatsappOptIn: false });
  rows.pushBroadcastCampaignsTable.push({ id: 1, title: "Test", message: "No real delivery" });
  rows.pushSubscriptionsTable.push({ id: 9, patientId: 1, isActive: true });
  const base = { campaignId: 1, patientId: 1, status: "PENDING", retryCount: 0, maxRetries: 3 };
  rows.pushBroadcastDeliveriesTable.push({ ...base, id: 1, subscriptionId: 9, channel: "push" }, { ...base, id: 2, channel: "whatsapp", patientPhone: "+919876543210" });
  await service.processCampaignDeliveries(1);
  assert.equal(pushes.length, 1);
  assert.equal(rows.pushBroadcastDeliveriesTable[0].status, "ACCEPTED");
  assert.equal(rows.pushBroadcastDeliveriesTable[1].status, "SKIPPED");
  assert.equal(messages.length, 0);
  assert.equal(rows.pushBroadcastCampaignsTable[0].pushSent, 1);
});
