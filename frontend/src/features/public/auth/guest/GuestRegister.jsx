/**
 * Guest sign-up, in the same look as the guest sign-in (/guest/login).
 * Email + password with a 6-digit code, or Google. Staff never sign up here:
 * their accounts come from a hotel's invitation email.
 * Route: /guest/register (/register forwards here)
 */
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { GoogleLogin } from '@react-oauth/google';
import { jwtDecode } from 'jwt-decode';
import { toast } from 'react-toastify';
import { Lock, Mail, Eye, EyeOff, User, ArrowRight, ArrowLeft, BedDouble, ConciergeBell, Receipt, Info } from 'lucide-react';
import { googleRegister, sendSignupOtp, verifySignupOtp, checkUserExists } from '../../../../core/api/services/auth.service';
import { useStaffAuth } from '../../../../core/context/StaffAuthContext';
import GoogleConfirmModal from '../../../../shared/ui/GoogleConfirmModal';
import { usePageMeta } from '../../hotels/lib/pageMeta';
import GuestAuthLayout from './GuestAuthLayout';
import PasswordRules from '../shared/PasswordRules.jsx';
import { passwordMeetsRules, serverPasswordError } from '../shared/passwordRules';
import { finishSignIn, paymentAttemptFrom } from './afterSignIn';

const GOOGLE_ENABLED = Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GUEST_POINTS = [
  { icon: BedDouble, title: 'Book stays across Nepal', desc: 'Pay online or at the hotel, and cancel from your account' },
  { icon: ConciergeBell, title: 'During your stay', desc: 'Order room service and ask for towels, cleaning or repairs' },
  { icon: Receipt, title: 'Everything in one place', desc: 'Receipts, reviews and your membership' },
];

const inputClass = 'w-full pl-12 pr-4 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition-all text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 text-base leading-6';
const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2';
const iconClass = 'pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 z-10';
const primaryClass = 'w-full py-3 bg-linear-to-r from-teal-500 via-emerald-500 to-cyan-500 hover:from-teal-600 hover:via-emerald-600 hover:to-cyan-600 text-white font-semibold rounded-xl transition-all duration-300 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center justify-center gap-2';
const linkClass = 'min-h-[44px] font-semibold text-teal-600 hover:text-teal-700 transition-colors';

