import { useState } from "react";
import StaffVerification from "./StaffVerification";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Mail, Lock, Eye, EyeOff, ClipboardList, BarChart3, Bell, UserRound, ArrowRight } from "lucide-react";
import { toast } from "react-toastify";
import { GoogleLogin } from "@react-oauth/google";
import { staffLogin, staffGoogleLogin } from "../../../../core/api/services/staff.service";
import { useStaffAuth } from "../../../../core/context/StaffAuthContext";
import { staffHomeOf } from "../../../../core/routes/staffRoleRoutes";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import StaffAuthLayout from "./StaffAuthLayout";
import { StaffOrders } from "./illustration/StaffOrders";
import { fieldClass, fieldStyle, primaryClass, primaryStyle, headingStyle, alertClass, EMAIL_OK } from "./staffAuthUi";

const GOOGLE_ENABLED = Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);

const LOGIN_POINTS = [
  { icon: ClipboardList, title: "Real-time order management", text: "View and update guest orders instantly from any device." },
  { icon: BarChart3, title: "Track your performance", text: "Access your performance metrics and guest feedback." },
  { icon: Bell, title: "Instant notifications", text: "Receive alerts for new orders and important updates." },
];

/**
 * Staff sign-in for every hotel role and the StayHaven Admin.
 * Route: /staff/login (?email= fills the email; the guest login and the
 * password pages link here with it)
 */
