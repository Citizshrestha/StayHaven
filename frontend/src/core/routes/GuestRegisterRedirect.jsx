import { Navigate, useLocation } from 'react-router-dom';

// /register is retired: guests sign up on /guest/register, and staff accounts
// only come from an invitation. Old links keep their payment return
// (?paymentAttempt=) and "send me back to" details.
export default function GuestRegisterRedirect() {
  const location = useLocation();
  return <Navigate to={`/guest/register${location.search}`} state={location.state} replace />;
}
