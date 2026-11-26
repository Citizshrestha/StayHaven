/**
 * Guest sign-in. The one sign-in page for guests (/login forwards here).
 * Returns the guest to an unfinished payment or booking, or the page that
 * sent them; staff accounts go to their dashboard.
 * Route: /guest/login
 */

import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { GoogleLogin } from '@react-oauth/google';
import { login, googleLogin } from '../../../../core/api/services/auth.service';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import { isGuestSessionValid } from '../../../../core/utils/authSession';
import { toast } from 'react-toastify';
import { Lock, Mail, Eye, EyeOff, ArrowRight, Shield, Clock, Star, Info } from 'lucide-react';
import { finishSignIn, paymentAttemptFrom, safeReturnPath, staffAccountFrom } from './afterSignIn';
import GuestAuthLayout from './GuestAuthLayout';
import StaffAccountNotice from './StaffAccountNotice';

const GOOGLE_ENABLED = Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
const GUEST_POINTS = [
  { icon: Shield, title: 'Your bookings in one place', desc: 'See, pay for and cancel your stays' },
  { icon: Clock, title: 'During your stay', desc: 'Order room service and ask for towels, cleaning or repairs' },
  { icon: Star, title: 'After your stay', desc: 'Get your receipts and review the hotel' },
];

const GuestDashboardLogin = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login: staffLogin } = useStaffAuth();
  const notice = typeof location.state?.message === 'string' ? location.state.message.slice(0, 160) : '';
  // Keep the return details (payment, page) when switching to "Create account".
  const toRegister = () => navigate(`/guest/register${location.search}`, { state: location.state });

  const [formData, setFormData] = useState({
    // The staff login and the password pages link here with ?email= filled in.
    email: (() => {
      const fromLink = (new URLSearchParams(location.search).get('email') || '').trim().slice(0, 254);
      return /^[^\s@]+@[^\s@]+$/.test(fromLink) ? fromLink : '';
    })(),
    password: '',
  });

  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [staffNotice, setStaffNotice] = useState(null);

  // Already signed in within the 24-hour session window: navigate directly to
  // the guest dashboard (or pending payment/deep-link), unless switching emails.
  const linkEmail = (new URLSearchParams(location.search).get('email') || '').trim().toLowerCase();
  const storedEmail = (localStorage.getItem('email') || '').trim().toLowerCase();
  const switchingEmail = Boolean(linkEmail && storedEmail && linkEmail !== storedEmail);
  if (isGuestSessionValid() && localStorage.getItem('role') === 'guest' && !switchingEmail) {
    const attempt = paymentAttemptFrom(location.search);
    const dest = attempt
      ? `/payment-callback?attempt=${attempt}`
      : (safeReturnPath(location.state?.from) || '/guest-dashboard');
    return <Navigate to={dest} replace />;
  }

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    if (staffNotice) setStaffNotice(null);
    setFormData(prev => ({
      ...prev,
      [name]: value
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!formData.email || !formData.password) {
      toast.error('Please fill in all fields');
      return;
    }

    setLoading(true);
    setStaffNotice(null);
    try {
      const response = await login(formData.email, formData.password);
      if (response.success) {
        toast.success('Welcome back!');
        finishSignIn({ response, navigate, location, staffLogin });
      }
    } catch (error) {
      const staff = staffAccountFrom(error, formData.email);
      if (staff) { setStaffNotice(staff); return; }
      const errorMessage = error.response?.data?.message || 'Login failed. Please check your credentials.';
      toast.error(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async (credentialResponse) => {
    if (!credentialResponse?.credential) { toast.error('Google sign-in did not complete. Please try again.'); return; }
    setLoading(true);
    setStaffNotice(null);
    try {
      const result = await googleLogin(credentialResponse.credential);
      if (result?.success) {
        toast.success('Welcome back!');
        finishSignIn({ response: result, navigate, location, staffLogin });
      } else if (result?.needsRegistration) {
        toast.info('This Google account has no StayHaven account yet. Create one to continue.');
        toRegister();
      }
    } catch (error) {
      const staff = staffAccountFrom(error);
      if (staff) { setStaffNotice(staff); return; }
      const message = error.response?.data?.message || 'Google sign-in failed. Please try again.';
      if (/not registered/i.test(message)) { toast.info('This Google account has no StayHaven account yet. Create one to continue.'); toRegister(); }
      else toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <GuestAuthLayout
      heading="Welcome Back to Your Stay"
      intro="Access your personalized dashboard to manage bookings, order room service, and enjoy a seamless hotel experience."
      features={GUEST_POINTS}
    >
          <div className="text-center mb-8">
            <h3 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Sign in to StayHaven</h3>
            <p className="text-gray-600 dark:text-gray-400">Manage your bookings, stay and room service</p>
          </div>
          {notice && (
            <p role="status" className="mb-6 flex items-start gap-2 rounded-xl border border-teal-100 bg-teal-50 px-4 py-3 text-sm text-teal-800 dark:border-teal-900/40 dark:bg-teal-900/20 dark:text-teal-200">
              <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{notice}
            </p>
          )}

          {staffNotice && <StaffAccountNotice message={staffNotice.message} email={staffNotice.email} />}

          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Email Field */}
            <div>
              <label htmlFor="guest-login-email" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Email Address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 z-10" />
                <input
                  id="guest-login-email"
                  type="email"
                  name="email"
                  autoComplete="username"
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={formData.email}
                  onChange={handleInputChange}
                  placeholder="Enter your email"
                  className="w-full pl-12 pr-4 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition-all text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 text-base leading-6"
                  required
                />
              </div>
            </div>

            {/* Password Field */}
            <div>
              <label htmlFor="guest-login-password" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 z-10" />
                <input
                  id="guest-login-password"
                  type={showPassword ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  value={formData.password}
                  onChange={handleInputChange}
                  placeholder="Enter your password"
                  className="w-full pl-12 pr-14 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition-all text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 text-base leading-6"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            {/* Forgot Password */}
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => navigate('/forgot-password')}
                className="min-h-[44px] px-1 text-sm text-teal-600 hover:text-teal-700 font-medium transition-colors"
              >
                Forgot Password?
              </button>
            </div>

            {/* Login Button */}
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-linear-to-r from-teal-500 via-emerald-500 to-cyan-500 hover:from-teal-600 hover:via-emerald-600 hover:to-cyan-600 text-white font-semibold rounded-xl transition-all duration-300 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  Signing In...
                </>
              ) : (
                <>
                  Sign In
                  <ArrowRight className="w-5 h-5" />
                </>
              )}
            </button>
          </form>

          {GOOGLE_ENABLED && (
            <>
              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-gray-200 dark:border-gray-700"></div></div>
                <div className="relative flex justify-center text-sm"><span className="px-4 bg-white dark:bg-gray-900 text-gray-500 dark:text-gray-400">or</span></div>
              </div>
              <div className="flex justify-center">
                <GoogleLogin onSuccess={handleGoogle} onError={() => toast.error('Google sign-in failed. Please try again.')} text="signin_with" shape="pill" width="300" />
              </div>
            </>
          )}

          <p className="mt-8 text-center text-sm text-gray-600 dark:text-gray-400">
            New to StayHaven?{' '}
            <button type="button" onClick={toRegister} className="min-h-[44px] font-semibold text-teal-600 hover:text-teal-700 transition-colors">
              Create an account
            </button>
          </p>
          <p className="text-center text-sm text-gray-600 dark:text-gray-400">
            <button type="button" onClick={() => navigate('/hotels')} className="min-h-[44px] text-teal-600 hover:text-teal-700 font-medium transition-colors inline-flex items-center gap-2">
              Browse hotels <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </p>
          <p className="mt-4 p-3 bg-teal-50 dark:bg-teal-900/20 rounded-xl border border-teal-100 dark:border-teal-900/40 text-xs text-gray-700 dark:text-gray-300 text-center">
            Booked at the hotel desk? Sign in with the email and password the hotel sent you.
          </p>
    </GuestAuthLayout>
  );
};

export default GuestDashboardLogin;
