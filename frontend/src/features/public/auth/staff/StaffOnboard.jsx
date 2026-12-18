import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { GoogleLogin } from "@react-oauth/google";
import { toast } from "react-toastify";
import { Mail, Lock, Eye, EyeOff, User, Building2, BadgeCheck, CalendarClock, ArrowRight, LinkIcon, Users, KeyRound } from "lucide-react";
import {
  verifyStaffInvite,
  acceptInviteWithPassword,
  acceptInviteWithGoogle,
  acceptInviteAsExistingUser,
} from "../../../../core/api/services/staff.service";
import { logout as guestLogout } from "../../../../core/api/services/auth.service";
import { useStaffAuth } from "../../../../core/context/StaffAuthContext";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import StaffAuthLayout from "./StaffAuthLayout";
import StaffVerification from "./StaffVerification";
import { StaffOrders } from "./illustration/StaffOrders";
import PasswordRules from "../shared/PasswordRules.jsx";
import { passwordMeetsRules, serverPasswordError } from "../shared/passwordRules";
import { fieldClass, fieldStyle, primaryClass, primaryStyle, headingStyle, alertClass, infoClass } from "./staffAuthUi";

const GOOGLE_ENABLED = Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
const TOKEN_OK = /^[a-f0-9]{32,128}$/i;

const JOIN_POINTS = [
  { icon: Users, title: "Join your hotel's team", text: "Your manager has already set your role and hotel." },
  { icon: KeyRound, title: "Google or a password", text: "Sign in the way you like. Google must be the invited email." },
  { icon: BadgeCheck, title: "Straight to work", text: "You land on your dashboard as soon as you accept." },
];

const roleLabel = (role) => {
  const r = String(role || "").toLowerCase();
  if (r === "chief") return "Kitchen staff";
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : "Staff member";
};

const PROBLEM_TITLES = {
  INVITE_EXPIRED: "This invitation has expired",
  INVITE_USED: "This invitation can't be used again",
  INVITE_INVALID: "This invitation link isn't complete",
  INVITE_HOTEL_GONE: "This hotel is no longer on StayHaven",
};

/**
 * Accepting a staff invitation. Route: /staff/onboard?token=...
 * - a new person sets up their account with Google or a password;
 * - an existing guest account accepts with one click when signed in on this
 *   device, else by signing in (Google or their password).
 */
