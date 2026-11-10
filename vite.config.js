import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { validateProductionBuild } from './config/productionBuild.mjs';

const root = fileURLToPath(new URL('./frontend', import.meta.url));
export default defineConfig(({ mode, command }) => {
  if (command === 'build' && mode === 'production') {
    // SANDBOX DEPLOYMENT (temporary): no live Stripe key or production API yet,
    // so the build is allowed to ship with a Stripe TEST key and a non-production
    // API origin. This deliberately relaxes the production safety guard.
    // GO-LIVE: set LIVE_BUILD=true in the Vercel env (and provide a pk_live_ key +
    // real HTTPS API origin) to re-enable the full guard. Then delete this block.
    const sandboxBuild = process.env.LIVE_BUILD !== 'true';
    const allowTestKeys = sandboxBuild || process.env.ALLOW_TEST_PAYMENT_KEYS_IN_PROD_BUILD === 'true';
    const allowLocalApi = sandboxBuild || process.env.ALLOW_LOCAL_API_IN_PROD_BUILD === 'true';
    validateProductionBuild(loadEnv(mode, root, 'VITE_'), { allowTestKeys, allowLocalApi });
    if (allowTestKeys || allowLocalApi) console.warn('[build] Sandbox overrides enabled. This artifact must not serve live customers.');
  }
  return {
    root,
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': fileURLToPath(new URL('./frontend/src', import.meta.url)) } },
    build: {
      outDir: fileURLToPath(new URL('./dist', import.meta.url)),
      emptyOutDir: true,
      rollupOptions: { output: { manualChunks(id) {
        if (!id.includes('node_modules')) return;
        if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return 'react-vendor';
        if (/node_modules\/(@stripe|stripe)\//.test(id)) return 'payments';
        if (/node_modules\/(framer-motion|motion-dom|motion-utils|gsap)\//.test(id)) return 'animation';
      } } },
    },
  };
});
