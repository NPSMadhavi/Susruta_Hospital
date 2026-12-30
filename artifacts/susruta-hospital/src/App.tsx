import { lazy, Suspense, useEffect } from "react";
import { loadRecaptchaScript } from "@/lib/recaptcha";
import { Switch, Route, Redirect, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PatientLanguageProvider } from "@/components/PatientLanguageProvider";
import { patientText, usePatientLanguage } from "@/lib/patient-i18n";
import NotFound from "@/pages/not-found";

import { ActiveCallProvider } from "./context/ActiveCallContext";

// Keep route-specific portal code out of the initial application bundle.
const Home = lazy(() => import("./pages/home"));
const Appointments = lazy(() => import("./pages/appointments"));
const AdminLogin = lazy(() => import("./pages/admin/login"));
const AdminDashboard = lazy(() => import("./pages/admin/dashboard"));
const AdminAppointments = lazy(() => import("./pages/admin/appointments"));
const AdminAvailability = lazy(() => import("./pages/admin/availability"));
const AdminOfflineRegister = lazy(() => import("./pages/admin/offline-register"));
const AdminTestimonials = lazy(() => import("./pages/admin/testimonials"));
const AdminGallery = lazy(() => import("./pages/admin/gallery"));
const AdminAuditLogs = lazy(() => import("./pages/admin/audit-logs"));
const AdminSettings = lazy(() => import("./pages/admin/settings"));
const AdminSubscribers = lazy(() => import("./pages/admin/subscribers"));
const AdminOnlineSlots = lazy(() => import("./pages/admin/online-slots"));
const AdminPatients = lazy(() => import("./pages/admin/patients"));
const AdminDonations = lazy(() => import("./pages/admin/donations"));
const AdminMedicines = lazy(() => import("./pages/admin/medicines"));
const AdminVisitors = lazy(() => import("./pages/admin/visitors"));
const AdminNotificationsSend = lazy(() => import("./pages/admin/notifications-send"));
const AdminNotificationsHistory = lazy(() => import("./pages/admin/notifications-history"));
const PortalLogin = lazy(() => import("./pages/portal/login"));
const PatientDashboard = lazy(() => import("./pages/portal/dashboard"));
const PortalBook = lazy(() => import("./pages/portal/book"));
const OnlineBook = lazy(() => import("./pages/portal/online-book"));
const OfflineUploadPage = lazy(() => import("./pages/portal/offline-upload"));
const MedicalDisclaimer = lazy(() => import("./pages/medical-disclaimer"));
const TermsAndConditions = lazy(() => import("./pages/terms"));
const PrivacyPolicy = lazy(() => import("./pages/privacy-policy"));
const DoctorLogin = lazy(() => import("./pages/doctor/login"));
const DoctorAppointments = lazy(() => import("./pages/doctor/appointments"));
const InHouseAdminLogin = lazy(() => import("./pages/inhouseadmin/login"));
const InHouseAdminDashboard = lazy(() => import("./pages/inhouseadmin/dashboard"));
const InHouseAdminOfflineRegister = lazy(() => import("./pages/inhouseadmin/offline-register"));
const GuestCall = lazy(() => import("./pages/guest-call"));
const QueueDisplay = lazy(() => import("./pages/queue-display"));

// Pharmacy Portal Pages (hidden — enable from code when needed)
// import PharmacyLogin from "./pages/pharmacy/login";
// import PharmacyOrders from "./pages/pharmacy/orders";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 60_000,
      gcTime: 5 * 60_000,
    },
  },
});
const appModuleStartedAt = performance.now();

