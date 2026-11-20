// Where a person goes right after signing in on the guest sign-in pages.
// Order: an unfinished online payment, then an unfinished booking, then a
// staff dashboard for staff accounts, then the page that sent them here, and
// otherwise the home page (a guest opens the dashboard from the navbar).
import { toast } from 'react-toastify';
import { normalizeRole } from '../../../../core/utils/roles';
import { staffHomeRoute } from '../../../../core/routes/staffRoleRoutes';

const ID = /^[a-f\d]{24}$/i;

// Only same-site paths, and never back to a sign-in page.
export const safeReturnPath = (value) => (typeof value === 'string' && /^\/(?!\/)/.test(value)
  && !/^\/(guest\/login|login|register|staff\/login)\b/.test(value) ? value : null);

export const paymentAttemptFrom = (search) => {
  const id = new URLSearchParams(search).get('paymentAttempt');
  return ID.test(id || '') ? id : null;
};

export function finishSignIn({ response, navigate, location, staffLogin, fallback = '/' }) {
  const attempt = paymentAttemptFrom(location.search);
  if (attempt) {
    navigate(`/payment-callback?attempt=${attempt}`, { replace: true });
    return;
  }

  const pending = sessionStorage.getItem('pendingBooking');
  if (pending) {
    sessionStorage.removeItem('pendingBooking');
    try {
      const booking = JSON.parse(pending);
      const back = safeReturnPath(booking.returnUrl);
      const hotelId = typeof booking.hotelId === 'string' && ID.test(booking.hotelId) ? booking.hotelId : null;
      if (back || hotelId) {
        toast.info('Resuming your booking…', { autoClose: 2000 });
        navigate(back || `/hotels/${hotelId}`, { replace: true, state: { resumeBooking: booking } });
        return;
      }
    } catch { /* a broken saved booking is dropped */ }
  }

  const role = normalizeRole(response.role);
  const staffHome = staffHomeRoute(role) || (role === 'kitchen' ? '/kitchen-dashboard' : null);
  if (staffHome) {
    const staffUser = {
      _id: response._id,
      fullname: response.fullname || response.username || 'Staff Member',
      username: response.username,
      email: response.email,
      role: response.role,
      profilePicture: response.profilePicture,
    };
    // Tab-scoped on purpose (see StaffAuthContext).
    sessionStorage.setItem('staffAccessToken', response.accessToken);
    sessionStorage.setItem('staffUser', JSON.stringify(staffUser));
    sessionStorage.setItem('staffRole', response.role);
    staffLogin?.(staffUser);
    // Let React apply the staff session before the protected route checks it.
    setTimeout(() => navigate(staffHome, { replace: true }), 0);
    return;
  }

  navigate(safeReturnPath(location.state?.from) || fallback, { replace: true });
}
