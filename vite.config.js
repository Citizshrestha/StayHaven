import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { validateProductionBuild } from './config/productionBuild.mjs';

const root = fileURLToPath(new URL('./frontend', import.meta.url));
export default defineConfig(({ mode, command }) => {
  if (command === 'build' && mode === 'production') {
    // Vite derives import.meta.env.PROD and the React runtime from NODE_ENV.
    // A hosting override must never turn the production build into a dev bundle.
    process.env.NODE_ENV = 'production';
    // Production builds are always validated. Sandbox overrides must be asked
    // for explicitly and are never the default (they used to be on unless
    // LIVE_BUILD=true was set, so ordinary deploys skipped every check).
    const allowLocalApi = process.env.ALLOW_LOCAL_API_IN_PROD_BUILD === 'true';
    const sources = validateProductionBuild(loadEnv(mode, root, 'VITE_'), { allowLocalApi });
    if (process.env.VERCEL === '1') {
      const config = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8'));
      const policy = config.headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy')?.value;
      const allowed = policy?.match(/(?:^|;)\s*connect-src\s+([^;]+)/)?.[1].trim().split(/\s+/) || [];
      if (sources.some(source => !allowed.includes(source))) {
        throw new Error('Update vercel.json connect-src to match the configured API and Socket.IO origins');
      }
    }
    if (allowLocalApi) console.warn('[build] Sandbox overrides enabled. This artifact must not serve live customers.');
  }
  return {
    root,
    // VITE_* files live in frontend/ (.env, .env.production). A repo-root
    // .env is not read.
    envDir: root,
    define: { 'import.meta.env.VITE_SENTRY_RELEASE': JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA || '') },
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': fileURLToPath(new URL('./frontend/src', import.meta.url)) } },
    build: {
      outDir: fileURLToPath(new URL('./dist', import.meta.url)),
      emptyOutDir: true,
      rollupOptions: { output: { manualChunks(id) {
        if (!id.includes('node_modules')) return;
        if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return 'react-vendor';
        if (/node_modules\/(framer-motion|motion-dom|motion-utils|gsap)\//.test(id)) return 'animation';
      } } },
    },
  };
});
