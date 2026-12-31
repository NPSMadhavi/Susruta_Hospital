import test from "node:test";
import assert from "node:assert/strict";
import {
  db,
  patientsTable,
  pushBroadcastCampaignsTable,
  pushBroadcastDeliveriesTable,
  pushSubscriptionsTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { ensurePushNotificationsTables } from "../migrations/ensure_push_notifications_tables";
import {
  createAndQueuePushBroadcast,
  getAvailablePatientLocations,
  resolveTargetPatients,
} from "./push-broadcast.service";

test("push broadcast recipient filtering: all, selected, by location, duplicates, and missing tokens", async () => {
  await ensurePushNotificationsTables();
  const suffix = `test_${Date.now()}`;

  const createdPatients = await db
    .insert(patientsTable)
    .values([
      {
        name: `Test Patient A ${suffix}`,
        email: `a_${suffix}@example.com`,
        phone: `+919000000101`,
        country: "India",
        state: "Andhra Pradesh",
        city: "Tirupati",
        postalCode: "517501",
      },
      {
        name: `Test Patient B ${suffix}`,
        email: `b_${suffix}@example.com`,
        phone: `+919000000102`,
        country: "India",
        state: "Telangana",
        city: "Hyderabad",
        postalCode: "500001",
      },
      {
        name: `Test Patient C ${suffix}`,
        email: `c_${suffix}@example.com`,
        phone: `+919000000103`,
        country: "India",
        state: "Andhra Pradesh",
        city: "Vijayawada",
        postalCode: "520001",
      },
      {
        name: `Test Patient D ${suffix}`,
        email: `d_${suffix}@example.com`,
        phone: `+919000000104`,
        country: null,
        state: null,
        city: null,
      },
    ])
    .returning();

  const [pA, pB, pC, pD] = createdPatients;
  const createdIds = createdPatients.map((p) => p.id);
  const campaignIds: number[] = [];

  try {
    // Only pA and pB have active push tokens; pC has no push token
    await db.insert(pushSubscriptionsTable).values([
      {
        patientId: pA.id,
        endpoint: `https://push.example.test/${suffix}/a`,
        p256dh: "key-a",
        auth: "auth-a",
        isActive: true,
      },
      {
        patientId: pB.id,
        endpoint: `https://push.example.test/${suffix}/b`,
        p256dh: "key-b",
        auth: "auth-b",
        isActive: true,
      },
    ]);

    // 1. Selected patients with duplicate IDs -> deduplicated
    const selectedRes = await resolveTargetPatients({
      recipientType: "selected_patients",
      selectedPatientIds: [pA.id, pA.id, pC.id],
    });
    assert.equal(selectedRes.patients.length, 2);
    assert.equal(selectedRes.subscribedDeviceCount, 1);

    // 2. By Country
    const byCountry = await resolveTargetPatients({
      recipientType: "by_location",
      locationFilter: { country: "India" },
    });
    const byCountryIds = new Set(byCountry.patients.map((p) => p.id));
    assert.ok(byCountryIds.has(pA.id) && byCountryIds.has(pB.id) && byCountryIds.has(pC.id));
    assert.ok(!byCountryIds.has(pD.id));

    // 3. By Country + State
    const byState = await resolveTargetPatients({
      recipientType: "by_location",
      locationFilter: { country: "India", state: "Andhra Pradesh" },
    });
    const byStateIds = new Set(byState.patients.map((p) => p.id));
    assert.ok(byStateIds.has(pA.id) && byStateIds.has(pC.id));
    assert.ok(!byStateIds.has(pB.id));

    // 4. By Country + State + City
    const byCity = await resolveTargetPatients({
      recipientType: "by_location",
      locationFilter: { country: "India", state: "Andhra Pradesh", city: "Tirupati" },
    });
    const byCityIds = new Set(byCity.patients.map((p) => p.id));
    assert.ok(byCityIds.has(pA.id));
    assert.ok(!byCityIds.has(pC.id));

    // 5. Structured locations include saved cities
    const locs = await getAvailablePatientLocations();
    assert.ok(locs.countries.includes("India"));
    assert.ok((locs.citiesByCountryState["india|andhra pradesh"] || []).includes("Tirupati"));

    // 6. Sending push-only to patient without push token is rejected
    await assert.rejects(
      () =>
        createAndQueuePushBroadcast({
          senderAdmin: "Admin",
          title: "Test",
          message: "No token test",
          recipientType: "selected_patients",
          selectedPatientIds: [pC.id],
          channels: ["push"],
        }),
      /No subscribed devices found/,
    );

    // 7. Queuing push to [pA, pA, pC] creates exactly 1 push delivery (only pA has token, deduplicated)
    const { campaign } = await createAndQueuePushBroadcast({
      senderAdmin: "Admin",
      title: "Test Push",
      message: "Hello",
      recipientType: "selected_patients",
      selectedPatientIds: [pA.id, pA.id, pC.id],
      channels: ["push"],
    });
    campaignIds.push(campaign.id);

    const deliveries = await db
      .select()
      .from(pushBroadcastDeliveriesTable)
      .where(eq(pushBroadcastDeliveriesTable.campaignId, campaign.id));
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].patientId, pA.id);
  } finally {
    if (campaignIds.length > 0) {
      await db.delete(pushBroadcastDeliveriesTable).where(inArray(pushBroadcastDeliveriesTable.campaignId, campaignIds));
      await db.delete(pushBroadcastCampaignsTable).where(inArray(pushBroadcastCampaignsTable.id, campaignIds));
    }
    await db.delete(pushSubscriptionsTable).where(inArray(pushSubscriptionsTable.patientId, createdIds));
    await db.delete(patientsTable).where(inArray(patientsTable.id, createdIds));
  }
});
