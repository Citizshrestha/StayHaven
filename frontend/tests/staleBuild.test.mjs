import assert from 'node:assert/strict';
import test from 'node:test';
import { installStaleBuildReload, reloadForNewBuild } from '../src/core/utils/staleBuild.js';

function createTab() {
  const tab = new EventTarget();
  const values = new Map();
  tab.sessionStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  tab.navigator = { onLine: true };
  tab.reloads = 0;
  tab.location = { reload: () => tab.reloads++ };
  installStaleBuildReload(tab);
  return tab;
}

function preloadFailure(tab, message) {
  const event = new Event('vite:preloadError', { cancelable: true });
  event.payload = new Error(message);
  tab.dispatchEvent(event);
  return event.defaultPrevented;
}

test('retry one failed lazy import per bundle, including across the error boundary and a reload', () => {
  const tab = createTab();
  assert.ok(preloadFailure(tab, 'Failed to fetch dynamically imported module: /assets/old.js'));
  assert.equal(reloadForNewBuild(tab), false);
  assert.equal(tab.reloads, 1);
  const next = createTab();
  next.sessionStorage = tab.sessionStorage;
  next.sessionStorage.setItem('sh_stale_build_reload', '1');
  assert.equal(preloadFailure(next, 'Unable to preload CSS for /assets/old.css'), false);
  assert.equal(next.reloads, 0);
});

test('preserve real module exceptions and let missing CSS recover', () => {
  const tab = createTab();
  assert.equal(preloadFailure(tab, 'Cannot access data before initialization'), false);
  assert.equal(tab.reloads, 0);
  assert.ok(preloadFailure(tab, 'Unable to preload CSS for /assets/old.css'));
  assert.equal(tab.reloads, 1);
});

test('offline and unavailable session storage never start a reload loop', () => {
  const tab = createTab();
  tab.navigator.onLine = false;
  assert.equal(reloadForNewBuild(tab), false);
  tab.navigator.onLine = true;
  tab.sessionStorage.setItem = () => {};
  assert.equal(reloadForNewBuild(tab), false);
  tab.sessionStorage.setItem = () => { throw new Error('Quota exceeded'); };
  assert.equal(reloadForNewBuild(tab), false);
  Object.defineProperty(tab, 'sessionStorage', { get() { throw new Error('Blocked'); } });
  assert.equal(preloadFailure(tab, 'Importing a module script failed'), false);
  assert.equal(tab.reloads, 0);
});
