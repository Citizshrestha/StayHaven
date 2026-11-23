import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Lock, Eye, EyeOff, CheckCircle2, LinkIcon, ArrowLeft } from "lucide-react";
import { checkResetToken, resetPassword } from "../../../../core/api/services/staffAccount.service";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import StaffAuthLayout from "./StaffAuthLayout";
import { StaffRecovery } from "./illustration/StaffRecovery";
import PasswordRules from "../shared/PasswordRules.jsx";
import { passwordMeetsRules, serverPasswordError } from "../shared/passwordRules";
import { fieldClass, fieldStyle, primaryClass, primaryStyle, headingStyle, alertClass, RECOVERY_POINTS } from "./staffAuthUi";

const TOKEN_SHAPE = /^[a-f0-9]{64}$/i;

/**
 * Staff password reset from the emailed link. Checks the link first, so an
 * expired one says so before anyone types a password.
 * Route: /staff/reset-password/:token
 */
const StaffResetPassword = () => {
  usePageMeta({ title: "Set a new password", description: "Choose a new StayHaven staff password." });
  const navigate = useNavigate();
  const { token } = useParams();
  // checking | ready | invalid | done
  const [stage, setStage] = useState(() => (TOKEN_SHAPE.test(token || "") ? "checking" : "invalid"));
  const [linkMessage, setLinkMessage] = useState("This reset link is not valid.");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!TOKEN_SHAPE.test(token || "")) return undefined;
    let live = true;
    checkResetToken(token)
      .then((res) => {
        if (!live) return;
        if (res.valid) {
          setEmail(res.email || "");
          setStage("ready");
        } else {
          setLinkMessage(res.message || "This reset link has expired or was already used.");
          setStage("invalid");
        }
      })
      // Can't check (offline, rate limit): let them try; saving reports the real reason.
      .catch(() => { if (live) setStage("ready"); });
    return () => { live = false; };
  }, [token]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!passwordMeetsRules(password)) {
      setError("Your new password needs everything on the list below.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords are different. Type the same password twice.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await resetPassword(token, password);
      if (res.email) setEmail(res.email);
      setStage("done");
    } catch (err) {
      const data = err.response?.data;
      if (data?.code === "RESET_LINK_EXPIRED" || /^ACCOUNT_/.test(data?.code || "")) {
        setLinkMessage(data.message);
        setStage("invalid");
      } else {
        setError(serverPasswordError(err, "We could not save your new password. Please try again."));
      }
    } finally {
      setLoading(false);
    }
  };

  const loginHref = `/staff/login${email ? `?email=${encodeURIComponent(email)}` : ""}`;

  let body;
  if (stage === "checking") {
    body = (
      <div className="text-center" role="status" style={{ padding: "40px 0" }}>
        <span className="inline-block w-8 h-8 border-[3px] border-teal-500 border-t-transparent rounded-full animate-spin" aria-hidden="true" />
        <p className="text-gray-600" style={{ fontSize: "15px", marginTop: "16px" }}>Checking your reset link...</p>
      </div>
    );
  } else if (stage === "invalid") {
    body = (
      <div className="text-center">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center" style={{ marginBottom: "20px" }}>
          <LinkIcon className="w-7 h-7" aria-hidden="true" />
        </div>
        <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>This link can't be used</h1>
        <p className="text-gray-600" style={{ fontSize: "15px", marginBottom: "28px" }}>
          {linkMessage} Reset links work once, for 1 hour. Request a new one below.
        </p>
        <button type="button" onClick={() => navigate("/staff/forgot-password")} className={primaryClass} style={primaryStyle}>
          Request a new link
        </button>
      </div>
    );
  } else if (stage === "done") {
    body = (
      <div className="text-center">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-teal-50 text-teal-600 flex items-center justify-center" style={{ marginBottom: "20px" }}>
          <CheckCircle2 className="w-7 h-7" aria-hidden="true" />
        </div>
        <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>Password updated</h1>
        <p className="text-gray-600" style={{ fontSize: "15px", marginBottom: "28px" }}>
          Sign in with your new password. Every device that used the old one has been signed out.
        </p>
        <button type="button" onClick={() => navigate(loginHref, { replace: true })} className={primaryClass} style={primaryStyle}>
          Sign In to Dashboard
        </button>
      </div>
    );
  } else {
    body = (
      <>
        <div className="text-center" style={{ marginBottom: "28px" }}>
          <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>Set a new password</h1>
          <p className="text-gray-600" style={{ fontSize: "15px" }}>
            {email ? <>For <span className="font-semibold text-gray-900 [overflow-wrap:anywhere]">{email}</span></> : "Choose a strong password for your staff account."}
          </p>
        </div>
        <form onSubmit={handleSubmit} noValidate>
          {error && <p role="alert" className={alertClass} style={{ padding: "12px 16px", marginBottom: "20px" }}>{error}</p>}
          {/* Lets password managers save the new password against the right account. */}
          <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
          <div style={{ marginBottom: "20px" }}>
            <label htmlFor="staff-new-password" className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>New Password</label>
            <div className="relative">
              <Lock className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
              <input
                id="staff-new-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                maxLength={128}
                value={password}
                onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }}
                placeholder="Enter a new password"
                className={fieldClass}
                style={fieldStyle(48)}
                aria-describedby="staff-password-rules"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide passwords" : "Show passwords"}
                aria-pressed={showPassword}
                className="absolute top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 flex items-center justify-center"
                style={{ right: "2px", width: "44px", height: "44px" }}
              >
                {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
            <PasswordRules id="staff-password-rules" password={password} />
          </div>
          <div style={{ marginBottom: "24px" }}>
            <label htmlFor="staff-confirm-password" className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>Type it again</label>
            <div className="relative">
              <Lock className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
              <input
                id="staff-confirm-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                maxLength={128}
                value={confirm}
                onChange={(e) => { setConfirm(e.target.value); if (error) setError(""); }}
                placeholder="Repeat the new password"
                className={fieldClass}
                style={fieldStyle()}
                aria-invalid={confirm.length > 0 && confirm !== password}
              />
            </div>
            {confirm.length > 0 && confirm !== password && (
              <p className="text-red-600" style={{ fontSize: "13px", marginTop: "8px" }}>The two passwords are different.</p>
            )}
          </div>
          <button type="submit" disabled={loading} className={primaryClass} style={primaryStyle}>
            {loading ? (<><span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" aria-hidden="true" />Saving...</>) : "Save new password"}
          </button>
        </form>
      </>
    );
  }

  return (
    <StaffAuthLayout
      title="Reset Your Password"
      text="Choose a strong password to secure your account."
      features={RECOVERY_POINTS}
      scene={<StaffRecovery />}
    >
      {body}
      {stage !== "done" && (
        <div className="text-center" style={{ marginTop: "28px" }}>
          <Link to={loginHref} className="inline-flex items-center gap-2 font-semibold text-teal-600 hover:text-teal-700" style={{ minHeight: "44px", fontSize: "14px" }}>
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />Back to sign in
          </Link>
        </div>
      )}
    </StaffAuthLayout>
  );
};

export default StaffResetPassword;
