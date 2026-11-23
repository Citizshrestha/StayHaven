import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Lock, Eye, EyeOff, ArrowRight, ArrowLeft, CheckCircle2, MailWarning, RotateCw } from 'lucide-react';
import { verifyResetPasswordOtp, resetPassword, sendResetPasswordOtp } from '../../../../core/api/services/auth.service';
import { usePageMeta } from '../../hotels/lib/pageMeta';
import GuestAuthLayout from './GuestAuthLayout';
import PasswordRules from '../shared/PasswordRules.jsx';
import { passwordMeetsRules, serverPasswordError } from '../shared/passwordRules';
import { EMAIL_OK, RESET_POINTS, RESEND_WAIT_SECONDS, readResetSession, saveResetSession, clearResetSession } from './passwordResetSession';

const inputClass = 'w-full pl-12 pr-14 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition-all text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 text-base leading-6';
const primaryClass = 'w-full py-3 bg-linear-to-r from-teal-500 via-emerald-500 to-cyan-500 hover:from-teal-600 hover:via-emerald-600 hover:to-cyan-600 text-white font-semibold rounded-xl transition-all duration-300 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center justify-center gap-2';

const Spinner = () => <span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" aria-hidden="true" />;

const Alert = ({ children, tone = 'error' }) => (
  <p
    role={tone === 'error' ? 'alert' : 'status'}
    className={`rounded-xl border px-4 py-3 text-sm font-medium ${tone === 'error'
      ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300'
      : 'border-teal-100 bg-teal-50 text-teal-800 dark:border-teal-900/40 dark:bg-teal-900/20 dark:text-teal-200'}`}
  >
    {children}
  </p>
);

// "Step 1 of 2": the code, then the new password. A real sequence, so it's numbered.
const Steps = ({ step }) => (
  <ol className="flex items-center justify-center gap-3 mb-6 text-xs font-semibold" aria-label="Progress">
    {['Code', 'New password'].map((label, i) => {
      const n = i + 1;
      const state = n < step ? 'done' : n === step ? 'now' : 'next';
      return (
        <li key={label} className="flex items-center gap-2" aria-current={state === 'now' ? 'step' : undefined}>
          {i > 0 && <span className="w-8 h-px bg-gray-200 dark:bg-gray-700" aria-hidden="true" />}
          <span className={`w-6 h-6 rounded-full flex items-center justify-center ${state === 'next' ? 'bg-gray-100 text-gray-500 dark:bg-gray-800' : 'bg-teal-600 text-white'}`}>
            {state === 'done' ? '✓' : n}
          </span>
          <span className={state === 'next' ? 'text-gray-400' : 'text-gray-800 dark:text-gray-200'}>{label}</span>
        </li>
      );
    })}
  </ol>
);

/**
 * Guest password reset, after /forgot-password sent a code: enter the code,
 * choose a new password, then sign in. Route: /reset-password
 */
