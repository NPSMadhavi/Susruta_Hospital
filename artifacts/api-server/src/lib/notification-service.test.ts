import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isValidEmailAddress, NOTIFICATION_EVENT_TYPES, resolvePushTargetUrl } from "./notification-service";
import {
  sendAffectedBlockedDateEmail,
  sendAffectedTimingUpdatedEmail,
  sendAppointmentEventEmail,
  sendDocumentOrPrescriptionEmail,
  sendGeneralBlockedDatesEmail,
  sendGeneralSessionBlockedEmail,
  sendGeneralTimingUpdatedEmail,
  sendPaymentEventEmail,
} from "./email";

describe("Centralized Notification & Email System Unit Tests", () => {
  it("defines all required notification event types", () => {
    const expected = [
      "APPOINTMENT_BOOKED",
      "APPOINTMENT_CONFIRMED",
      "APPOINTMENT_CANCELLED",
      "APPOINTMENT_REJECTED",
      "APPOINTMENT_RESCHEDULED",
      "PAYMENT_SUCCESS",
      "PAYMENT_FAILED",
      "APPOINTMENT_DATE_BLOCKED",
      "APPOINTMENT_SESSION_BLOCKED",
      "CONSULTATION_TIMING_UPDATED",
      "PRESCRIPTION_UPLOADED",
      "CONSULTATION_DOCUMENTS_AVAILABLE",
      "APPOINTMENT_REMINDER",
    ];
    for (const key of expected) {
      assert.equal(NOTIFICATION_EVENT_TYPES[key as keyof typeof NOTIFICATION_EVENT_TYPES], key);
    }
  });

  it("validates email addresses gracefully", () => {
    assert.equal(isValidEmailAddress("patient@example.com"), true);
    assert.equal(isValidEmailAddress("  patient@example.com  "), true);
    assert.equal(isValidEmailAddress(""), false);
    assert.equal(isValidEmailAddress(null), false);
    assert.equal(isValidEmailAddress(undefined), false);
    assert.equal(isValidEmailAddress("invalid-email"), false);
  });

  it("handles email templates safely without throwing when SMTP is unconfigured", async () => {
    const r1 = await sendGeneralBlockedDatesEmail({
      to: "patient@example.com",
      dates: ["2026-12-22", "2026-12-23"],
      reason: "Schedule update",
    });
    assert.ok(r1.subject.includes("Important Update"));
    assert.ok(r1.subject.includes("22 December 2026"));
    assert.ok(r1.subject.includes("23 December 2026"));

    const r2 = await sendAffectedBlockedDateEmail({
      to: "patient@example.com",
      date: "2026-12-22",
      timeSlot: "10 AM – 1:30 PM",
      consultationType: "offline",
    });
    assert.equal(r2.subject, "Action Required – Please Reschedule Your Appointment");

    const r3 = await sendGeneralTimingUpdatedEmail({
      to: "patient@example.com",
      date: "2026-12-22",
      previousTiming: "Morning 10:00 AM – 01:30 PM",
      newTiming: "Morning 11:00 AM – 02:00 PM",
    });
    assert.equal(r3.subject, "Susruta Hospital – Consultation Timing Updated");

    const r4 = await sendAffectedTimingUpdatedEmail({
      to: "patient@example.com",
      date: "2026-12-22",
      originalSession: "Morning",
      originalTimeSlot: "10:00 AM – 01:30 PM",
      updatedTiming: "11:00 AM – 02:00 PM",
      reason: "Timing updated",
    });
    assert.ok(r4.subject.includes("Action Required"));

    const r5 = await sendGeneralSessionBlockedEmail({
      to: "patient@example.com",
      date: "2026-12-22",
      sessionName: "Evening",
      blockedTiming: "06:00 PM – 10:00 PM",
    });
    assert.ok(r5.subject.includes("Evening Session Blocked"));

    const r6 = await sendAppointmentEventEmail({
      to: "patient@example.com",
      patientName: "Ravi",
      eventType: "APPOINTMENT_RESCHEDULED",
      consultationType: "online",
      date: "2026-12-25",
      timeSlot: "10:00 AM – 10:15 AM",
      statusLabel: "Rescheduled",
      previousDate: "2026-12-22",
      previousTimeSlot: "09:00 AM – 09:15 AM",
    });
    assert.ok(r6.subject.includes("Appointment Rescheduled"));

    const r7 = await sendPaymentEventEmail({
      to: "patient@example.com",
      patientName: "Ravi",
      eventType: "PAYMENT_SUCCESS",
      date: "2026-12-25",
      timeSlot: "10:00 AM – 01:30 PM",
      paymentMode: "UPI",
    });
    assert.ok(r7.subject.includes("Payment Confirmed"));

    const r8 = await sendDocumentOrPrescriptionEmail({
      to: "patient@example.com",
      patientName: "Ravi",
      eventType: "PRESCRIPTION_UPLOADED",
      date: "2026-12-25",
      consultationType: "online",
    });
    assert.ok(r8.subject.includes("New Prescription Available"));
  });

  it("resolves push notification click target URLs by category", () => {
    assert.equal(
      resolvePushTargetUrl({
        id: 10,
        navTarget: "appointments",
        relatedEntity: "appointment",
        notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CONFIRMED,
      }),
      "/portal/dashboard?tab=appointments&notificationId=10"
    );

    assert.equal(
      resolvePushTargetUrl({
        id: 11,
        navTarget: "reschedule:online:42",
        relatedEntity: "appointment",
        notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_DATE_BLOCKED,
      }),
      "/portal/dashboard?tab=appointments&reschedule=reschedule%3Aonline%3A42&notificationId=11"
    );

    assert.equal(
      resolvePushTargetUrl({
        id: 12,
        navTarget: "prescriptions",
        relatedEntity: "prescription",
        notificationType: NOTIFICATION_EVENT_TYPES.PRESCRIPTION_UPLOADED,
      }),
      "/portal/dashboard?tab=prescriptions&notificationId=12"
    );

    assert.equal(
      resolvePushTargetUrl({
        id: 13,
        navTarget: null,
        relatedEntity: "announcement",
        notificationType: "HOSPITAL_ANNOUNCEMENT",
      }),
      "/portal/dashboard?tab=dashboard&notificationId=13"
    );
  });
});
