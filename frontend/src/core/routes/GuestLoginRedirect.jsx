import { Navigate, useLocation } from 'react-router-dom';

// /login is retired: guests sign in on /guest/login. Old links and bookmarks
// still work, and the payment return (?paymentAttempt=) and "send me back to"
// details travel with them.
export default function GuestLoginRedirect() {
  const location = useLocation();
  return <Navigate to={`/guest/login${location.search}`} state={location.state} replace />;
}
