# Susruta English and Telugu implementation

Latest typography update: [larger Telugu hero headings and seven-viewport verification](HERO-TYPOGRAPHY.md). Earlier sizes and regression counts below document the preceding implementation baseline.

The public website and patient-facing React routes use one persistent language preference. A single globe/dropdown control appears only in the landing navbar at desktop and mobile widths. English is the first-visit default. The changes have not been deployed.

Latest follow-ups: [UI refinements](UI-REFINEMENTS.md) and [language dropdown scroll stability fix](SCROLL-STABILITY-FIX.md).

## Architecture

- The existing React/Vite/Zustand architecture is retained. No runtime translation service or translation widget is used.
- `src/store/use-language.ts` initializes synchronously from `susruta_language`, persists changes, tolerates unavailable storage, and receives cross-tab storage updates. No patient information is added to storage by this implementation.
- `PatientLanguageProvider` manages the patient-route boundary and HTML language/font attributes. Admin, In-House Admin, Doctor, Pharmacy, and Queue Display routes remain English independently of the saved patient preference.
- Separate `locales/en.json` and `locales/te.json` contain 1318 matching resource keys, organized into public, auth, portal, booking, profile, document, notification, legal and common modules. English is the fallback. Unknown keys do not leak into the interface.
- `patient-i18n.ts` supplies reactive label translation, interpolation, locale/date/time/amount formatting, and approved public-content selection. ISO values used in requests and IST calculations remain unchanged.
- Known API feedback codes and exact application notification templates are localized at the display boundary. Notification date/time captures are localized; record objects, document names and clinical text remain intact.
- Existing public `contentTe` testimonial versions are supported. Optional `clinicAddressTe` and `workingHoursTe` public values are consumed when supplied; otherwise the supplied English content is retained.
- Noto Sans Telugu is hosted locally with its SIL Open Font License. English typography is retained. Telugu-only spacing and wrapping cover long labels, navbar, sidebar, cards and dialogs.
- The 12 existing standalone treatment/condition HTML pages have prepared Telugu copies in `public/te/`. Their 780 additional matching article keys live in `locales/articles/en.json` and `te.json`. A read-only head adapter follows the same preference before showing content, without another switcher. The build generates these copies locally and rejects missing visible-text translations. English source pages retain their content and links and only gain the preference adapter.

## Coverage

| Module | Implemented display coverage |
| --- | --- |
| Landing website | Navigation, rotating hero, doctor biography/qualifications/experience, statistics, services, why Susruta, awards, testimonials interface, gallery labels, contact/hours, booking calls to action, subscription and footer |
| Authentication | Login, registration, country/gender choices, password guidance and visibility labels, forgot/reset password, email-verification states, app validation and feedback |
| Patient dashboard | Desktop/mobile navigation, patient-ID label, counts, upcoming/history views, empty states, pagination and status display; the confirmed display label now corresponds to its unchanged code |
| Appointments | Existing online/offline time/token interfaces, date/week/month labels, slots, tokens, confirmation/success states, rescheduling/proposal labels, queue/call prompts and status labels |
| Prescriptions/documents | Search, headings, preview/download controls, uploads/camera prompts, document viewer navigation and errors, deletion confirmation and empty states; document and prescription contents remain unchanged |
| Profile | Personal/account labels, edit dialogs, photo upload/removal, email/phone OTP messages, account deactivation/deletion/export notices and validation |
| Notifications | Bell/list/filter/actions, known generated event templates, next-consultation and doctor-ready popups, relative timestamps and IST display |
| Donation | Appeal, amount/transaction fields, UPI instructions, validation and result states; payment/donation requests retain their original values |
| Consultation UI | Patient/guest video waiting, connection/error states, controls, caregiver links and document-sharing labels; actual calls were not placed |
| Legal and recovery pages | Terms, Privacy Policy, Medical Data Disclaimer, not-found, loading and shared error states |
| Standalone information pages | Treatments index, Abhyanga, Basti, Nasya, Panchakarma, Shirodhara; conditions index, arthritis, back pain, diabetes, digestive disorders and skin disorders |

## Verification