const StaffOnboard = () => {
  usePageMeta({ title: "Accept your invitation", description: "Join your hotel's team on StayHaven." });
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = (searchParams.get("token") || "").trim();
  const { login, staffUser } = useStaffAuth();
  const [challenge, setChallenge] = useState(null);

  const [state, setState] = useState({ loading: true, invite: null, viewer: null, problem: null });
  const [fullname, setFullname] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null); // { message, tone }

  const load = useCallback(async () => {
    if (!TOKEN_OK.test(token)) {
      setState({ loading: false, invite: null, viewer: null, problem: { code: "INVITE_INVALID", message: "Open the whole link from your invitation email. If it still doesn't work, ask your manager to resend it." } });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await verifyStaffInvite(token);
      setState({ loading: false, invite: data.invite, viewer: data.viewer, problem: null });
      setFullname((name) => name || data.invite.fullname || "");
    } catch (err) {
      const body = err.response?.data;
      setState({
        loading: false, invite: null, viewer: null,
        problem: { code: body?.code || "NETWORK", message: body?.message || (!err.response ? "Cannot reach StayHaven right now. Check your connection and try again." : "This invitation can't be opened.") },
      });
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const finish = (data) => {
    if (data.mfa) {
      setPassword("");
      setConfirm("");
      setChallenge(data.mfa);
      return;
    }
    login(data.user);
    toast.success(`Welcome to ${state.invite?.hotel?.name || "the team"}!`);
    const path = typeof data.redirectPath === "string" && /^\/(?!\/)/.test(data.redirectPath) ? data.redirectPath : "/staff/login";
    // Let React apply the staff session before the protected route checks it.
    setTimeout(() => navigate(path, { replace: true }), 0);
  };

  const fail = (err, fallback) => {
    const body = err.response?.data;
    if (["INVITE_USED", "INVITE_EXPIRED", "INVITE_HOTEL_GONE"].includes(body?.code)) {
      setState({ loading: false, invite: null, viewer: null, problem: { code: body.code, message: body.message } });
      return;
    }
    setError({ message: serverPasswordError(err, fallback), tone: body?.code === "GUEST_HAS_STAY" ? "info" : "error" });
  };

  const run = async (action, fallback) => {
    setBusy(true);
    setError(null);
    try {
      finish(await action());
    } catch (err) {
      fail(err, fallback);
    } finally {
      setBusy(false);
    }
  };

  const invite = state.invite;
  const isGuestInvite = invite?.kind === "guest";
  const signedInAsInvitee = Boolean(state.viewer?.isInvitee);
  const signedInAsOther = Boolean(state.viewer && !state.viewer.isInvitee);
  const otherStaffInTab = staffUser && invite && String(staffUser.email || "").toLowerCase() !== invite.email;

  const onGoogle = (cred) => {
    if (!cred?.credential) { setError({ message: "Google sign-in did not complete. Please try again.", tone: "error" }); return; }
    run(() => acceptInviteWithGoogle(token, cred.credential), "Google sign-in failed. Please try again.");
  };

  const onSetUp = (e) => {
    e.preventDefault();
    if (fullname.trim().length < 2) { setError({ message: "Enter your full name.", tone: "error" }); return; }
    if (!passwordMeetsRules(password)) { setError({ message: "Your password doesn't meet all the rules below yet.", tone: "error" }); return; }
    if (password !== confirm) { setError({ message: "The two passwords don't match.", tone: "error" }); return; }
    run(() => acceptInviteWithPassword(token, password, fullname.trim()), "Could not set up your account. Please try again.");
  };

  const onExistingSignIn = (e) => {
    e.preventDefault();
    if (!password) { setError({ message: "Enter your StayHaven password.", tone: "error" }); return; }
    run(() => acceptInviteAsExistingUser(token, password), "Could not accept the invitation. Please try again.");
  };

  const switchAccount = async () => {
    setBusy(true);
    try { await guestLogout(); } catch { /* signed out locally either way */ }
    setBusy(false);
    load();
  };

  // ---- Layout pieces ----
  const googleBlock = GOOGLE_ENABLED && (
    <>
      <div className="flex justify-center" style={{ marginBottom: "4px" }}>
        <GoogleLogin onSuccess={onGoogle} onError={() => setError({ message: "Google sign-in failed. Please try again.", tone: "error" })} text="continue_with" shape="pill" width="300" />
      </div>
      <p className="text-center text-gray-500" style={{ fontSize: "12px", marginBottom: "16px" }}>Use the Google account for {invite?.email}</p>
      <div className="relative" style={{ margin: "8px 0 20px" }}>
        <div className="absolute inset-0 flex items-center" aria-hidden="true"><div className="w-full border-t border-gray-200" /></div>
        <p className="relative flex justify-center"><span className="bg-white lg:bg-[#F8F9FB] text-gray-500" style={{ padding: "0 12px", fontSize: "13px" }}>{isGuestInvite ? "or use your password" : "or set a password"}</span></p>
      </div>
    </>
  );

  const passwordField = (id, label, value, setValue, autoComplete, describedBy) => (
    <div style={{ marginBottom: "16px" }}>
      <label htmlFor={id} className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>{label}</label>
      <div className="relative">
        <Lock className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
        <input id={id} type={showPassword ? "text" : "password"} autoComplete={autoComplete} maxLength={128} value={value}
          onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
          className={fieldClass} style={fieldStyle(48)} aria-describedby={describedBy} required />
        <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}
          className="absolute top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 flex items-center justify-center" style={{ right: "2px", width: "44px", height: "44px" }}>
          {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
        </button>
      </div>
    </div>
  );

  const spinner = <span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" aria-hidden="true" />;

  let body;
  if (challenge) {
    body = <StaffVerification challenge={challenge} onSuccess={finish} onCancel={() => navigate('/staff/login', { replace: true })} />;
  } else if (state.loading) {
    body = (
      <div role="status" className="flex flex-col items-center text-gray-600" style={{ gap: "12px", padding: "40px 0" }}>
        <span className="w-8 h-8 border-2 border-teal-500 border-t-transparent rounded-full animate-spin" aria-hidden="true" />
        Checking your invitation…
      </div>
    );
  } else if (state.problem) {
    const usedWhileSignedIn = state.problem.code === "INVITE_USED" && staffUser;
    body = (
      <div className="text-center">
        <div className="mx-auto rounded-full bg-amber-50 text-amber-600 flex items-center justify-center" style={{ width: "56px", height: "56px", marginBottom: "16px" }}>
          <LinkIcon className="w-6 h-6" aria-hidden="true" />
        </div>
        <h1 className="font-bold text-gray-900" style={{ ...headingStyle, fontSize: "24px" }}>{PROBLEM_TITLES[state.problem.code] || "We couldn't open this invitation"}</h1>
        <p className="text-gray-600" style={{ fontSize: "15px", marginBottom: "24px" }}>{state.problem.message}</p>
        {state.problem.code === "NETWORK" ? (
          <button type="button" onClick={load} className={primaryClass} style={primaryStyle}>Try again</button>
        ) : (
          <Link to={usedWhileSignedIn ? "/" : "/staff/login"} className={primaryClass} style={primaryStyle}>
            {usedWhileSignedIn ? "Go to the home page" : "Go to staff login"}<ArrowRight className="w-4 h-4" aria-hidden="true" />
          </Link>
        )}
      </div>
    );
  } else if (invite) {
    const expires = invite.expiresAt ? new Date(invite.expiresAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
    body = (
      <>
        <div className="text-center" style={{ marginBottom: "24px" }}>
          <h1 className="font-bold text-gray-900 tracking-tight" style={headingStyle}>Join {invite.hotel.name}</h1>
          <p className="text-gray-600" style={{ fontSize: "15px" }}>
            {invite.invitedBy ? `${invite.invitedBy} invited you` : "You're invited"} to work as <strong>{roleLabel(invite.role)}</strong>.
          </p>
        </div>

        <dl className="rounded-xl border border-gray-200 bg-white text-sm" style={{ padding: "12px 16px", marginBottom: "20px", display: "grid", gap: "8px" }}>
          <div className="flex items-center gap-3"><Building2 className="w-4 h-4 text-teal-600 shrink-0" aria-hidden="true" /><dt className="sr-only">Hotel</dt><dd className="text-gray-800">{invite.hotel.name}</dd></div>
          <div className="flex items-center gap-3"><Mail className="w-4 h-4 text-teal-600 shrink-0" aria-hidden="true" /><dt className="sr-only">Email</dt><dd className="text-gray-800 [overflow-wrap:anywhere]">{invite.email}</dd></div>
          {expires && <div className="flex items-center gap-3"><CalendarClock className="w-4 h-4 text-teal-600 shrink-0" aria-hidden="true" /><dt className="sr-only">Expires</dt><dd className="text-gray-600">Link works until {expires}</dd></div>}
        </dl>

        {otherStaffInTab && (
          <p role="status" className={infoClass} style={{ padding: "12px 16px", marginBottom: "16px" }}>
            You're signed in to the staff portal as {staffUser.fullname || staffUser.email} in this tab. Accepting signs this tab in as {invite.email} instead.
          </p>
        )}

        {error && (
          <div role="alert" className={error.tone === "info" ? "rounded-xl border border-amber-300 bg-amber-50 text-amber-900 text-sm font-medium" : alertClass} style={{ padding: "12px 16px", marginBottom: "16px" }}>
            {error.message}
          </div>
        )}

        {signedInAsOther ? (
          <div className="rounded-xl border border-amber-300 bg-amber-50 text-amber-900" style={{ padding: "16px", fontSize: "14px" }}>
            <p>You're signed in as <strong className="[overflow-wrap:anywhere]">{state.viewer.email}</strong>, but this invitation is for <strong className="[overflow-wrap:anywhere]">{invite.email}</strong>.</p>
            <button type="button" onClick={switchAccount} disabled={busy} className={primaryClass} style={{ ...primaryStyle, marginTop: "12px" }}>
              Sign out and continue
            </button>
          </div>
        ) : isGuestInvite && signedInAsInvitee ? (
          <>
            <p className="text-gray-600" style={{ fontSize: "14px", marginBottom: "16px" }}>
              You're signed in as <strong>{state.viewer.fullname || invite.email}</strong>. Your StayHaven account becomes your staff account: you'll sign in from the staff login with the same password, and your past bookings stay in it. You won't be able to book stays as a guest with this email any more.
            </p>
            <button type="button" disabled={busy} onClick={() => run(() => acceptInviteAsExistingUser(token), "Could not accept the invitation. Please try again.")} className={primaryClass} style={primaryStyle}>
              {busy ? <>{spinner}Accepting…</> : "Accept Invitation"}
            </button>
          </>
        ) : isGuestInvite ? (
          <>
            <p className="text-gray-600" style={{ fontSize: "14px", marginBottom: "16px" }}>
              You already have a StayHaven account with this email. Sign in to accept: it becomes your staff account, your past bookings stay in it, and you'll no longer book stays as a guest with this email.
            </p>
            {googleBlock}
            <form onSubmit={onExistingSignIn} noValidate>
              {passwordField("invite-existing-password", "Your StayHaven password", password, setPassword, "current-password")}
              <div className="flex justify-end" style={{ marginBottom: "16px" }}>
                <Link to={`/forgot-password?email=${encodeURIComponent(invite.email)}`} className="inline-flex items-center text-teal-600 font-medium hover:underline" style={{ fontSize: "14px", minHeight: "44px", padding: "0 4px" }}>Forgot password?</Link>
              </div>
              <button type="submit" disabled={busy} className={primaryClass} style={primaryStyle}>
                {busy ? <>{spinner}Accepting…</> : "Sign In & Accept Invitation"}
              </button>
            </form>
          </>
        ) : (
          <>
            {googleBlock}
            <form onSubmit={onSetUp} noValidate>
              <div style={{ marginBottom: "16px" }}>
                <label htmlFor="invite-name" className="block text-gray-700 font-semibold" style={{ fontSize: "14px", marginBottom: "8px" }}>Full name</label>
                <div className="relative">
                  <User className="absolute top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" style={{ left: "16px", width: "18px", height: "18px" }} aria-hidden="true" />
                  <input id="invite-name" type="text" autoComplete="name" maxLength={120} value={fullname}
                    onChange={(e) => { setFullname(e.target.value); if (error) setError(null); }} className={fieldClass} style={fieldStyle()} required />
                </div>
              </div>
              {passwordField("invite-password", "Create a password", password, setPassword, "new-password", "invite-password-rules")}
              <PasswordRules password={password} id="invite-password-rules" />
              <div style={{ height: "16px" }} />
              {passwordField("invite-confirm", "Confirm password", confirm, setConfirm, "new-password")}
              <button type="submit" disabled={busy} className={primaryClass} style={{ ...primaryStyle, marginTop: "8px" }}>
                {busy ? <>{spinner}Setting up…</> : "Set Up Account"}
              </button>
            </form>
          </>
        )}

        <p className="text-center text-gray-500" style={{ fontSize: "13px", marginTop: "24px" }}>
          Not expecting this? You can ignore the email; nothing changes until you accept.
        </p>
      </>
    );
  }

  return (
    <StaffAuthLayout title="Welcome to the team" text="One step and you're on your hotel's dashboard." features={JOIN_POINTS} scene={<StaffOrders />}>
      {body}
    </StaffAuthLayout>
  );
};

export default StaffOnboard;
