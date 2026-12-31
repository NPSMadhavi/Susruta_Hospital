import { pgTable, serial, integer, varchar, text, boolean, timestamp } from "drizzle-orm/pg-core";

export const pushSubscriptionsTable = pgTable("push_subscriptions", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  isActive: boolean("is_active").notNull().default(true),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pushBroadcastCampaignsTable = pgTable("push_broadcast_campaigns", {
  id: serial("id").primaryKey(),
  senderAdmin: varchar("sender_admin", { length: 120 }).notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  message: text("message").notNull(),
  actionUrl: varchar("action_url", { length: 500 }),
  recipientType: varchar("recipient_type", { length: 32 }).notNull(), // all_patients | selected_patients | by_location
  locationsJson: text("locations_json"),
  locationFilterJson: text("location_filter_json"),
  selectedPatientIdsJson: text("selected_patient_ids_json"),
  channelsJson: text("channels_json").notNull(),
  targetedPatientCount: integer("targeted_patient_count").notNull().default(0),
  subscribedDeviceCount: integer("subscribed_device_count").notNull().default(0),
  pushSent: integer("push_sent").notNull().default(0),
  pushFailed: integer("push_failed").notNull().default(0),
  whatsappSent: integer("whatsapp_sent").notNull().default(0),
  whatsappFailed: integer("whatsapp_failed").notNull().default(0),
  emailSent: integer("email_sent").notNull().default(0),
  emailFailed: integer("email_failed").notNull().default(0),
  status: varchar("status", { length: 32 }).notNull().default("QUEUED"), // QUEUED | PROCESSING | COMPLETED | PARTIAL_FAILURE | FAILED
  idempotencyKey: varchar("idempotency_key", { length: 160 }).unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

export const pushBroadcastDeliveriesTable = pgTable("push_broadcast_deliveries", {
  id: serial("id").primaryKey(),
  campaignId: integer("campaign_id").notNull(),
  patientId: integer("patient_id").notNull(),
  patientName: varchar("patient_name", { length: 255 }),
  patientEmail: varchar("patient_email", { length: 255 }),
  patientPhone: varchar("patient_phone", { length: 32 }),
  location: varchar("location", { length: 120 }),
  channel: varchar("channel", { length: 24 }).notNull(), // push | whatsapp | email
  subscriptionId: integer("subscription_id"),
  status: varchar("status", { length: 24 }).notNull().default("PENDING"), // PENDING | PROCESSING | ACCEPTED | SENT | FAILED | SKIPPED
  providerMessageId: varchar("provider_message_id", { length: 255 }),
  httpStatus: integer("http_status"),
  errorMessage: text("error_message"),
  retryCount: integer("retry_count").notNull().default(0),
  maxRetries: integer("max_retries").notNull().default(3),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
  idempotencyKey: varchar("idempotency_key", { length: 220 }).unique(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type PushSubscription = typeof pushSubscriptionsTable.$inferSelect;
export type PushBroadcastCampaign = typeof pushBroadcastCampaignsTable.$inferSelect;
export type PushBroadcastDelivery = typeof pushBroadcastDeliveriesTable.$inferSelect;