| Check | Result |
| --- | --- |
| Safe frontend/contact unit tests | 44 passed |
| Final Playwright suite | 24 passed; synthetic records and intercepted API traffic only |
| Responsive checks | 320, 390, 768, 1024, 1280, 1440 and 1906 px; Telugu hero separation and page overflow assertions |
| Language lifecycle | Fresh English, immediate Telugu, login/registration, deep links, refresh, all portal modules, cross-tab updates, logout and return to English |
| Functional browser checks | Registration and password recovery/reset payloads; email-verification gate; offline/online booking; rescheduling; prescription preview/download with unchanged export filename; document upload, preview, download and removal; profile-name update; notifications; donation; all 12 static article pairs |
| Key/reference/placeholder audit | Passed for both catalogs and literal application references |
| Remaining hardcoded patient UI literal audit | No findings; language names, branding, addresses, technical units and supplied data are deliberately exempt |
| Full workspace TypeScript checks | Passed |
| Production frontend build | Passed; output in `artifacts/susruta-hospital/dist/public` |
| Excluded portal/backend/database source changes | None in portal-specific, API-server or database files; shared display helpers are route-guarded |
| Deployment | Not performed |

The Vite build still reports a tooltip sourcemap-location warning and large-chunk warnings. Neither stops the build. No lint script/config was configured in the repository; TypeScript checks and the localization audit were used instead. Live SMTP/OTP, WebRTC calls and real UPI reconciliation were not exercised. The existing patient interface does not expose an appointment-cancellation action; no new cancellation behavior was introduced. Cancellation status text is localized, but cancellation itself was not browser-tested. Prescription export dates and filenames retain their original English format; only their surrounding interface is localized.

### Reproduce safely

Run from the repository root after `npm ci`:

`npm run test:language --workspace=@workspace/susruta-hospital`

`npm run audit:language --workspace=@workspace/susruta-hospital`

`npm run typecheck`

`npm run build --workspace=@workspace/susruta-hospital`

`npm run test:e2e --workspace=@workspace/susruta-hospital`

The browser configuration uses installed Microsoft Edge on this Windows workspace and starts/reuses a local frontend on port 5174. All browser-test API requests are mocked. Run builds and browser checks sequentially. Do not run the broad existing backend test glob against a database containing records you need to retain.

## Database test incident and remaining release limitation

An initial broad existing backend test command loaded the workspace's configured local database. It ran tests that insert/delete fixtures and temporarily update settings. I should have inspected that suite before running it. Its cleanup hooks attempt restoration, but some cleanup deletes by date or phone, rather than using a dedicated isolated database transaction. I cannot certify that pre-existing records/settings were unaffected.

That run reported 230 passing and 3 failed test entries, including the backend token-sequence assertion (expected 2, received 1) and a translation-reference check. The translation check was fixed and passes in the final 44-test run. The backend token case was not changed or rerun, because it writes to the configured database and is outside the permitted business-logic changes.

Read-only inspection confirmed two rows matching that failed test's fixtures in the local `appointments` table: IDs **207** and **208**, date **2028-11-21**, created **2026-12-24 10:27:54 UTC**. No further database writes were made after identifying the incident. These rows have not been removed, respecting the request's prohibition on deleting database records. Approval is needed to remove only these verified test fixtures. The configured database's backup/audit history and settings should also be reviewed before release sign-off.

## Deliberate English/data fallbacks

Patient names, entered information, emails, phone numbers, IDs, clinical terminology inside records, prescriptions, doctor notes, filenames and uploaded document contents are not translated. Public testimonials without an explicit Telugu version remain as supplied. Unrecognized/custom notification text and unknown API messages retain their supplied English text. No patient information is sent to a translation provider.

## Screenshots

All portal screenshots use synthetic test data. Browser fixtures block external resources, so existing Google-hosted English fonts can fall back in these captures; their production CSS is unchanged. The Telugu font is loaded locally.

| View | English | Telugu |
| --- | --- | --- |
| Landing, desktop | [English](screenshots/landing-en-desktop.png) | [తెలుగు](screenshots/landing-te-desktop.png) |
| Patient portal, desktop | [English](screenshots/portal-en-desktop.png) | [తెలుగు](screenshots/portal-te-desktop.png) |

[Mobile landing](screenshots/landing-te-mobile.png) · [Mobile portal](screenshots/portal-te-mobile.png) · [Tablet portal](screenshots/portal-te-tablet.png) · [Mobile booking](screenshots/booking-te-mobile.png) · [Mobile public article](screenshots/article-te-mobile.png)

## Modified files

