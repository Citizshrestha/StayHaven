import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Mail, ArrowRight, ArrowLeft } from 'lucide-react';
import { sendResetPasswordOtp } from '../../../../core/api/services/auth.service';
import { usePageMeta } from '../../hotels/lib/pageMeta';
import GuestAuthLayout from './GuestAuthLayout';
import { EMAIL_OK, RESET_POINTS, readResetSession, saveResetSession } from './passwordResetSession';


const inputClass = 'w-full pl-12 pr-4 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition-all text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 text-base leading-6';
const primaryClass = 'w-full py-3 bg-linear-to-r from-teal-500 via-emerald-500 to-cyan-500 hover:from-teal-600 hover:via-emerald-600 hover:to-cyan-600 text-white font-semibold rounded-xl transition-all duration-300 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center justify-center gap-2';

/**
 * Guest "Forgot password": asks for the email and sends a 6-digit code, then
 * continues on /reset-password. Route: /forgot-password (?email= fills the field).
 */
const ForgotPassword = () => {
  usePageMeta({ title: 'Forgot password', description: 'Reset your StayHaven password.' });
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState(() => {
    const fromLink = (searchParams.get('email') || '').trim().slice(0, 254);
    if (EMAIL_OK.test(fromLink)) return fromLink;
    return readResetSession()?.email || '';
  });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!EMAIL_OK.test(clean)) {
      setError('Enter the email address you sign in with.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await sendResetPasswordOtp(clean);
      saveResetSession(clean);
      navigate('/reset-password', { state: { email: clean, devHint: response.emailDelivered === false ? response.message : '' } });
    } catch (err) {
      const status = err.response?.status;
      setError(err.response?.data?.message
        || (status === 429 ? 'Too many requests. Please wait 15 minutes and try again.'
          : !err.response ? 'Cannot reach the server. Check your connection and try again.'
            : 'We could not send the code. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <GuestAuthLayout
      heading="Get back into your account"
      intro="Forgot your password? It happens. Three short steps and you're back to your bookings."
      features={RESET_POINTS}
    >
      <div className="text-center mb-8">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Forgot your password?</h1>
        <p className="text-gray-600 dark:text-gray-400">Enter the email you sign in with and we'll send you a 6-digit code.</p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </p>
        )}
        <div>
          <label htmlFor="forgot-email" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Email Address</label>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 z-10" aria-hidden="true" />
            <input
              id="forgot-email"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={email}
              onChange={(e) => { setEmail(e.target.value); if (error) setError(''); }}
              placeholder="Enter your email"
              className={inputClass}
              aria-invalid={!!error}
              autoFocus
            />
          </div>
        </div>

        <button type="submit" disabled={loading} className={primaryClass}>
          {loading ? (
            <><span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" aria-hidden="true" />Sending code...</>
          ) : (
            <>Send code<ArrowRight className="w-5 h-5" aria-hidden="true" /></>
          )}
        </button>
      </form>

      <p className="mt-8 text-center text-sm text-gray-600 dark:text-gray-400">
        <Link to="/guest/login" className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-teal-600 hover:text-teal-700">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />Back to sign in
        </Link>
      </p>
      <p className="mt-4 p-3 bg-teal-50 dark:bg-teal-900/20 rounded-xl border border-teal-100 dark:border-teal-900/40 text-xs text-gray-700 dark:text-gray-300 text-center">
        Hotel staff?{' '}
        <Link to="/staff/forgot-password" className="font-semibold text-teal-700 hover:underline dark:text-teal-300">Reset your password from the staff login</Link>.
      </p>
    </GuestAuthLayout>
  );
};

export default ForgotPassword;
