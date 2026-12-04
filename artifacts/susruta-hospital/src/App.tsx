import { useEffect } from "react";
import { loadRecaptchaScript } from "@/lib/recaptcha";
import { Switch, Route, Redirect, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import NotFound from "@/pages/not-found";

import { ActiveCallProvider } from "./context/ActiveCallContext";

// Single public page
import Home from "./pages/home";
import Appointments from "./pages/appointments";

// Admin Pages
import AdminLogin from "./pages/admin/login";
import AdminDashboard from "./pages/admin/dashboard";
import AdminAppointments from "./pages/admin/appointments";
import AdminAvailability from "./pages/admin/availability";
import AdminOfflineRegister from "./pages/admin/offline-register";
import AdminTestimonials from "./pages/admin/testimonials";
import AdminSettings from "./pages/admin/settings";
import AdminSubscribers from "./pages/admin/subscribers";
import AdminOnlineSlots from "./pages/admin/online-slots";
import AdminOnlineAppointments from "./pages/admin/online-appointments";
import AdminPatients from "./pages/admin/patients";
import AdminAccountDeleteRequests from "./pages/admin/account-delete-requests";
import AdminDonations from "./pages/admin/donations";
import AdminMedicines from "./pages/admin/medicines";
import AdminVisitors from "./pages/admin/visitors";

// Patient Portal Pages
import PortalLogin from "./pages/portal/login";
import PatientDashboard from "./pages/portal/dashboard";
import PortalBook from "./pages/portal/book";
import OnlineBook from "./pages/portal/online-book";
import OfflineUploadPage from "./pages/portal/offline-upload";

// Legal Pages
import MedicalDisclaimer from "./pages/medical-disclaimer";
import TermsAndConditions from "./pages/terms";
import PrivacyPolicy from "./pages/privacy-policy";

// Doctor Portal Pages
import DoctorLogin from "./pages/doctor/login";
import DoctorAppointments from "./pages/doctor/appointments";

// In-House Admin Portal Pages
import InHouseAdminLogin from "./pages/inhouseadmin/login";
import InHouseAdminDashboard from "./pages/inhouseadmin/dashboard";
import InHouseAdminOfflineRegister from "./pages/inhouseadmin/offline-register";

// Guest Video Call
import GuestCall from "./pages/guest-call";

// Pharmacy Portal Pages (hidden — enable from code when needed)
// import PharmacyLogin from "./pages/pharmacy/login";
// import PharmacyOrders from "./pages/pharmacy/orders";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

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
      <Route path="/admin/subscribers" component={AdminSubscribers} />
      <Route path="/admin/online-slots" component={AdminOnlineSlots} />
      <Route path="/admin/online-appointments">{() => <Redirect to="/admin/appointments" />}</Route>
      <Route path="/admin/patients" component={AdminPatients} />
      <Route path="/admin/account-delete-requests" component={AdminAccountDeleteRequests} />
      <Route path="/admin/medicines" component={AdminMedicines} />
      <Route path="/admin/donations" component={AdminDonations} />
      <Route path="/admin/visitors" component={AdminVisitors} />
      <Route path="/admin/settings" component={AdminSettings} />

      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  useEffect(() => {
    if (window.location.pathname.startsWith("/guest-call")) return;
    loadRecaptchaScript().catch(() => {});
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <ActiveCallProvider>
            <ErrorBoundary>
              <Router />
            </ErrorBoundary>
          </ActiveCallProvider>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
