/**
 * Guest sign-in. The one sign-in page for guests (/login forwards here).
 * Returns the guest to an unfinished payment or booking, or the page that
 * sent them; staff accounts go to their dashboard.
 * Route: /guest/login
 */

import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { GoogleLogin } from '@react-oauth/google';
import { login, googleLogin } from '../../../../core/api/services/auth.service';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import { toast } from 'react-toastify';
import { Lock, Mail, Eye, EyeOff, ArrowRight, Shield, Clock, Star, Info } from 'lucide-react';
import { finishSignIn, staffAccountFrom } from './afterSignIn';
import StaffAccountNotice from './StaffAccountNotice';

const GOOGLE_ENABLED = Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
const Logo = ({ className }) => <img src="/logo.png" alt="" aria-hidden="true" width="64" height="64" className={className} />;

const GuestDashboardLogin = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login: staffLogin } = useStaffAuth();
  const notice = typeof location.state?.message === 'string' ? location.state.message.slice(0, 160) : '';
  // Keep the return details (payment, page) when switching to "Create account".
  const toRegister = () => navigate(`/register${location.search}`, { state: location.state });

  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });

  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [staffNotice, setStaffNotice] = useState(null);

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
    <div className="relative min-h-screen bg-linear-to-br from-teal-50 via-emerald-50 to-cyan-50 dark:from-gray-950 dark:via-slate-900 dark:to-gray-950 flex items-center justify-center p-4">
      {/* Background Pattern */}
      <div className="absolute inset-0 opacity-5">
        <div className="absolute inset-0" style={{
          backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%2314b8a6' fill-opacity='1'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
        }}></div>
      </div>

      <div className="relative z-10 w-full max-w-6xl grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
        {/* Left Side - Branding & Features */}
        <div className="hidden md:block space-y-8">
          <div>
            <div className="flex items-center gap-3 mb-6">
              <div className="w-16 h-16 bg-white dark:bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl p-2">
                <Logo className="w-full h-full object-contain" />
              </div>
              <div>
                <h1 className="text-4xl font-bold text-gray-900 dark:text-gray-100">
                  Stay<span className="text-teal-600">Haven</span>
                </h1>
                <p className="text-sm text-gray-600 dark:text-gray-400">Guest Portal</p>
              </div>
            </div>
            <h2 className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-4">
              Welcome Back to Your Stay
            </h2>
            <p className="text-lg text-gray-600 dark:text-gray-400 leading-relaxed">
              Access your personalized dashboard to manage bookings, order room service, and enjoy a seamless hotel experience.
            </p>
          </div>

          {/* Features */}
          <div className="space-y-4">
            {[
              { icon: Shield, title: 'Your bookings in one place', desc: 'See, pay for and cancel your stays' },
              { icon: Clock, title: 'During your stay', desc: 'Order room service and ask for towels, cleaning or repairs' },
              { icon: Star, title: 'After your stay', desc: 'Get your receipts and review the hotel' },
            ].map((feature, idx) => (
              <div key={idx} className="flex items-start gap-4 p-4 bg-white/60 dark:bg-slate-900/60 backdrop-blur-sm rounded-xl border border-teal-100 dark:border-slate-700">
                <div className="w-12 h-12 bg-linear-to-br from-teal-100 to-emerald-100 dark:from-slate-800 dark:to-slate-700 rounded-lg flex items-center justify-center shrink-0">
                  <feature.icon className="w-6 h-6 text-teal-600" />
                </div>
                <div>
                  <h3 className="font-semibold text-gray-900 dark:text-gray-100 mb-1">{feature.title}</h3>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{feature.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right Side - Login Form */}
        <div className="bg-white dark:bg-gray-900 rounded-3xl shadow-2xl p-8 md:p-10 border border-gray-100 dark:border-gray-800">
          {/* Mobile Logo */}
          <div className="md:hidden flex items-center justify-center gap-3 mb-8">
            <div className="w-12 h-12 bg-white dark:bg-slate-100 rounded-xl flex items-center justify-center shadow-lg p-1.5 border border-gray-100">
              <Logo className="w-full h-full object-contain" />
            </div>
            <span className="text-2xl font-bold text-gray-900 dark:text-gray-100">
              Stay<span className="text-teal-600">Haven</span>
            </span>
          </div>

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
        </div>
      </div>
    </div>
  );
};

export default GuestDashboardLogin;
