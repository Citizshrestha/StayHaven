import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Mail, MailCheck, ArrowLeft, RotateCw } from "lucide-react";
import { forgotPassword } from "../../../../core/api/services/staffAccount.service";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import StaffAuthLayout from "./StaffAuthLayout";
import { StaffRecovery } from "./illustration/StaffRecovery";
import { fieldClass, fieldStyle, primaryClass, primaryStyle, headingStyle, alertClass, infoClass, EMAIL_OK, requestError, RECOVERY_POINTS } from "./staffAuthUi";


const RESEND_WAIT = 60;

/**
 * Staff "Forgot password": emails a one-time reset link (/staff/reset-password/:token).
 * Route: /staff/forgot-password (?email= fills the field)
 */
const StaffForgotPassword = () => {
  usePageMeta({ title: "Staff password reset", description: "Reset your StayHaven staff password." });
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState(() => {
    const fromLink = (searchParams.get("email") || "").trim().slice(0, 254);
    return EMAIL_OK.test(fromLink) ? fromLink : "";
  });
  const [sentTo, setSentTo] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const send = async (address) => {
    setLoading(true);
    setError("");
    try {
      await forgotPassword(address);
      setSentTo(address);
      setWait(RESEND_WAIT);
      return true;
    } catch (err) {
      setError(requestError(err, "We could not send the link. Please try again."));
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!EMAIL_OK.test(clean)) {
      setError("Enter your work email address.");
      return;
    }
    setNotice("");
    await send(clean);
  };

  const handleResend = async () => {
    if (wait > 0 || loading) return;
    if (await send(sentTo)) setNotice("We sent a new link. Use the newest email; older links stop working.");
  };

  return (
    <StaffAuthLayout
      title="Password Recovery"
      text="We'll help you get back into your account securely."
      features={RECOVERY_POINTS}
      scene={<StaffRecovery />}
    >
      {sentTo ? (
        <div className="text-center">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-teal-50 text-teal-600 flex items-center justify-center" style={{ marginBottom: "20px" }}>
            <MailCheck className="w-7 h-7" aria-hidden="true" />
          </div>
          <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>Check your work email</h1>
          <p className="text-gray-600" style={{ fontSize: "15px" }}>
            If a staff account uses <strong className="text-gray-900 [overflow-wrap:anywhere]">{sentTo}</strong>, we sent it a link to reset the password. The link works for 1 hour.
          </p>
          {notice && <p role="status" className={infoClass} style={{ padding: "12px 16px", marginTop: "20px" }}>{notice}</p>}
          {error && <p role="alert" className={alertClass} style={{ padding: "12px 16px", marginTop: "20px" }}>{error}</p>}
          <div className="flex flex-col items-center" style={{ marginTop: "24px", gap: "4px" }}>
            <button
              type="button"
              onClick={handleResend}
              disabled={wait > 0 || loading}
              className="inline-flex items-center gap-2 font-semibold text-teal-600 hover:text-teal-700 disabled:text-gray-400 disabled:cursor-not-allowed"
              style={{ minHeight: "44px", fontSize: "14px" }}
            >
              <RotateCw className="w-4 h-4" aria-hidden="true" />
              {wait > 0 ? `Send the link again in ${wait}s` : "Send the link again"}
            </button>
            <button
              type="button"
              onClick={() => { setEmail(sentTo); setSentTo(""); setNotice(""); setError(""); }}
              className="font-medium text-gray-600 hover:text-teal-700"
              style={{ minHeight: "44px", fontSize: "14px" }}
            >
              Use a different email
            </button>
          </div>
          <p className="text-gray-500" style={{ fontSize: "13px", marginTop: "8px" }}>No email after a few minutes? Check your spam folder, or ask your hotel admin to send you a reset link.</p>
        </div>
      ) : (
        <>
          <div className="text-center" style={{ marginBottom: "32px" }}>
            <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>Forgot password?</h1>
            <p className="text-gray-600" style={{ fontSize: "15px" }}>Enter your work email and we'll send you a link to set a new password.</p>
          </div>
          <form onSubmit={handleSubmit} noValidate>
            {error && <p role="alert" className={alertClass} style={{ padding: "12px 16px", marginBottom: "20px" }}>{error}</p>}
            <div style={{ marginBottom: "24px" }}>
              <label htmlFor="staff-forgot-email" className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>Work Email</label>
              <div className="relative">
                <Mail className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
                <input
                  id="staff-forgot-email"
                  type="email"
                  name="email"
                  autoComplete="username"
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={254}
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); if (error) setError(""); }}
                  placeholder="Enter your work email"
                  className={fieldClass}
                  style={fieldStyle()}
                  aria-invalid={!!error}
                  autoFocus
                />
              </div>
            </div>
            <button type="submit" disabled={loading} className={primaryClass} style={primaryStyle}>
              {loading ? (<><span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" aria-hidden="true" />Sending...</>) : (<><Mail className="w-4 h-4" aria-hidden="true" />Send Reset Link</>)}
            </button>
          </form>
        </>
      )}

      <div className="text-center" style={{ marginTop: "28px" }}>
        <Link
          to={`/staff/login${(sentTo || EMAIL_OK.test(email.trim())) ? `?email=${encodeURIComponent(sentTo || email.trim())}` : ""}`}
          className="inline-flex items-center gap-2 font-semibold text-teal-600 hover:text-teal-700"
          style={{ minHeight: "44px", fontSize: "14px" }}
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />Back to sign in
        </Link>
        <p className="text-gray-400" style={{ fontSize: "12px", marginTop: "8px" }}>
          Booked a stay as a guest?{" "}
          <Link to={`/forgot-password${EMAIL_OK.test(email.trim()) ? `?email=${encodeURIComponent(email.trim())}` : ""}`} className="text-teal-600 hover:underline">
            Reset your guest password
          </Link>
        </p>
      </div>
    </StaffAuthLayout>
  );
};

export default StaffForgotPassword;
