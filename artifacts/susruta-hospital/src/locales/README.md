# Translation files

Edit the same message ID in both `en/` and `te/`. Every existing ID and message
has been retained, including legacy entries, intentional blanks and English-only
qualification text. JSON section names organize the files; they do not change IDs.

| File in each language folder | Content |
| --- | --- |
| `Home.json` | Landing navigation, hero, doctor introduction, services, achievements, Doctor Note, appointments, testimonials, contact, footer and subscription copy |
| `Common.json` | Shared labels, country names, calendar labels, pagination, feedback and retained legacy IDs |
| `Legal.json` | Terms, privacy policy and medical disclaimer |
| `Articles.json` | Standalone treatment and condition pages; read by the article build script |
| `PatientPortal/Auth.json` | Login, registration, OTP, password recovery and verification |
| `PatientPortal/Booking.json` | Booking flows, scheduling, confirmation and attached reports |
| `PatientPortal/Dashboard.json` | Portal navigation and dashboard summary |
| `PatientPortal/Appointments.json` | Appointment lists, statuses and rescheduling |
| `PatientPortal/Prescriptions.json` | Patient prescription lists and labels |
| `PatientPortal/Documents.json` | Medical upload, preview, download and document viewer |
| `PatientPortal/Profile.json` | Personal details, contact updates, security and account controls |
| `PatientPortal/Donation.json` | Donation invitation, payment form and verification summary |
| `PatientPortal/Notifications.json` | Notification bell, generated messages and browser push controls |
| `PatientPortal/VideoCall.json` | Patient/guest calls, devices, connection and permissions |

For example, `Home.json` groups `hero.slide_0` under `hero`, but components still
call `pt("hero.slide_0")`. Moving an existing ID to another section or module
does not require changing its callers. Never duplicate the ID across files.

`index.ts` registers browser resources explicitly. `catalog-node.js` reads the
same files for scripts and tests; it must not be imported by browser components.
Both readers use `catalog-utils.js`. Article resources stay out of the normal
application bundle.

`manifest.json` lists application modules and preserves the original message
enumeration order. That order matters to English/Telugu reverse lookups and
notification templates. When adding an application message, add its ID to the
end of `keyOrder` and add the same ID to both languages. Existing translations
can be edited in their JSON files without changing the manifest. Article IDs
are managed separately in `Articles.json`.

`source-keys.json` remains the unchanged, language-neutral English-text alias
map. Existing `t`, `tr`, `pt` and `patientText` calls continue to work. Preference
storage, route exclusions and explicit-English legal disclosures are unchanged;
this layout does not enable multilingual staff portals.

Validation:

```sh
npm run test:language --workspace=@workspace/susruta-hospital
npm run audit:language --workspace=@workspace/susruta-hospital
npm run typecheck --workspace=@workspace/susruta-hospital
```