const GuestRegister = () => {
  usePageMeta({ title: 'Create your account', description: 'Create a StayHaven guest account to book hotels across Nepal.' });
  const navigate = useNavigate();
  const location = useLocation();
  const { login: staffLogin } = useStaffAuth();
  const paymentAttempt = paymentAttemptFrom(location.search);
  const query = paymentAttempt ? `?paymentAttempt=${paymentAttempt}` : '';
  const notice = typeof location.state?.message === 'string' ? location.state.message.slice(0, 160) : '';

  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '', agree: false });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [existing, setExisting] = useState('');
  const [otpFor, setOtpFor] = useState('');
  const [otp, setOtp] = useState('');
  const [google, setGoogle] = useState(null); // { credential, name, email, picture }

  // Keep the return details (payment, page that sent them) on the way to sign-in.
  const toLogin = (email, message) => navigate(`/guest/login${query}${email ? `${query ? '&' : '?'}email=${encodeURIComponent(email)}` : ''}`,
    { state: { ...(location.state || {}), ...(message ? { message } : {}) } });

  const change = (e) => {
    const { name, value, type, checked } = e.target;
    setError('');
    setExisting('');
    setForm((f) => ({ ...f, [name]: type === 'checkbox' ? checked : value }));
  };

  const sendCode = async () => {
    const email = form.email.trim().toLowerCase();
    const response = await sendSignupOtp(email, {
      fullname: `${form.firstName.trim()} ${form.lastName.trim()}`.trim(),
      email,
      password: form.password,
      username: email.split('@')[0],
      // The server records which Terms and Privacy versions were agreed to.
      acceptTerms: true,
    });
    if (!response.success) throw new Error(response.message || 'Could not send the code');
    setOtpFor(email);
    if (response.emailDelivered === false) toast.info(response.message || 'Email delivery failed. Check the backend console for your code.');
    else toast.success(`We sent a 6-digit code to ${email}.`);
  };

  const submit = async (e) => {
    e.preventDefault();
    const email = form.email.trim();
    if (form.firstName.trim().length < 1 || form.lastName.trim().length < 1) return setError('Enter your first and last name.');
    if (!EMAIL_OK.test(email)) return setError('Enter a valid email address.');
    if (!passwordMeetsRules(form.password)) return setError("Your password doesn't meet all the rules below yet.");
    if (!form.agree) return setError('Please agree to the Terms of Service and Privacy Policy.');
    setLoading(true);
    setError('');
    try {
      const exists = await checkUserExists(email.toLowerCase());
      if (exists.exists) { setExisting(email); return; }
      await sendCode();
    } catch (err) {
      setError(serverPasswordError(err, 'Could not create your account. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const verify = async (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(otp.trim())) return setError('Enter the 6-digit code from the email.');
    setLoading(true);
    setError('');
    try {
      const response = await verifySignupOtp(otpFor, otp.trim());
      if (response.success) {
        toast.success('Your account is ready. Sign in to continue.');
        toLogin(otpFor, 'Your account is ready. Sign in with your new password.');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'That code did not work. Check it or send a new one.');
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    setLoading(true);
    setError('');
    try { await sendCode(); } catch (err) { setError(serverPasswordError(err, 'Could not send a new code.')); } finally { setLoading(false); }
  };

  const onGoogle = (cred) => {
    if (!cred?.credential) { setError('Google sign-up did not complete. Please try again.'); return; }
    try {
      const info = jwtDecode(cred.credential);
      setGoogle({ credential: cred.credential, name: info.name, email: info.email, picture: info.picture });
    } catch {
      setError('Google sign-up did not complete. Please try again.');
    }
  };

  const confirmGoogle = async () => {
    setLoading(true);
    try {
      const result = await googleRegister(google.credential, { acceptTerms: true });
      if (result.success) {
        setGoogle(null);
        toast.success('Welcome to StayHaven!');
        finishSignIn({ response: result, navigate, location, staffLogin });
      }
    } catch (err) {
      const message = err.response?.data?.message || 'Google sign-up failed. Please try again.';
      setGoogle(null);
      if (/already (registered|exists)/i.test(message) || err.response?.status === 409) setExisting(google.email);
      else setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <GuestAuthLayout
      heading="Your next stay starts here"
      intro="Create a free guest account to book hotels across Nepal and manage everything about your stay in one place."
      features={GUEST_POINTS}
    >
      {otpFor ? (
        <>
          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Check your email</h1>
            <p className="text-gray-600 dark:text-gray-400">Enter the 6-digit code we sent to <strong className="[overflow-wrap:anywhere]">{otpFor}</strong></p>
          </div>
          {error && <p role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
          <form onSubmit={verify} className="space-y-6" noValidate>
            <div>
              <label htmlFor="signup-otp" className={labelClass}>Verification code</label>
              <input id="signup-otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp}
                onChange={(e) => { setOtp(e.target.value.replace(/\D/g, '')); setError(''); }}
                className={`${inputClass} pl-4 text-center tracking-[0.5em] text-lg`} placeholder="000000" autoFocus />
            </div>
            <button type="submit" disabled={loading} className={primaryClass}>
              {loading ? 'Checking…' : <>Create account <ArrowRight className="w-5 h-5" /></>}
            </button>
          </form>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-2 text-sm">
            <button type="button" onClick={() => { setOtpFor(''); setOtp(''); setError(''); }} className="min-h-[44px] inline-flex items-center gap-1 text-gray-600 hover:text-gray-900 dark:text-gray-400">
              <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Change details
            </button>
            <button type="button" onClick={resend} disabled={loading} className={linkClass}>Send a new code</button>
          </div>
        </>
      ) : (
        <>
          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Create your account</h1>
            <p className="text-gray-600 dark:text-gray-400">Book hotels across Nepal and manage your stay</p>
          </div>
          {notice && (
            <p role="status" className="mb-6 flex items-start gap-2 rounded-xl border border-teal-100 bg-teal-50 px-4 py-3 text-sm text-teal-800 dark:border-teal-900/40 dark:bg-teal-900/20 dark:text-teal-200">
              <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{notice}
            </p>
          )}
          {existing && (
            <div role="alert" className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
              <p className="font-semibold">This email already has a StayHaven account.</p>
              <button type="button" onClick={() => toLogin(existing)} className="mt-2 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-teal-600 px-4 font-semibold text-white hover:bg-teal-700">
                Sign in instead <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
          {error && <p role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

          {GOOGLE_ENABLED && (
            <>
              <div className="flex justify-center">
                <GoogleLogin onSuccess={onGoogle} onError={() => setError('Google sign-up failed. Please try again.')} text="signup_with" shape="pill" width="300" />
              </div>
              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center" aria-hidden="true"><div className="w-full border-t border-gray-200 dark:border-gray-700" /></div>
                <p className="relative flex justify-center text-sm"><span className="px-4 bg-white dark:bg-gray-900 text-gray-500 dark:text-gray-400">or sign up with email</span></p>
              </div>
            </>
          )}

          <form onSubmit={submit} className="space-y-5" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="signup-first" className={labelClass}>First name</label>
                <div className="relative">
                  <User className={iconClass} aria-hidden="true" />
                  <input id="signup-first" name="firstName" autoComplete="given-name" maxLength={60} value={form.firstName} onChange={change} className={inputClass} required />
                </div>
              </div>
              <div>
                <label htmlFor="signup-last" className={labelClass}>Last name</label>
                <div className="relative">
                  <User className={iconClass} aria-hidden="true" />
                  <input id="signup-last" name="lastName" autoComplete="family-name" maxLength={60} value={form.lastName} onChange={change} className={inputClass} required />
                </div>
              </div>
            </div>
            <div>
              <label htmlFor="signup-email" className={labelClass}>Email address</label>
              <div className="relative">
                <Mail className={iconClass} aria-hidden="true" />
                <input id="signup-email" type="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} maxLength={254}
                  value={form.email} onChange={change} placeholder="you@example.com" className={inputClass} required />
              </div>
            </div>
            <div>
              <label htmlFor="signup-password" className={labelClass}>Password</label>
              <div className="relative">
                <Lock className={iconClass} aria-hidden="true" />
                <input id="signup-password" type={showPassword ? 'text' : 'password'} name="password" autoComplete="new-password" maxLength={128}
                  value={form.password} onChange={change} className={`${inputClass} pr-14`} aria-describedby="signup-password-rules" required />
                <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
              <PasswordRules password={form.password} id="signup-password-rules" />
            </div>
            <label className="flex items-start gap-3 text-sm text-gray-600 dark:text-gray-400 cursor-pointer">
              <input type="checkbox" name="agree" checked={form.agree} onChange={change} className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 text-teal-600 focus:ring-teal-500" />
              <span>I agree to StayHaven's <Link to="/terms" target="_blank" className="font-medium text-teal-600 hover:underline">Terms of Service</Link> and <Link to="/privacy" target="_blank" className="font-medium text-teal-600 hover:underline">Privacy Policy</Link></span>
            </label>
            <button type="submit" disabled={loading} className={primaryClass}>
              {loading ? 'Sending code…' : <>Create account <ArrowRight className="w-5 h-5" /></>}
            </button>
          </form>

          <p className="mt-8 text-center text-sm text-gray-600 dark:text-gray-400">
            Already have an account?{' '}
            <button type="button" onClick={() => toLogin('')} className={linkClass}>Sign in</button>
          </p>
          <p className="mt-2 p-3 bg-teal-50 dark:bg-teal-900/20 rounded-xl border border-teal-100 dark:border-teal-900/40 text-xs text-gray-700 dark:text-gray-300 text-center">
            Hotel staff don't sign up here. Your manager sends you an invitation email.
          </p>
        </>
      )}

      <GoogleConfirmModal
        open={Boolean(google)}
        onClose={() => setGoogle(null)}
        onConfirm={confirmGoogle}
        name={google?.name}
        email={google?.email}
        picture={google?.picture}
        loading={loading}
      />
    </GuestAuthLayout>
  );
};

export default GuestRegister;
