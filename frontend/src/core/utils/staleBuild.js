// After a new deploy, a tab opened earlier still runs the old build. When it
// opens a page it hasn't loaded yet (for example /forgot-password then
// /reset-password), it asks for a file the new deploy no longer has, and the
// page crashed with "Something went wrong". Reload once to pick up the new
// build instead. Only retry once per built bundle in a tab.
const KEY = 'sh_stale_build_reload';
const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch dynamically|Loading chunk [\w-]+ failed|Unable to preload CSS/i;

export const isStaleBuildError = (error) => STALE.test(String(error?.message || error || ''));

export const reloadForNewBuild = (tab = window) => {
  if (tab.navigator?.onLine === false) return false;
  try {
    // Vite hashes production bundles. A new hash allows another retry, but
    // keep a cooldown across builds in case different servers alternate.
    const storage = tab.sessionStorage;
    const bundle = import.meta.url;
    const last = Number(storage.getItem(KEY) || 0);
    if (storage.getItem(KEY + '_bundle') === bundle || Date.now() - last < 30000) return false;
    storage.setItem(KEY, String(Date.now()));
    storage.setItem(KEY + '_bundle', bundle);
    if (storage.getItem(KEY + '_bundle') !== bundle) return false;
    tab.location.reload();
    return true;
  } catch {
    // Without persistent per-tab state we cannot safely prevent a loop.
    return false;
  }
};

export const installStaleBuildReload = (tab = window) => {
  tab.addEventListener('vite:preloadError', (event) => {
    // Vite also reports exceptions thrown while evaluating a lazy module.
    // Leave those and failed retries visible to the normal error boundary.
    if (isStaleBuildError(event.payload) && reloadForNewBuild(tab)) event.preventDefault();
  });
};
