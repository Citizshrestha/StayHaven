import { useEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// Opening a new page starts at its top (the browser keeps the old scroll
// position in a single-page app). Back/forward (POP) is left alone so the
// browser can restore where you were, and #anchor links still jump to their
// target.
const ScrollToTop = () => {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();

  useEffect(() => {
    if (navigationType === 'POP' || hash) return;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    // Dashboards scroll inside their own panel instead of the window.
    document.querySelectorAll('.sa-page-content').forEach((el) => { el.scrollTop = 0; });
  }, [pathname, hash, navigationType]);

  return null;
};

export default ScrollToTop;
