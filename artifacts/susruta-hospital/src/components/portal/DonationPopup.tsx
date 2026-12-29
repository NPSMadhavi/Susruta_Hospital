import React, { useEffect, useId, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AlertCircle, Clock, Heart, Loader2, QrCode, Quote, X } from "lucide-react";
import { patientLocale, pt, usePatientLanguage } from "@/lib/patient-i18n";
import { patientError } from "@/lib/patient-feedback";
import { MAX_DONATION_INPUT_LENGTH, sanitizeDonationAmountInput, validateDonationAmount } from "@/lib/donation-validation";
import { isVerifiedDonation, parseDonationRecord, type DonationRecord } from "@/lib/donation-receipt";
import { useScrollLock } from "@/hooks/use-scroll-lock";
import "./DonationPopup.css";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const MAX_MESSAGE_LENGTH = 1000;

export function DonationPopup({ qrObjectPath, apptId, patientCode, onClose }: {
  qrObjectPath: string | null;
  apptId: number;
  patientCode?: string | null;
  onClose: () => void;
}) {
  usePatientLanguage();
  const [screen, setScreen] = useState<"appeal" | "donate" | "summary">("appeal");
  const [amount, setAmount] = useState("");
  const [lastSix, setLastSix] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [qrFailed, setQrFailed] = useState(false);
  const [record, setRecord] = useState<DonationRecord | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const submissionKey = useRef<string | null>(null);
  const id = useId();
  useScrollLock(true);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, [screen]);

  useEffect(() => {
    if (screen !== "summary" || !record || isVerifiedDonation(record)) return;
    const donationId = record.id;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch(`${BASE}/api/patient/donations/${donationId}`, {
          credentials: "include", cache: "no-store", signal: controller.signal,
        });
        if (response.ok) {
          const fresh = parseDonationRecord(await response.json());
          if (!controller.signal.aborted && fresh?.id === donationId) setRecord(fresh);
        }
      } catch { /* Keep the last known pending state when verification is unavailable. */ }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 10_000);
    };
    timer = setTimeout(refresh, 10_000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [screen, record?.id, record?.status]);

  const close = () => { if (!inFlight.current) onClose(); };
  const verified = record ? isVerifiedDonation(record) : false;
  const code = record?.patientCode || patientCode || null;
  const title = screen === "appeal" ? pt("donation.appeal_title")
    : screen === "donate" ? pt("portal.scan_confirm_your_donation") : pt("portal.thank_you");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (inFlight.current || record) return;
    setError("");
    const checked = validateDonationAmount(amount);
    if (!checked.valid) { setError(patientError(checked.message)); return; }
    if (!/^\d{6}$/.test(lastSix)) { setError(pt("donation.valid_transaction")); return; }
    if (message.length > MAX_MESSAGE_LENGTH) { setError(pt("donation.message_too_long")); return; }
    inFlight.current = true;
    setSubmitting(true);
    try {
      submissionKey.current ??= crypto.randomUUID();
      const response = await fetch(`${BASE}/api/patient/donations`, {
        method: "POST", credentials: "include", signal: AbortSignal.timeout(30_000),
        headers: { "Content-Type": "application/json", "Idempotency-Key": submissionKey.current },
        body: JSON.stringify({ amount: checked.normalizedAmount, lastSixDigits: lastSix,
          appointmentId: apptId || null, message: message.trim() || null }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const feedback = response.status === 401 || response.status === 403 ? pt("donation.session_expired")
          : response.status >= 500 ? pt("donation.submit_failed")
          : patientError(data?.message || pt("donation.submit_failed"));
        throw new Error(feedback);
      }
      const saved = parseDonationRecord(data);
      if (!saved) throw new Error(pt("donation.invalid_response"));
      setRecord(saved);
      setScreen("summary");
    } catch (failure) {
      setError(failure instanceof Error && failure.name === "Error" ? failure.message : pt("donation.submit_failed"));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="donation-dialog" aria-labelledby={`${id}-title`} aria-busy={submitting}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
      }}>
      <button type="button" onClick={close} disabled={submitting} aria-label={pt("booking.close")}
        className={`donation-close ${screen === "appeal" ? "donation-close-dark" : ""}`}><X size={22} aria-hidden="true" /></button>
      <motion.div key={screen} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }} className={`donation-screen donation-screen-${screen}`}>
        {screen === "appeal" && <div ref={bodyRef} className="donation-body donation-appeal">
          <div className="donation-initiative"><Heart size={13} fill="currentColor" aria-hidden="true" />{pt("donation.initiative")}</div>
          <h2 ref={headingRef} tabIndex={-1} id={`${id}-title`} className="donation-appeal-title">
            {title}<br /><span>{pt("donation.appeal_accent")}</span>
          </h2>
          <blockquote className="donation-quote">
            <Quote size={28} className="donation-quote-icon" fill="currentColor" aria-hidden="true" />
            <p>{pt("donation.quote")}<br /><strong>{pt("donation.together")}{" "}<span>{pt("donation.spread_kindness")}</span></strong></p>
          </blockquote>
          <p className="donation-difference">{pt("donation.difference")}</p>
          <p className="donation-eyebrow">{pt("donation.benefits_heading")}</p>
          <ol className="donation-benefits">{[0, 1, 2].map(index => <li key={index}>
            <span aria-hidden="true">{index + 1}</span><p>{pt(`donation.benefit_${index}`)}</p>
          </li>)}</ol>
          <p className="donation-appeal-closing">{pt("donation.appeal_closing")}{" "}<span aria-hidden="true">🙏</span></p>
          <button type="button" className="donation-primary" onClick={() => setScreen("donate")}>
            {pt("portal.yes_i_want_to_donate")}<Heart size={19} fill="currentColor" aria-hidden="true" />
          </button>
          <button type="button" className="donation-later" onClick={close}>{pt("portal.maybe_next_time")}</button>
        </div>}

        {screen === "donate" && <>
          <header className="donation-header">
            <p className="donation-step">{pt("donation.step")}</p>
            <h2 ref={headingRef} tabIndex={-1} id={`${id}-title`}>{title}</h2>
          </header>
          <div ref={bodyRef} className="donation-body donation-form-body">
            <div className="donation-qr">
              {qrObjectPath && !qrFailed ? <>
                <img src={`${BASE}/api/storage${qrObjectPath}`} alt="UPI QR" onError={() => setQrFailed(true)} />
                <p>{pt("portal.scan_with_phonepe_google_pay_paytm_or_any_upi_app")}</p>
              </> : <><span className="donation-qr-placeholder"><QrCode size={31} aria-hidden="true" /></span>
                <p>{pt("portal.qr_will_be_available_soon_ask_us_for_upi_id_directly")}</p></>}
            </div>
            <div className="donation-payment-note">
              <p>{code ? pt("donation.payment_note") : pt("donation.patient_id_unavailable")}</p>
              {code && <><bdi dir="ltr" className="donation-patient-code">{code}</bdi><p className="donation-note-help">{pt("donation.payment_note_help")}</p></>}
            </div>
            <form onSubmit={submit} noValidate>
              <fieldset disabled={submitting} className="donation-fields">
                <div><label htmlFor={`${id}-amount`}>{pt("portal.how_much_are_you_donating")}<span aria-hidden="true"> *</span></label>
                  <input id={`${id}-amount`} type="text" inputMode="decimal" required maxLength={MAX_DONATION_INPUT_LENGTH}
                    placeholder="e.g. 500" value={amount} onChange={event => { setAmount(sanitizeDonationAmountInput(event.target.value)); setError(""); }} />
                </div>
                <div><label htmlFor={`${id}-transaction`}>{pt("portal.transaction_id_last_6_digits")}<span aria-hidden="true"> *</span></label>
                  <input id={`${id}-transaction`} type="text" inputMode="numeric" required maxLength={6} placeholder="e.g. 892341"
                    aria-describedby={`${id}-transaction-help`} value={lastSix} onChange={event => { setLastSix(event.target.value.replace(/\D/g, "")); setError(""); }} />
                  <p id={`${id}-transaction-help`} className="donation-field-help">{pt("donation.transaction_help")}</p>
                </div>
                <div><label htmlFor={`${id}-message`}>{pt("donation.message_label")}</label>
                  <textarea id={`${id}-message`} rows={1} maxLength={MAX_MESSAGE_LENGTH} placeholder={pt("donation.message_placeholder")}
                    value={message} onChange={event => setMessage(event.target.value)} />
                </div>
              </fieldset>
              {error && <div role="alert" className="donation-error"><AlertCircle size={17} aria-hidden="true" /><span>{error}</span></div>}
              <button type="submit" className="donation-primary" disabled={submitting}>
                {submitting ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : null}
                {submitting ? pt("portal.recording_donation") : pt("donation.have_donated")}
                {!submitting && <Heart size={19} fill="currentColor" aria-hidden="true" />}
              </button>
            </form>
          </div>
        </>}

        {screen === "summary" && record && <>
          <header className="donation-header donation-thanks-header">
            <span className="donation-heart"><Heart size={23} fill="currentColor" aria-hidden="true" /></span>
            <h2 ref={headingRef} tabIndex={-1} id={`${id}-title`}>{title}</h2>
          </header>
          <div ref={bodyRef} className="donation-body donation-summary-body">
            <p className="donation-thanks-subtitle">{pt("donation.thanks_subtitle")}</p>
            {verified ? <p role="status" className="sr-only">{pt("donation.verified_help")}</p> :
              <div role="status" className="donation-verification">
                <Clock size={18} aria-hidden="true" /><p>{pt("donation.pending_help")}</p>
              </div>}
            <section className="donation-summary-card" aria-label={pt("donation.summary")}>
              <div className="donation-summary-heading"><h3>{pt("donation.summary")}</h3>
                <span className="donation-status-badge">{verified ? pt("donation.receipt") : pt("donation.pending")}</span>
              </div>
              <dl>
                <div><dt>{pt("donation.patient_id")}</dt><dd><bdi dir="ltr" className="donation-id-tag">{code || "—"}</bdi></dd></div>
                <div className="donation-amount-row"><dt>{pt("donation.amount")}</dt><dd><bdi dir="ltr">{new Intl.NumberFormat(patientLocale(), {
                  style: "currency", currency: "INR", minimumFractionDigits: Number(record.amount) % 1 ? 2 : 0, maximumFractionDigits: 2,
                }).format(Number(record.amount))}</bdi></dd></div>
                <div><dt>{pt("donation.transaction")}</dt><dd><bdi dir="ltr">•••• {record.lastSixDigits}</bdi></dd></div>
                <div><dt>{pt("donation.date")}</dt><dd>{record.createdAt ? new Intl.DateTimeFormat(patientLocale(), {
                  day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata",
                }).format(new Date(record.createdAt)) : "—"}</dd></div>
              </dl>
            </section>
            {record.message && <section className="donation-summary-card donation-message" aria-label={pt("donation.message_label")}>
              <h3>{pt("donation.message_label")}</h3><p>{record.message}</p>
            </section>}
            <p className="donation-closing">{pt("donation.summary_closing")}</p>
            <button type="button" className="donation-primary" onClick={close}>{pt("booking.close")}</button>
          </div>
        </>}
      </motion.div>
    </dialog>
  );
}
