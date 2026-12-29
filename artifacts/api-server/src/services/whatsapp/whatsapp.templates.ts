import type { WhatsAppEventCategory, WhatsAppEventType } from "./whatsapp.types";

export function getCategoryForEvent(event: WhatsAppEventType): WhatsAppEventCategory {
  switch (event) {
    case "LOGIN_OTP":
      return "otp";
    case "APPOINTMENT_REMINDER_24H":
    case "APPOINTMENT_REMINDER_2H":
    case "FOLLOWUP_REMINDER":
      return "reminders";
    case "PAYMENT_SUCCESS":
    case "PAYMENT_FAILED":
    case "PAYMENT_PENDING":
    case "REFUND_INITIATED":
    case "REFUND_COMPLETED":
      return "payments";
    case "CONSULTATION_COMPLETED":
    case "PRESCRIPTION_GENERATED":
    case "PRESCRIPTION_AVAILABLE":
    case "FOLLOWUP_RECOMMENDED":
      return "consultations";
    case "TEST_CONNECTION":
      return "test";
    default:
      return "appointments";
  }
}

function formatDateNice(dateStr?: string | null): string {
  if (!dateStr) return "";
  try {
    const d = new Date(`${dateStr}T00:00:00+05:30`);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function formatScheduleLine(data: Record<string, any>): string {
  const datePart = formatDateNice(data.date);
  const isTokenBased = data.schedulingType === "TOKEN_BASED";
  if (isTokenBased) {
    const session = data.sessionName ? `${String(data.sessionName).toUpperCase()} Session` : "Session";
    const tokenPart = data.tokenNumber ? ` · Token #${data.tokenNumber}` : "";
    return `${datePart} (${session}${tokenPart})`;
  }
  const timePart = data.timeSlot || data.startTime || "";
  return timePart ? `${datePart} at ${timePart}` : datePart;
}

export function buildWhatsAppMessage(
  event: WhatsAppEventType,
  data: Record<string, any> = {},
): { text: string; preview: string } {
  const name = data.patientName ? String(data.patientName).trim() : "Patient";
  const apptKind = data.appointmentType === "online" ? "Online Consultation" : "Clinic Appointment";
  const schedule = formatScheduleLine(data);

  switch (event) {
    case "LOGIN_OTP": {
      const otp = String(data.otp || "");
      return {
        text: `Your Susruta Hospital Patient Portal verification code is ${otp}. Valid for 5 minutes. Do not share this code with anyone.`,
        preview: "Patient Portal Login OTP (redacted)",
      };
    }

    case "APPOINTMENT_BOOKED": {
      const text = `Namaste ${name}, your ${apptKind} at Susruta Hospital has been booked for ${schedule}.${data.tokenNumber ? ` Token: #${data.tokenNumber}.` : ""} View details in the Patient Portal.`;
      return { text, preview: text };
    }

    case "APPOINTMENT_CONFIRMED": {
      const text = `Namaste ${name}, your ${apptKind} at Susruta Hospital on ${schedule} is confirmed.${data.tokenNumber ? ` Assigned Token: #${data.tokenNumber}.` : ""}`;
      return { text, preview: text };
    }

    case "TOKEN_ASSIGNED": {
      const session = data.sessionName ? `${String(data.sessionName).toUpperCase()} Session` : "Clinic Session";
      const token = data.tokenNumber ? `#${data.tokenNumber}` : "Assigned";
      const text = `Namaste ${name}, your token for Susruta Hospital (${formatDateNice(data.date)}, ${session}) is ${token}. Please arrive during your session window.`;
      return { text, preview: text };
    }

    case "APPOINTMENT_RESCHEDULED": {
      const prevSchedule = formatScheduleLine({
        date: data.previousDate,
        timeSlot: data.previousTimeSlot,
        sessionName: data.previousSessionName,
        tokenNumber: data.previousTokenNumber,
        schedulingType: data.schedulingType,
      });
      const text = `Namaste ${name}, your ${apptKind} at Susruta Hospital has been rescheduled.${prevSchedule ? ` Previous: ${prevSchedule}.` : ""} Updated: ${schedule}.`;
      return { text, preview: text };
    }

    case "APPOINTMENT_CANCELLED": {
      const reason = data.reason ? ` Reason: ${data.reason}.` : "";
      const text = `Namaste ${name}, your ${apptKind} at Susruta Hospital scheduled for ${schedule} has been cancelled.${reason} You can book a new visit anytime via the Patient Portal.`;
      return { text, preview: text };
    }

    case "APPOINTMENT_REMINDER_24H": {
      const text = `Reminder: Namaste ${name}, you have a ${apptKind} at Susruta Hospital tomorrow (${schedule}).`;
      return { text, preview: text };
    }

    case "APPOINTMENT_REMINDER_2H": {
      const text = `Reminder: Namaste ${name}, your ${apptKind} at Susruta Hospital is in 2 hours (${schedule}).`;
      return { text, preview: text };
    }

    case "PAYMENT_SUCCESS": {
      const amount = data.amount ? ` of ₹${data.amount}` : "";
      const text = `Namaste ${name}, we have received your payment${amount} for your Susruta Hospital ${apptKind}${schedule ? ` (${schedule})` : ""}. Thank you.`;
      return { text, preview: text };
    }

    case "PAYMENT_FAILED": {
      const reason = data.reason ? ` (${data.reason})` : "";
      const text = `Namaste ${name}, your payment verification for Susruta Hospital ${apptKind} could not be completed${reason}. Please check the Patient Portal or contact the clinic.`;
      return { text, preview: text };
    }

    case "PAYMENT_PENDING": {
      const text = `Namaste ${name}, your payment for Susruta Hospital ${apptKind} is currently pending verification. We will notify you once confirmed.`;
      return { text, preview: text };
    }

    case "REFUND_INITIATED": {
      const amount = data.amount ? ` of ₹${data.amount}` : "";
      const text = `Namaste ${name}, a refund${amount} for your Susruta Hospital ${apptKind} has been initiated.`;
      return { text, preview: text };
    }

    case "REFUND_COMPLETED": {
      const amount = data.amount ? ` of ₹${data.amount}` : "";
      const text = `Namaste ${name}, your refund${amount} from Susruta Hospital has been completed.`;
      return { text, preview: text };
    }

    case "CONSULTATION_COMPLETED": {
      const text = `Namaste ${name}, your consultation at Susruta Hospital is complete. Summary and records are available in your Patient Portal.`;
      return { text, preview: text };
    }

    case "PRESCRIPTION_GENERATED":
    case "PRESCRIPTION_AVAILABLE": {
      const text = `Namaste ${name}, your digital prescription from Susruta Hospital is now available. Please sign in to the Patient Portal to view or download it.`;
      return { text, preview: text };
    }

    case "FOLLOWUP_RECOMMENDED": {
      const dateText = data.followupDate ? ` on ${formatDateNice(data.followupDate)}` : "";
      const text = `Namaste ${name}, Dr. P. Murali Krishna has recommended a follow-up visit${dateText}. Please check your Patient Portal to confirm.`;
      return { text, preview: text };
    }

    case "FOLLOWUP_REMINDER": {
      const dateText = data.followupDate ? ` on ${formatDateNice(data.followupDate)}` : "";
      const text = `Reminder: Namaste ${name}, your recommended follow-up visit at Susruta Hospital is upcoming${dateText}. Please confirm in the Patient Portal.`;
      return { text, preview: text };
    }

    case "TEST_CONNECTION": {
      const text = String(data.message || "Susruta Hospital WhatsApp integration test");
      return { text, preview: text };
    }
  }
}