const ResetPassword = () => {
  usePageMeta({ title: 'Reset password', description: 'Choose a new StayHaven password.' });
  const navigate = useNavigate();
  const location = useLocation();
  const [email] = useState(() => {
    const fromState = location.state?.email;
    if (typeof fromState === 'string' && EMAIL_OK.test(fromState)) return fromState;
    return readResetSession()?.email || '';
  });
  const devHint = typeof location.state?.devHint === 'string' ? location.state.devHint : '';

  const [step, setStep] = useState(1); // 1 code, 2 password, 3 done
  const [code, setCode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [wait, setWait] = useState(() => {
    const sentAt = readResetSession()?.sentAt;
    const left = sentAt ? RESEND_WAIT_SECONDS - Math.floor((Date.now() - sentAt) / 1000) : 0;
    return Math.max(0, Math.min(RESEND_WAIT_SECONDS, left));
  });
  const codeRef = useRef(null);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const failMessage = (err, fallback) => {
    const status = err.response?.status;
    return err.response?.data?.message
      || (status === 429 ? 'Too many attempts. Please wait 15 minutes and try again.'
        : !err.response ? 'Cannot reach the server. Check your connection and try again.' : fallback);
  };

  const handleCode = async (e) => {
    e.preventDefault();
    const clean = code.replace(/\D/g, '');
    if (clean.length !== 6) {
      setError('Enter the 6-digit code from the email.');
      codeRef.current?.focus();
      return;
    }
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const response = await verifyResetPasswordOtp(email, clean);
      setResetToken(response.resetToken);
      setStep(2);
    } catch (err) {
      setError(failMessage(err, 'That code did not work. Please try again.'));
      setCode('');
      codeRef.current?.focus();
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (wait > 0 || loading) return;
    setLoading(true);
    setError('');
    try {
      await sendResetPasswordOtp(email);
      saveResetSession(email);
      setWait(RESEND_WAIT_SECONDS);
      setCode('');
      setNotice(`We sent a new code to ${email}. Use the newest email; older codes stop working.`);
    } catch (err) {
      setError(failMessage(err, 'We could not send a new code. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const handlePassword = async (e) => {
    e.preventDefault();
    if (!passwordMeetsRules(password)) {
      setError('Your new password needs everything on the list below.');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords are different. Type the same password twice.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await resetPassword(email, password, resetToken);
      clearResetSession();
      setStep(3);
    } catch (err) {
      const message = serverPasswordError(err, 'We could not save your new password. Please try again.');
      // The code-proof expired or was used: the person has to get a new code.
      if (/verify your OTP|expired|already used/i.test(message)) {
        setStep(1);
        setResetToken('');
        setError('Your code has expired. Request a new code to continue.');
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  };

  const layoutProps = {
    heading: 'Get back into your account',
    intro: "Forgot your password? It happens. Three short steps and you're back to your bookings.",
    features: RESET_POINTS,
  };

  // Opened directly, or the tab lost the email: nothing to verify against.
  if (!email) {
    return (
      <GuestAuthLayout {...layoutProps}>
        <div className="text-center">
          <div className="mx-auto mb-5 w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center dark:bg-amber-500/10">
            <MailWarning className="w-7 h-7" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Start with your email</h1>
          <p className="text-gray-600 dark:text-gray-400 mb-8">To reset your password, we first need to send a code to your email.</p>
          <button type="button" onClick={() => navigate('/forgot-password')} className={primaryClass}>
            Send me a code<ArrowRight className="w-5 h-5" aria-hidden="true" />
          </button>
          <p className="mt-6 text-sm">
            <Link to="/guest/login" className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-teal-600 hover:text-teal-700">
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />Back to sign in
            </Link>
          </p>
        </div>
      </GuestAuthLayout>
    );
  }

  if (step === 3) {
    return (
      <GuestAuthLayout {...layoutProps}>
        <div className="text-center">
          <div className="mx-auto mb-5 w-14 h-14 rounded-2xl bg-teal-50 text-teal-600 flex items-center justify-center dark:bg-teal-500/10">
            <CheckCircle2 className="w-7 h-7" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Password updated</h1>
          <p className="text-gray-600 dark:text-gray-400 mb-8">Sign in with your new password. Anywhere else you were signed in has been signed out.</p>
          <button type="button" onClick={() => navigate(`/guest/login?email=${encodeURIComponent(email)}`, { replace: true })} className={primaryClass}>
            Sign in<ArrowRight className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
      </GuestAuthLayout>
    );
  }

  return (
    <GuestAuthLayout {...layoutProps}>
      <Steps step={step} />

      {step === 1 ? (
        <>
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Check your email</h1>
            <p className="text-gray-600 dark:text-gray-400">
              If an account uses <strong className="font-semibold text-gray-900 dark:text-gray-100 [overflow-wrap:anywhere]">{email}</strong>, we sent it a 6-digit code. It works for 15 minutes.
            </p>
          </div>
          <form onSubmit={handleCode} className="space-y-5" noValidate>
            {devHint && <Alert tone="info">{devHint}</Alert>}
            {notice && <Alert tone="info">{notice}</Alert>}
            {error && <Alert>{error}</Alert>}
            <div>
              <label htmlFor="reset-code" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">6-digit code</label>
              <input
                ref={codeRef}
                id="reset-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                value={code}
                onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); if (error) setError(''); }}
                placeholder="••••••"
                className="w-full py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent text-center text-2xl font-semibold tracking-[0.5em] text-gray-900 dark:text-gray-100 placeholder-gray-300"
                aria-invalid={!!error}
                autoFocus
              />
            </div>
            <button type="submit" disabled={loading || code.length !== 6} className={primaryClass}>
              {loading ? <><Spinner />Checking...</> : <>Continue<ArrowRight className="w-5 h-5" aria-hidden="true" /></>}
            </button>
          </form>
          <div className="mt-6 flex flex-col items-center gap-1 text-sm text-gray-600 dark:text-gray-400">
            <button
              type="button"
              onClick={handleResend}
              disabled={wait > 0 || loading}
              className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-teal-600 hover:text-teal-700 disabled:text-gray-400 disabled:cursor-not-allowed"
            >
              <RotateCw className="w-4 h-4" aria-hidden="true" />
              {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
            </button>
            <Link to={`/forgot-password?email=${encodeURIComponent(email)}`} className="inline-flex min-h-[44px] items-center font-medium text-gray-600 hover:text-teal-700 dark:text-gray-400">
              Use a different email
            </Link>
          </div>
          <p className="mt-2 text-center text-xs text-gray-500 dark:text-gray-400">No email after a few minutes? Check your spam folder.</p>
        </>
      ) : (
        <>
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Choose a new password</h1>
            <p className="text-gray-600 dark:text-gray-400">For <span className="font-semibold text-gray-900 dark:text-gray-100 [overflow-wrap:anywhere]">{email}</span></p>
          </div>
          <form onSubmit={handlePassword} className="space-y-5" noValidate>
            {error && <Alert>{error}</Alert>}
            {/* Lets password managers save the new password against the right account. */}
            <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
            <div>
              <label htmlFor="reset-new" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">New password</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 z-10" aria-hidden="true" />
                <input
                  id="reset-new"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  maxLength={128}
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); if (error) setError(''); }}
                  placeholder="Enter a new password"
                  className={inputClass}
                  aria-describedby="reset-rules"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide passwords' : 'Show passwords'}
                  aria-pressed={showPassword}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
              <PasswordRules id="reset-rules" password={password} />
            </div>
            <div>
              <label htmlFor="reset-confirm" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Type it again</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 z-10" aria-hidden="true" />
                <input
                  id="reset-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  maxLength={128}
                  value={confirm}
                  onChange={(e) => { setConfirm(e.target.value); if (error) setError(''); }}
                  placeholder="Repeat the new password"
                  className={inputClass}
                  aria-invalid={confirm.length > 0 && confirm !== password}
                />
              </div>
              {confirm.length > 0 && confirm !== password && (
                <p className="mt-2 text-sm text-red-600 dark:text-red-400">The two passwords are different.</p>
              )}
            </div>
            <button type="submit" disabled={loading} className={primaryClass}>
              {loading ? <><Spinner />Saving...</> : 'Save new password'}
            </button>
          </form>
        </>
      )}

      <p className="mt-8 text-center text-sm">
        <Link to="/guest/login" className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-teal-600 hover:text-teal-700">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />Back to sign in
        </Link>
      </p>
    </GuestAuthLayout>
  );
};

export default ResetPassword;
