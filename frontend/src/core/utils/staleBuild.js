// After a new deploy, a tab opened earlier still runs the old build. When it
// opens a page it hasn't loaded yet (for example /forgot-password then
// /reset-password), it asks for a file the new deploy no longer has, and the
// page crashed with "Something went wrong". Reload once to pick up the new
// build instead. The time guard stops a loop if the file is really missing.
const KEY = 'sh_stale_build_reload';
const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch dynamically|Loading chunk [\w-]+ failed|Unable to preload CSS/i;

export const isStaleBuildError = (error) => STALE.test(String(error?.message || error || ''));

export const reloadForNewBuild = () => {
  let last = 0;
  try { last = Number(sessionStorage.getItem(KEY) || 0); } catch { /* private mode */ }
  if (Date.now() - last < 30000) return false;
  try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* private mode */ }
  window.location.reload();
  return true;
};

export const installStaleBuildReload = () => {
  // Vite raises this when a lazy page's file (or its CSS) can't be loaded.
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadForNewBuild()) event.preventDefault();
  });
};