- `.gitignore`
- `artifacts/susruta-hospital/package.json`
- `artifacts/susruta-hospital/public/conditions/arthritis/index.html`
- `artifacts/susruta-hospital/public/conditions/back-pain/index.html`
- `artifacts/susruta-hospital/public/conditions/diabetes/index.html`
- `artifacts/susruta-hospital/public/conditions/digestive-disorders/index.html`
- `artifacts/susruta-hospital/public/conditions/index.html`
- `artifacts/susruta-hospital/public/conditions/skin-disorders/index.html`
- `artifacts/susruta-hospital/public/treatments/abhyanga/index.html`
- `artifacts/susruta-hospital/public/treatments/basti/index.html`
- `artifacts/susruta-hospital/public/treatments/index.html`
- `artifacts/susruta-hospital/public/treatments/nasya/index.html`
- `artifacts/susruta-hospital/public/treatments/panchakarma/index.html`
- `artifacts/susruta-hospital/public/treatments/shirodhara/index.html`
- `artifacts/susruta-hospital/src/App.tsx`
- `artifacts/susruta-hospital/src/components/BookingLoginModal.tsx`
- `artifacts/susruta-hospital/src/components/ConfirmDeleteDialog.tsx`
- `artifacts/susruta-hospital/src/components/EmailVerificationGate.tsx`
- `artifacts/susruta-hospital/src/components/ErrorBoundary.tsx`
- `artifacts/susruta-hospital/src/components/MathCaptcha.tsx`
- `artifacts/susruta-hospital/src/components/MedicalDocumentUploader.tsx`
- `artifacts/susruta-hospital/src/components/ProfileImageLightbox.tsx`
- `artifacts/susruta-hospital/src/components/RescheduleCalendar.tsx`
- `artifacts/susruta-hospital/src/components/SubscribePopup.tsx`
- `artifacts/susruta-hospital/src/components/VideoCall.tsx`
- `artifacts/susruta-hospital/src/components/document-viewer/DocumentComparisonView.tsx`
- `artifacts/susruta-hospital/src/components/document-viewer/DocumentPreviewPane.tsx`
- `artifacts/susruta-hospital/src/components/document-viewer/DocumentThumbnailStrip.tsx`
- `artifacts/susruta-hospital/src/components/document-viewer/DocumentViewer.tsx`
- `artifacts/susruta-hospital/src/components/document-viewer/PdfPageCanvas.tsx`
- `artifacts/susruta-hospital/src/components/layout/PublicLayout.tsx`
- `artifacts/susruta-hospital/src/components/portal/NotificationBell.tsx`
- `artifacts/susruta-hospital/src/components/portal/PatientProfile.tsx`
- `artifacts/susruta-hospital/src/components/portal/RescheduleModal.tsx`
- `artifacts/susruta-hospital/src/components/ui/dialog.tsx`
- `artifacts/susruta-hospital/src/components/ui/sheet.tsx`
- `artifacts/susruta-hospital/src/components/ui/toaster.tsx`
- `artifacts/susruta-hospital/src/context/ActiveCallContext.tsx`
- `artifacts/susruta-hospital/src/index.css`
- `artifacts/susruta-hospital/src/lib/i18n.ts`
- `artifacts/susruta-hospital/src/lib/ist.ts`
- `artifacts/susruta-hospital/src/lib/recaptcha.tsx`
- `artifacts/susruta-hospital/src/pages/appointments.tsx`
- `artifacts/susruta-hospital/src/pages/contact.tsx`
- `artifacts/susruta-hospital/src/pages/guest-call.tsx`
- `artifacts/susruta-hospital/src/pages/home.tsx`
- `artifacts/susruta-hospital/src/pages/medical-disclaimer.tsx`
- `artifacts/susruta-hospital/src/pages/not-found.tsx`
- `artifacts/susruta-hospital/src/pages/portal/BookingWizard.tsx`
- `artifacts/susruta-hospital/src/pages/portal/book.tsx`
- `artifacts/susruta-hospital/src/pages/portal/dashboard.tsx`
- `artifacts/susruta-hospital/src/pages/portal/login.tsx`
- `artifacts/susruta-hospital/src/pages/portal/offline-upload.tsx`
- `artifacts/susruta-hospital/src/pages/portal/online-book.tsx`
- `artifacts/susruta-hospital/src/pages/privacy-policy.tsx`
- `artifacts/susruta-hospital/src/pages/terms.tsx`
- `artifacts/susruta-hospital/src/store/use-language.ts`
- `package-lock.json`

## Added files

