import { assembleCatalog } from "./catalog-utils.js";
import manifest from "./manifest.json";

import enHome from "./en/Home.json";
import enCommon from "./en/Common.json";
import enLegal from "./en/Legal.json";
import enAuth from "./en/PatientPortal/Auth.json";
import enBooking from "./en/PatientPortal/Booking.json";
import enDashboard from "./en/PatientPortal/Dashboard.json";
import enAppointments from "./en/PatientPortal/Appointments.json";
import enPrescriptions from "./en/PatientPortal/Prescriptions.json";
import enDocuments from "./en/PatientPortal/Documents.json";
import enProfile from "./en/PatientPortal/Profile.json";
import enDonation from "./en/PatientPortal/Donation.json";
import enNotifications from "./en/PatientPortal/Notifications.json";
import enVideoCall from "./en/PatientPortal/VideoCall.json";

import teHome from "./te/Home.json";
import teCommon from "./te/Common.json";
import teLegal from "./te/Legal.json";
import teAuth from "./te/PatientPortal/Auth.json";
import teBooking from "./te/PatientPortal/Booking.json";
import teDashboard from "./te/PatientPortal/Dashboard.json";
import teAppointments from "./te/PatientPortal/Appointments.json";
import tePrescriptions from "./te/PatientPortal/Prescriptions.json";
import teDocuments from "./te/PatientPortal/Documents.json";
import teProfile from "./te/PatientPortal/Profile.json";
import teDonation from "./te/PatientPortal/Donation.json";
import teNotifications from "./te/PatientPortal/Notifications.json";
import teVideoCall from "./te/PatientPortal/VideoCall.json";

export const en = assembleCatalog({
  Home: enHome,
  Common: enCommon,
  Legal: enLegal,
  "PatientPortal/Auth": enAuth,
  "PatientPortal/Booking": enBooking,
  "PatientPortal/Dashboard": enDashboard,
  "PatientPortal/Appointments": enAppointments,
  "PatientPortal/Prescriptions": enPrescriptions,
  "PatientPortal/Documents": enDocuments,
  "PatientPortal/Profile": enProfile,
  "PatientPortal/Donation": enDonation,
  "PatientPortal/Notifications": enNotifications,
  "PatientPortal/VideoCall": enVideoCall,
}, manifest);

export const te = assembleCatalog({
  Home: teHome,
  Common: teCommon,
  Legal: teLegal,
  "PatientPortal/Auth": teAuth,
  "PatientPortal/Booking": teBooking,
  "PatientPortal/Dashboard": teDashboard,
  "PatientPortal/Appointments": teAppointments,
  "PatientPortal/Prescriptions": tePrescriptions,
  "PatientPortal/Documents": teDocuments,
  "PatientPortal/Profile": teProfile,
  "PatientPortal/Donation": teDonation,
  "PatientPortal/Notifications": teNotifications,
  "PatientPortal/VideoCall": teVideoCall,
}, manifest);

// Articles remain build-time resources and are intentionally excluded from this bundle.
