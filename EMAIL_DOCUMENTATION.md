# Susruta Hospital Email System Documentation

All email logic is organized under `artifacts/api-server/src/emails/` with a central registry (`email-registry.ts`), shared SMTP/branding config (`email-config.ts`), centralized sending service (`email-service.ts`), TypeScript types (`email-types.ts`), and purpose-grouped templates (`templates/`).

## Active Email Templates

| Email Template | Purpose | Trigger | Recipient |
|---|---|---|---|
| Offline Booking Confirmation | Confirms offline consultation booking details | Successful offline booking | Patient |
| Online Booking Confirmation | Confirms online video consultation booking details | Successful online booking | Patient |
| Offline / Proposal Rescheduling | Sends proposed reschedule options to choose from | Admin proposes reschedule options | Patient |
| Online Rescheduling Confirmation | Confirms newly selected online consultation date & time | Online appointment rescheduled | Patient |
| Appointment Lifecycle Event | Notifies of confirmation, cancellation, rejection, or reschedule | Appointment status updated | Patient |
| Document / Prescription Available | Notifies when a prescription or document is uploaded | Prescription or document uploaded | Patient |
| Appointment Reminder (48h / 24h / 2h) | Sends pre-consultation reminders | Automated reminder scheduler | Patient |
| Online "You're Next!" Notification | Alerts patient that their online consultation is next | Admin clicks Next Notify / Re-Notify | Patient |
| Slot Availability Broadcast | Announces newly opened or updated consultation slots | Admin updates slot availability | All patients |
| Schedule & Blocked Date Updates | Notifies of blocked dates/sessions or timing changes | Admin blocks date/session or updates timings | Registered / Affected patients |
| Payment Confirmation / Status | Confirms payment success, failure, or refund | Consultation payment updated | Patient |
| Donation Thank-You & Receipt | Sends gratitude and receipt for verified donations | Donation verified | Donor |
| Patient Verification / Magic Link | Sends email verification or login link | Registration, login, or reminder | Patient |
| Patient Password Reset | Sends secure password reset link | Forgot password or admin reset | Patient |
| Profile Email / Phone OTP | Sends 6-digit OTP for profile contact changes | Patient updates email or phone | Patient |
| Email Change Security Alert | Alerts patient that their email address changed | Email change completed | Patient |
| Account Deletion Confirmation | Confirms account deletion completion | Account deletion processed | Patient |
| Subscriber Confirmation | Welcomes new newsletter subscriber | User subscribes | Subscriber |
| Subscriber Newsletter Broadcast | Delivers admin-authored newsletter updates | Admin sends broadcast | Subscribers |