- `artifacts/susruta-hospital/playwright.config.ts`
- `artifacts/susruta-hospital/public/article-language.js`
- `artifacts/susruta-hospital/public/fonts/NotoSansTelugu.ttf`
- `artifacts/susruta-hospital/public/fonts/OFL-NotoSansTelugu.txt`
- `artifacts/susruta-hospital/public/te/conditions/arthritis/index.html`
- `artifacts/susruta-hospital/public/te/conditions/back-pain/index.html`
- `artifacts/susruta-hospital/public/te/conditions/diabetes/index.html`
- `artifacts/susruta-hospital/public/te/conditions/digestive-disorders/index.html`
- `artifacts/susruta-hospital/public/te/conditions/index.html`
- `artifacts/susruta-hospital/public/te/conditions/skin-disorders/index.html`
- `artifacts/susruta-hospital/public/te/treatments/abhyanga/index.html`
- `artifacts/susruta-hospital/public/te/treatments/basti/index.html`
- `artifacts/susruta-hospital/public/te/treatments/index.html`
- `artifacts/susruta-hospital/public/te/treatments/nasya/index.html`
- `artifacts/susruta-hospital/public/te/treatments/panchakarma/index.html`
- `artifacts/susruta-hospital/public/te/treatments/shirodhara/index.html`
- `artifacts/susruta-hospital/src/components/LanguageSwitcher.tsx`
- `artifacts/susruta-hospital/src/components/LocalizedText.tsx`
- `artifacts/susruta-hospital/src/components/PatientLanguageProvider.tsx`
- `artifacts/susruta-hospital/src/components/portal/PatientPagination.tsx`
- `artifacts/susruta-hospital/src/lib/language-preference.test.ts`
- `artifacts/susruta-hospital/src/lib/language-preference.ts`
- `artifacts/susruta-hospital/src/lib/patient-feedback.ts`
- `artifacts/susruta-hospital/src/lib/patient-i18n.test.ts`
- `artifacts/susruta-hospital/src/lib/patient-i18n.ts`
- `artifacts/susruta-hospital/src/lib/patient-notifications.ts`
- `artifacts/susruta-hospital/src/locales/articles/en.json`
- `artifacts/susruta-hospital/src/locales/articles/te.json`
- `artifacts/susruta-hospital/src/locales/en.json`
- `artifacts/susruta-hospital/src/locales/source-keys.json`
- `artifacts/susruta-hospital/src/locales/te.json`
- `artifacts/susruta-hospital/tests/language.spec.ts`
- `docs/multilingual/IMPLEMENTATION.md`
- `docs/multilingual/SCROLL-STABILITY-FIX.md`
- `docs/multilingual/UI-REFINEMENTS.md`
- `docs/multilingual/screenshots/article-te-mobile.png`
- `docs/multilingual/screenshots/booking-te-mobile.png`
- `docs/multilingual/screenshots/landing-en-desktop.png`
- `docs/multilingual/screenshots/landing-te-desktop.png`
- `docs/multilingual/screenshots/landing-te-mobile.png`
- `docs/multilingual/screenshots/portal-en-desktop.png`
- `docs/multilingual/screenshots/portal-te-desktop.png`
- `docs/multilingual/screenshots/portal-te-mobile.png`
- `docs/multilingual/screenshots/portal-te-tablet.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-0-1440.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-1-1024.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-1-1440.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-1-390.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-1-768.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-2-1440.png`
- `docs/multilingual/screenshots/refinements/hero-te-slide-3-1440.png`
- `docs/multilingual/screenshots/refinements/language-menu-en-desktop.png`
- `docs/multilingual/screenshots/refinements/language-menu-te-1440.png`
- `docs/multilingual/screenshots/refinements/language-menu-te-390.png`
- `docs/multilingual/screenshots/refinements/language-menu-te-768.png`
- `docs/multilingual/screenshots/scroll-fix/language-menu-stable-en-desktop.png`
- `docs/multilingual/screenshots/scroll-fix/language-menu-stable-en-mobile.png`
- `docs/multilingual/screenshots/scroll-fix/language-menu-stable-en-tablet.png`
- `docs/multilingual/screenshots/scroll-fix/language-menu-stable-te-desktop.png`
- `docs/multilingual/screenshots/scroll-fix/language-menu-stable-te-mobile.png`
- `docs/multilingual/screenshots/scroll-fix/language-menu-stable-te-tablet.png`
- `docs/multilingual/scroll-layout-metrics.json`
- `docs/multilingual/verification.json`
- `scripts/audit-patient-language.cjs`
- `scripts/generate-public-articles.mjs`