function Router() {
  return (
    <Switch>
      {/* Single-page public website */}
      <Route path="/" component={Home} />
      <Route path="/appointments" component={Appointments} />

      {/* Legal Pages */}
      <Route path="/medical-disclaimer" component={MedicalDisclaimer} />
      <Route path="/terms" component={TermsAndConditions} />
      <Route path="/privacy-policy" component={PrivacyPolicy} />

      {/* Patient Portal Routes */}
      <Route path="/login" component={PortalLogin} />
      <Route path="/portal" component={PortalLogin} />
      <Route path="/portal/login" component={PortalLogin} />
      <Route path="/portal/dashboard" component={PatientDashboard} />
      <Route path="/portal/book" component={PortalBook} />
      <Route path="/portal/online-book" component={OnlineBook} />
      <Route path="/portal/document-upload" component={OfflineUploadPage} />
      <Route path="/portal/document-upload/:token" component={OfflineUploadPage} />
      <Route path="/upload-documents/:token" component={OfflineUploadPage} />
      <Route path="/upload-documents" component={OfflineUploadPage} />
      <Route path="/patient/offline-upload/:token" component={OfflineUploadPage} />
      <Route path="/portal/offline-upload/:token" component={OfflineUploadPage} />

      {/* Guest Video Call — public, no auth required */}
      <Route path="/guest-call/:apptId" component={GuestCall} />
      {/* Public Queue Display - no auth required */}
      <Route path="/queue-display" component={QueueDisplay} />

      {/* Doctor Portal Routes */}
      <Route path="/doctor" component={DoctorLogin} />
      <Route path="/doctor/appointments" component={DoctorAppointments} />
      <Route path="/doctor/patients" component={DoctorAppointments} />
      <Route path="/doctor/rx-needed" component={DoctorAppointments} />
      <Route path="/doctor/donations" component={DoctorAppointments} />
      <Route path="/doctor/offline" component={DoctorAppointments} />

      {/* In-House Admin Portal Routes */}
      <Route path="/inhouseadmin" component={InHouseAdminLogin} />
      <Route path="/inhouseadmin/dashboard" component={InHouseAdminDashboard} />
      <Route path="/inhouseadmin/appointments" component={InHouseAdminDashboard} />
      <Route path="/inhouseadmin/offline-register" component={InHouseAdminOfflineRegister} />

      {/* Pharmacy Portal Routes — hidden, enable from code when needed */}
      {/* <Route path="/pharmacy" component={PharmacyLogin} /> */}
      {/* <Route path="/pharmacy/orders" component={PharmacyOrders} /> */}

      {/* Admin Routes */}
      <Route path="/admin/login" component={AdminLogin} />
      <Route path="/admin" component={AdminDashboard} />
      <Route path="/admin/appointments" component={AdminAppointments} />
      <Route path="/admin/availability" component={AdminAvailability} />
      <Route path="/admin/offline-register" component={AdminOfflineRegister} />
      <Route path="/admin/testimonials" component={AdminTestimonials} />
      <Route path="/admin/gallery" component={AdminGallery} />
      <Route path="/admin/audit-logs" component={AdminAuditLogs} />
      <Route path="/admin/subscribers" component={AdminSubscribers} />
      <Route path="/admin/online-slots" component={AdminOnlineSlots} />
      <Route path="/admin/online-appointments">{() => <Redirect to="/admin/appointments" />}</Route>
      <Route path="/admin/patients" component={AdminPatients} />
      <Route path="/admin/medicines" component={AdminMedicines} />
      <Route path="/admin/donations" component={AdminDonations} />
      <Route path="/admin/visitors" component={AdminVisitors} />
      <Route path="/admin/notifications" component={AdminNotificationsSend} />
      <Route path="/admin/notifications/history" component={AdminNotificationsHistory} />
      <Route path="/admin/settings" component={AdminSettings} />

      <Route component={NotFound} />
    </Switch>
  );
}

function PageLoading() {
  usePatientLanguage();
  return <div role="status" className="min-h-screen flex items-center justify-center text-sm text-muted-foreground">{patientText('Loading page...')}</div>;
}

function App() {
  useEffect(() => {
    if (import.meta.env.DEV) console.debug("[app] initialization complete", { durationMs: Math.round(performance.now() - appModuleStartedAt) });
    if (window.location.pathname.startsWith("/guest-call") || window.location.pathname.startsWith("/queue-display")) return;
    loadRecaptchaScript().catch(() => {});
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <PatientLanguageProvider><ActiveCallProvider>
            <ErrorBoundary>
              <Suspense fallback={<PageLoading />}>
                <Router />
              </Suspense>
            </ErrorBoundary>
          </ActiveCallProvider></PatientLanguageProvider>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
