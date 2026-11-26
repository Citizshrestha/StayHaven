import React, { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { GoogleOAuthProvider } from "@react-oauth/google";
import GuestLoginRedirect from "../core/routes/GuestLoginRedirect";
import GuestRegisterRedirect from "../core/routes/GuestRegisterRedirect";
import { fetchCsrfToken } from "../core/utils/csrf";

// ============================================
// ERROR BOUNDARY (Must be imported first)
// ============================================
import ErrorBoundary from "../shared/components/ErrorBoundary";
import InstallAppPrompt from "../shared/components/InstallAppPrompt";
import PwaUpdatePrompt from "../shared/components/PwaUpdatePrompt";
import ActiveQrOrderBar from "../features/guest/qr-access/ActiveQrOrderBar";
// ============================================
// CORE - Context Providers (Global State)
// ============================================
import { OrderProvider } from "../core/context/OrderContext";
import { StaffAuthProvider } from "../core/context/StaffAuthContext";
import { SocketProvider } from "../core/context/SocketContext";
import { NotificationProvider } from "../core/context/NotificationContext";

// ============================================
// CORE - Routes (Guards & Protection)
// ============================================
import ProtectedStaffRoute from "../core/routes/ProtectedStaffRoute";
import { DASHBOARD_ROUTE_PREFIXES, matchesPrefix } from "../shared/config/staffRoutes";
import ScrollToTop from "../shared/components/ScrollToTop";
import { DASHBOARD_ROLES } from "../core/routes/staffRoleRoutes";
import ProtectedGuestRoute from "../core/routes/ProtectedGuestRoute";

// ============================================
// FEATURES - Guest Dashboard
// ============================================
const GuestDashboardLayout = lazy(() => import("../features/guest/dashboard/layout/GuestDashboardLayout"));
const DashboardView = lazy(() => import("../features/guest/dashboard/pages/DashboardView"));
const RoomServiceView = lazy(() => import("../features/guest/dashboard/pages/RoomServiceView"));
const BookingsView = lazy(() => import("../features/guest/dashboard/pages/BookingsView"));
const BillingView = lazy(() => import("../features/guest/dashboard/pages/BillingView"));
const MembershipView = lazy(() => import("../features/guest/dashboard/pages/MembershipView"));
const ReviewsView = lazy(() => import("../features/guest/dashboard/pages/ReviewsView"));
const ProfileView = lazy(() => import("../features/guest/dashboard/pages/ProfileView"));
const RequestsView = lazy(() => import("../features/guest/dashboard/pages/RequestsView"));
const ChatView = lazy(() => import("../features/guest/dashboard/pages/ChatView"));
const SettingsView = lazy(() => import("../features/guest/dashboard/pages/SettingsView"));
import NotFound from "../shared/pages/NotFound";
import AccountUnavailable from "../shared/pages/AccountUnavailable";
import MaintenanceGate from "../shared/components/MaintenanceGate";

// ============================================
// SHARED - Layout Components
// ============================================
import Footer from "../shared/layout/Footer";
import Navbar from "../shared/layout/Navbar";

// ============================================
// FEATURES - Public Auth (Guest)
// ============================================
const GuestRegister = lazy(() => import("../features/public/auth/guest/GuestRegister"));
const ForgotPassword = lazy(() => import("../features/public/auth/guest/ForgotPassword"));
const ResetPassword = lazy(() => import("../features/public/auth/guest/ResetPassword"));
const GuestDashboardLogin = lazy(() => import("../features/public/auth/guest/GuestDashboardLogin"));

// ============================================
// FEATURES - Public Auth (Staff)
// ============================================
const StaffLogin = lazy(() => import("../features/public/auth/staff/StaffLogin"));
const StaffOnboard = lazy(() => import("../features/public/auth/staff/StaffOnboard"));
const StaffForgotPassword = lazy(() => import("../features/public/auth/staff/StaffForgotPassword"));
const StaffResetPassword = lazy(() => import("../features/public/auth/staff/StaffResetPassword"));

// ============================================
// FEATURES - Public Landing Pages
// ============================================
const Home = lazy(() => import("../features/public/landing/pages/HomePage"));
const AboutPage = lazy(() => import("../features/public/landing/pages/AboutPage"));
const FaqPage = lazy(() => import("../features/public/legal/FaqPage"));
const LegalPage = lazy(() => import("../features/public/legal/LegalPage"));
const EmailPreferencesPage = lazy(() => import("../features/public/legal/EmailPreferencesPage"));
const Destination = lazy(() => import("../features/public/landing/pages/Destination"));
const OffersPage = lazy(() => import("../features/public/landing/pages/OffersPage"));
const MembershipPage = lazy(() => import("../features/public/landing/pages/MembershipPage"));
const ContactUs = lazy(() => import("../features/public/landing/pages/Contactus"));
const Feedback = lazy(() => import("../features/public/landing/pages/Feedback"));

// ============================================
// FEATURES - Public Hotels & Booking
// ============================================
const HotelDetailPage = lazy(() => import("../features/public/hotels/pages/HotelDetail/Index"));
const FilteredHotels = lazy(() => import("../features/public/hotels/pages/FilteredHotels"));
const SavedHotels = lazy(() => import("../features/public/hotels/pages/SavedHotels"));
const BookingConfirmed = lazy(() => import("../features/public/hotels/pages/BookingConfirmed"));
const PaymentCallback = lazy(() => import("../features/public/payment/PaymentCallback"));

// ============================================
// FEATURES - Staff Dashboards (Waiter)
// ============================================
const WaiterDashboard = lazy(() => import("../features/staff/waiter/pages/WaiterDashboard"));

// ============================================
// FEATURES - Staff Dashboards (Kitchen)
// ============================================
const KitchenDashboard = lazy(() => import("../features/staff/kitchen/pages/KitchenDashboard"));
const FieldDashboard = lazy(() => import("../features/staff/field/FieldDashboard"));

// ============================================
// FEATURES - Staff Dashboards (Reception)
// ============================================
const ReceptionDashboard = lazy(() => import("../features/staff/reception/pages/ReceptionDashboard"));

// ============================================
// FEATURES - Staff Dashboards (Super Admin)
// ============================================
const ContentManagement = lazy(() => import("../features/staff/superadmin/pages/ContentManagement"));
const Finance = lazy(() => import("../features/staff/superadmin/pages/Finance"));
const Memberships = lazy(() => import("../features/staff/superadmin/pages/Memberships"));
const Messages = lazy(() => import("../features/staff/superadmin/pages/Messages"));
const HotelBilling = lazy(() => import("../features/staff/superadmin/pages/HotelBilling"));
const ReviewModeration = lazy(() => import("../features/staff/superadmin/pages/ReviewModeration"));
const SystemConfiguration = lazy(() => import("../features/staff/superadmin/pages/SystemConfiguration"));

// ============================================
// FEATURES - Staff Dashboards (Super Admin) - Legacy Routes
// ============================================
const SuperadminDashboard = lazy(() => import("../features/staff/superadmin/pages/SuperadminDashboard"));
const UserManagement = lazy(() => import("../features/staff/superadmin/pages/UserManagement"));
const HotelManagement = lazy(() => import("../features/staff/superadmin/pages/HotelManagement"));

// ============================================
// FEATURES - Staff Dashboards (Hotel Admin)
// ============================================
const HoteladminDashboard = lazy(() => import("../features/staff/hotel-admin/pages/HoteladminDashboard"));
// The former standalone hotel-admin pages (Rooms/Restaurant/Table QR/Room QR)
// now live only as sections inside the unified HoteladminDashboard shell.
// Their old top-level routes redirect into the dashboard hash sections below.

// ============================================
// FEATURES - Guest QR Access
// ============================================
const GuestTableView = lazy(() => import("../features/guest/qr-access/GuestTableView"));
const GuestRoomView = lazy(() => import("../features/guest/qr-access/GuestRoomView"));
const GuestCounterView = lazy(() => import("../features/guest/qr-access/GuestCounterView"));

// ============================================
// Layout Wrapper Component
// ============================================
const Layout = ({ children }) => {
  const location = useLocation();

  // Pages without the public navbar/footer: home (has its own), auth screens and every dashboard.
  const ownLayoutRoutes = [
    '/login',
    '/register',
    '/forgot-password',
    '/reset-password',
    '/guest/login',
    '/guest/register',
    '/staff',
    '/payment-callback',
  ];
  const shouldShowLayout = location.pathname !== '/' &&
    !matchesPrefix(location.pathname, [...ownLayoutRoutes, ...DASHBOARD_ROUTE_PREFIXES]);

  return (
    <div className="flex min-h-screen w-full flex-1 flex-col bg-white">
      <ScrollToTop />
      {shouldShowLayout && <Navbar />}
      <div className="flex-1 bg-white">
        {children}
      </div>
      {shouldShowLayout && <Footer />}
    </div>
  );
};

// The "Install StayHaven" banner is for regular visitors. People who scanned a
// table, room or counter QR just want to order: it would only cover the menu.
const InstallPromptGate = () => {
  const { pathname } = useLocation();
  return pathname.startsWith('/guest/') ? null : <InstallAppPrompt />;
};

// ============================================
// Main App Component
// ============================================
const NARROW_QUERY = "(max-width: 640px)";
const useIsNarrowViewport = () => {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia?.(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW_QUERY);
    if (!mq) return undefined;
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
};

// Per-route boundary: a crash in one page shows the fallback inside the app
// shell (providers, sockets and auth stay alive) and resets on navigation.
const RouteErrorBoundary = ({ children }) => {
  const { pathname } = useLocation();
  return <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>;
};

// Every page is its own chunk (REQ-public-3): login, checkout and each
// dashboard no longer download the landing animations or the other dashboards.
// A failed chunk load is caught by RouteErrorBoundary.
const RouteFallback = () => (
  <div role="status" aria-live="polite" className="flex min-h-[60vh] w-full items-center justify-center">
    <span className="h-10 w-10 animate-spin rounded-full border-4 border-teal-500/30 border-t-teal-500" aria-hidden="true" />
    <span className="sr-only">Loading…</span>
  </div>
);
// Nested guest-dashboard pages get their own boundary so the layout stays visible.
const withSuspense = (element) => <Suspense fallback={<RouteFallback />}>{element}</Suspense>;

const App = () => {
  const isNarrowViewport = useIsNarrowViewport();
  // Fetch CSRF token on app initialization
  useEffect(() => {
    const initializeCsrf = async () => {
      try {
        await fetchCsrfToken();
      } catch (error) {
        console.error('❌ Failed to initialize CSRF token:', error);
      }
    };

    initializeCsrf();
  }, []);

  return (
    <ErrorBoundary>
      <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}>
        <Router>
          <StaffAuthProvider>
            <SocketProvider>
              <NotificationProvider>
                <OrderProvider>
                  {/* Page Routes */}
                  <div className="flex min-h-screen w-full flex-col overflow-x-clip bg-white">
                    <MaintenanceGate>
                    <Layout>
                      <RouteErrorBoundary>
                      <Suspense fallback={<RouteFallback />}>
                      <Routes>
                      {/* ================================ */}
                      {/* PUBLIC ROUTES - No Auth Required */}
                      {/* ================================ */}

                      {/* Auth - Guest */}
                      <Route path="/login" element={<GuestLoginRedirect />} />
                      <Route path="/register" element={<GuestRegisterRedirect />} />
                      <Route path="/forgot-password" element={<ForgotPassword />} />
                      <Route path="/reset-password" element={<ResetPassword />} />
                      
                      {/* Guest Dashboard Login - Separate from public login */}
                      <Route path="/guest/login" element={<GuestDashboardLogin />} />
                      <Route path="/guest/register" element={<GuestRegister />} />

                      {/* Auth - Staff */}
                      <Route path="/staff/login" element={<StaffLogin />} />
                      <Route path="/staff/onboard" element={<StaffOnboard />} />
                      <Route path="/account-unavailable" element={<AccountUnavailable />} />
                      <Route path="/staff/forgot-password" element={<StaffForgotPassword />} />
                      <Route path="/staff/reset-password/:token" element={<StaffResetPassword />} />

                      {/* Landing Pages */}
                      <Route path="/" element={<Home />} />
                      <Route path="/about" element={<AboutPage />} />
                      <Route path="/offers" element={<OffersPage />} />
                      <Route path="/memberships" element={<MembershipPage />} />
                      <Route path="/membership" element={<MembershipPage />} />
                      <Route path="/destinations" element={<Destination />} />
                      <Route path="/feedback" element={<Feedback />} />
                      <Route path="/contactus" element={<ContactUs />} />
                      <Route path="/faq" element={<FaqPage />} />
                      <Route path="/help" element={<Navigate to="/faq" replace />} />
                      <Route path="/contact" element={<Navigate to="/contactus" replace />} />
                      <Route path="/privacy" element={<LegalPage key="privacy" kind="privacy" />} />
                      <Route path="/privacy-policy" element={<Navigate to="/privacy" replace />} />
                      <Route path="/terms" element={<LegalPage key="terms" kind="terms" />} />
                      <Route path="/terms-of-service" element={<Navigate to="/terms" replace />} />
                      <Route path="/email-preferences" element={<EmailPreferencesPage />} />

                      {/* Hotels & Booking */}
                      <Route path="/hotels/:id" element={<HotelDetailPage />} />
                      <Route path="/hotels" element={<FilteredHotels />} />
                      <Route path="/saved-hotels" element={<SavedHotels />} />
                      <Route path="/booking-confirmed" element={<BookingConfirmed />} />
                      <Route path="/payment-callback" element={<PaymentCallback />} />

                      {/* ================================ */}
                      {/* STAFF ROUTES - Role Protected    */}
                      {/* ================================ */}

                      {/* Waiter Dashboard */}
                      <Route
                        path="/waiter-dashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.waiter}>
                            <WaiterDashboard />
                          </ProtectedStaffRoute>
                        }
                      />

                      {/* Kitchen Dashboard */}
                      <Route
                        path="/kitchen-dashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.kitchen}>
                            <KitchenDashboard />
                          </ProtectedStaffRoute>
                        }
                      />

                      {/* Housekeeping and maintenance (phone task screens) */}
                      <Route
                        path="/housekeeping-dashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.housekeeping}>
                            <FieldDashboard team="housekeeping" />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/maintenance-dashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.maintenance}>
                            <FieldDashboard team="maintenance" />
                          </ProtectedStaffRoute>
                        }
                      />

                      {/* Reception Dashboard - Protected */}
                      <Route
                        path="/reception-dashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.reception}>
                            <ReceptionDashboard />
                          </ProtectedStaffRoute>
                        }
                      />

                      {/* Super Admin Dashboard */}
                      <Route
                        path="/superadmindashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <SuperadminDashboard />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/usermanagement"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <UserManagement />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/hotelmanagement"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <HotelManagement />
                          </ProtectedStaffRoute>
                        }
                      />

                      <Route
                        path="/contentmanagement"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <ContentManagement />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/finance"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <Finance />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/member-management"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <Memberships />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/messages"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <Messages />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/hotel-billing"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <HotelBilling />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/reviews"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <ReviewModeration />
                          </ProtectedStaffRoute>
                        }
                      />
                      <Route
                        path="/system-config"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.superadmin}>
                            <SystemConfiguration />
                          </ProtectedStaffRoute>
                        }
                      />

                      {/* Hotel Admin Dashboard */}
                      <Route
                        path="/hoteladmin-dashboard"
                        element={
                          <ProtectedStaffRoute allowedRoles={DASHBOARD_ROLES.hotelAdmin}>
                            <HoteladminDashboard />
                          </ProtectedStaffRoute>
                        }
                      />
                      {/* Legacy standalone routes now redirect into the unified dashboard shell */}
                      <Route path="/roommanagement" element={<Navigate to="/hoteladmin-dashboard#rooms" replace />} />
                      <Route path="/restaurantmanagement" element={<Navigate to="/hoteladmin-dashboard#restaurant" replace />} />
                      <Route path="/tablemanagement" element={<Navigate to="/hoteladmin-dashboard#tables" replace />} />
                      <Route path="/roomqrmanagement" element={<Navigate to="/hoteladmin-dashboard#roomqr" replace />} />

                      {/* ================================ */}
                      {/* GUEST QR ROUTES - Token Based    */}
                      {/* ================================ */}
                      <Route path="/guest/table/:token" element={<GuestTableView />} />
                      <Route path="/guest/room/:token" element={<GuestRoomView />} />
                      <Route path="/guest/counter/:token" element={<GuestCounterView />} />

                      {/* ================================ */}
                      {/* GUEST DASHBOARD - Auth Required  */}
                      {/* ================================ */}
                      <Route
                        path="/guest-dashboard/*"
                        element={
                          <ProtectedGuestRoute>
                            <GuestDashboardLayout />
                          </ProtectedGuestRoute>
                        }
                      >
                        <Route index element={withSuspense(<DashboardView />)} />
                        <Route path="chat" element={withSuspense(<ChatView />)} />
                        <Route path="room-service" element={withSuspense(<RoomServiceView />)} />
                        <Route path="bookings" element={withSuspense(<BookingsView />)} />
                        <Route path="billing" element={withSuspense(<BillingView />)} />
                        <Route path="membership" element={withSuspense(<MembershipView />)} />
                        <Route path="reviews" element={withSuspense(<ReviewsView />)} />
                        <Route path="requests" element={withSuspense(<RequestsView />)} />
                        <Route path="profile" element={withSuspense(<ProfileView />)} />
                        <Route path="settings" element={withSuspense(<SettingsView />)} />
                        <Route path="*" element={<Navigate to="/guest-dashboard" replace />} />
                      </Route>

                      {/* ================================ */}
                      {/* 404 - CATCH ALL ROUTES           */}
                      {/* ================================ */}
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                      </Suspense>
                      </RouteErrorBoundary>
                  </Layout>
                  </MaintenanceGate>
                </div>
              </OrderProvider>
            </NotificationProvider>
          </SocketProvider>
        </StaffAuthProvider>

        {/* Floating live-order bar & auto-resume for anonymous Counter/Table QR guests */}
        <ActiveQrOrderBar />

        {/* PWA install prompt ("Install StayHaven" as a standalone app) */}
        <InstallPromptGate />

        {/* PWA "new version available" banner for long-running sessions */}
        <PwaUpdatePrompt />

        {/* Toast Container */}
        <ToastContainer
          // Bottom of the screen, so messages never cover a page's title or its
          // top buttons. On phones they sit above the bottom menu.
          position={isNarrowViewport ? "bottom-center" : "bottom-right"}
          autoClose={4000}
          limit={3}
          hideProgressBar={true}
          newestOnTop={true}
          closeOnClick
          rtl={false}
          pauseOnFocusLoss
          draggable
          pauseOnHover
          theme="colored"
          style={{
            // Above every modal/dialog layer (ConfirmDialog overlay is 9999).
            zIndex: 10050,
            top: 'auto',
            // Phones: above any bottom menu (dashboards set --bottom-nav-height).
            // Desktop: above the chat button in the corner.
            bottom: isNarrowViewport ? 'calc(var(--bottom-nav-height, 0px) + 8px + env(safe-area-inset-bottom))' : '96px',
            ...(isNarrowViewport ? { width: 'calc(100vw - 24px)', left: '50%', transform: 'translateX(-50%)', padding: 0 } : {}),
          }}
          toastStyle={{
            maxWidth: '400px',
          }}
        />
      </Router>
    </GoogleOAuthProvider>
    </ErrorBoundary>
  );
};

export default App;