const StaffLogin = () => {
  const navigate = useNavigate();
  const { login, staffUser, isLoading, logout } = useStaffAuth();
  usePageMeta({ title: "Staff sign in", description: "StayHaven staff portal sign in for hotel teams." });

  const [searchParams] = useSearchParams();
  const emailFromLink = (searchParams.get("email") || "").trim().slice(0, 254);

  const [formData, setFormData] = useState({
    email: EMAIL_OK.test(emailFromLink) ? emailFromLink : "",
    password: "",
  });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // A guest account signed in with the right password: say where to go instead.
  const [guestAccount, setGuestAccount] = useState(null);
  const [challenge, setChallenge] = useState(null);

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    if (error) setError("");
    if (guestAccount) setGuestAccount(null);
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const email = formData.email.trim();
    if (!email || !formData.password) {
      setError("Please enter your work email and password.");
      return;
    }

    await signIn(() => staffLogin(email, formData.password), email);
  };

  // Password and Google sign-in end the same way.
  const signIn = async (request, email = "") => {
    setLoading(true);
    setError("");
    setGuestAccount(null);
    try {
      const response = await request();
      if (response.mfa) {
        setFormData(prev => ({ ...prev, password: "" }));
        setChallenge(response.mfa);
        return;
      }
      if (response.success) {
        toast.success(`Welcome back, ${response.user.fullname}!`);
        login(response.user);
        // Only follow same-site paths from the server ("/x"), never "//host" or full URLs.
        if (typeof response.redirectPath === "string" && /^\/(?!\/)/.test(response.redirectPath)) {
          navigate(response.redirectPath);
        } else {
          navigate("/");
        }
      }
    } catch (err) {
      const data = err.response?.data;
      const status = err.response?.status;
      if (data?.code === "GUEST_ACCOUNT") {
        setGuestAccount({ message: data.message, email: data.email || email });
        return;
      }
      // The server's own message: wrong password, locked for 30 minutes,
      // deleted or suspended account, no hotel assigned yet.
      setError(
        data?.message ||
          (status === 429 ? "Too many attempts. Please wait a few minutes and try again."
            : !err.response ? "Cannot reach the server. Check your connection and try again."
              : "Login failed. Please check your credentials.")
      );
    } finally {
      setLoading(false);
    }
  };

  const onGoogle = (cred) => {
    if (!cred?.credential) { setError("Google sign-in did not complete. Please try again."); return; }
    signIn(() => staffGoogleLogin(cred.credential));
  };

  const typedEmail = formData.email.trim();
  const forgotHref = `/staff/forgot-password${EMAIL_OK.test(typedEmail) ? `?email=${encodeURIComponent(typedEmail)}` : ""}`;
  const signedInHome = staffUser ? staffHomeOf(staffUser) : null;

  // Already signed in within the 24-hour session window: go straight to the
  // dashboard (unless the user explicitly followed a link for a different email).
  const switchingEmail = Boolean(
    emailFromLink && staffUser?.email && emailFromLink.toLowerCase() !== String(staffUser.email).toLowerCase()
  );
  if (!isLoading && staffUser && signedInHome && !switchingEmail) {
    return <Navigate to={signedInHome} replace />;
  }

  if (challenge) return (
    <StaffAuthLayout title="Staff Portal" text="Protect your account" features={LOGIN_POINTS} scene={<StaffOrders />}>
      <StaffVerification challenge={challenge} onCancel={() => setChallenge(null)} onSuccess={data => signIn(() => data)} />
    </StaffAuthLayout>
  );
  return (
    <StaffAuthLayout
      title="Staff Portal"
      text="Manage orders, serve guests, deliver excellence."
      features={LOGIN_POINTS}
      scene={<StaffOrders />}
    >
      <div className="text-center" style={{ marginBottom: "32px" }}>
        <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>STAFF PORTAL</h1>
        <p className="text-gray-600" style={{ fontSize: "15px", marginBottom: "4px" }}>Sign in to your dashboard</p>
        <p className="text-gray-400" style={{ fontSize: "13px" }}>Access restricted to authorized personnel only.</p>
      </div>

      {/* Already signed in in this tab: offer the way back instead of a second sign-in */}
      {staffUser && signedInHome && (
        <div role="status" className="rounded-xl border border-teal-200 bg-teal-50 text-teal-900" style={{ padding: "12px 16px", marginBottom: "20px", fontSize: "14px" }}>
          <p>You're signed in as <strong className="[overflow-wrap:anywhere]">{staffUser.fullname || staffUser.email}</strong>.</p>
          <div className="flex flex-wrap items-center" style={{ gap: "4px 16px", marginTop: "4px" }}>
            <button type="button" onClick={() => navigate(signedInHome)} className="inline-flex items-center gap-1 font-semibold text-teal-700 hover:underline" style={{ minHeight: "44px" }}>
              Go to your dashboard<ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => logout()} className="font-medium text-gray-600 hover:text-gray-900" style={{ minHeight: "44px" }}>
              Sign out to switch account
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate>
        {error && <div role="alert" className={alertClass} style={{ padding: "12px 16px", marginBottom: "20px" }}>{error}</div>}

        {guestAccount && (
          <div role="alert" className="flex rounded-xl border border-amber-300 bg-amber-50 text-amber-900" style={{ padding: "16px", gap: "12px", marginBottom: "20px" }}>
            <UserRound className="w-5 h-5 shrink-0" style={{ marginTop: "2px" }} aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-semibold" style={{ fontSize: "14px" }}>{guestAccount.message}</p>
              <p className="[overflow-wrap:anywhere] opacity-80" style={{ fontSize: "14px", marginTop: "2px" }}>{guestAccount.email}</p>
              <Link
                to={`/guest/login?email=${encodeURIComponent(guestAccount.email)}`}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-600 px-4 font-semibold text-white hover:bg-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
                style={{ minHeight: "44px", fontSize: "14px", marginTop: "12px" }}
              >
                Go to guest login<ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>
            </div>
          </div>
        )}

        <div style={{ marginBottom: "20px" }}>
          <label htmlFor="staff-email" className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>Work Email</label>
          <div className="relative">
            <Mail className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
            <input
              id="staff-email"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={formData.email}
              onChange={handleInputChange}
              placeholder="Enter your work email"
              className={fieldClass}
              style={fieldStyle()}
              required
            />
          </div>
        </div>

        <div style={{ marginBottom: "12px" }}>
          <label htmlFor="staff-password" className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>Password</label>
          <div className="relative">
            <Lock className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
            <input
              id="staff-password"
              type={showPassword ? "text" : "password"}
              name="password"
              autoComplete="current-password"
              maxLength={128}
              value={formData.password}
              onChange={handleInputChange}
              placeholder="Enter your password"
              className={fieldClass}
              style={fieldStyle(48)}
              required
              autoFocus={Boolean(formData.email)}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              className="absolute top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 transition-colors duration-200 flex items-center justify-center"
              style={{ right: "2px", width: "44px", height: "44px" }}
            >
              {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>
        </div>

        <div className="flex justify-end" style={{ marginBottom: "20px" }}>
          <Link to={forgotHref} className="inline-flex items-center text-teal-600 font-medium hover:text-teal-700 hover:underline" style={{ fontSize: "14px", minHeight: "44px", padding: "0 4px" }}>
            Forgot password?
          </Link>
        </div>

        <button type="submit" disabled={loading} className={primaryClass} style={primaryStyle}>
          {loading ? (
            <><span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" aria-hidden="true" />Signing in...</>
          ) : (
            "Sign In to Dashboard"
          )}
        </button>
      </form>

      {GOOGLE_ENABLED && (
        <>
          <div className="relative" style={{ margin: "20px 0" }}>
            <div className="absolute inset-0 flex items-center" aria-hidden="true"><div className="w-full border-t border-gray-200" /></div>
            <p className="relative flex justify-center"><span className="bg-white lg:bg-[#F8F9FB] text-gray-500" style={{ padding: "0 12px", fontSize: "13px" }}>or</span></p>
          </div>
          <div className="flex justify-center">
            <GoogleLogin onSuccess={onGoogle} onError={() => setError("Google sign-in failed. Please try again.")} text="signin_with" shape="pill" width="300" />
          </div>
        </>
      )}

      <div className="text-center" style={{ marginTop: "32px" }}>
        <p className="text-gray-500" style={{ fontSize: "14px" }}>
          Don't have staff credentials? Ask your hotel administrator to invite you.
        </p>
        <p className="text-gray-400" style={{ fontSize: "12px", marginTop: "8px" }}>
          Looking to book a stay?{" "}
          <Link to="/" className="inline-flex items-center text-teal-600 hover:underline" style={{ minHeight: "44px", padding: "0 4px" }}>
            Go to the guest site
          </Link>
        </p>
      </div>
    </StaffAuthLayout>
  );
};

export default StaffLogin;
