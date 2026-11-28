# StayHaven — Frontend (React 19 + Vite 7)

Single-page Progressive Web App for the **StayHaven** Hotel Booking & Order Management System.

> For full architecture, environment setup, Docker Compose, and deployment instructions, see the root [README.md](../README.md).

## Tech Stack
- **React 19**, **Vite 7**, **Tailwind CSS 4**, **React Router 7**
- **Socket.IO Client** (real-time orders, notifications, messaging, WebRTC signaling)
- **Google OAuth**, **Framer Motion**, **GSAP**, **Lucide Icons**, optional **Stripe Elements** (currently disabled)
- **PWA** (`public/manifest.webmanifest`, `public/sw.js`)

## Development & Scripts

The root `vite.config.js` builds this package from the repository root (`root: './frontend'`, `outDir: './dist'`).

```bash
# From repository root
npm run frontend        # Start Vite dev server (http://localhost:5173)
npm run lint            # Run ESLint across frontend/src
npm run test:frontend   # Run frontend unit & contract tests (node:test)
npm run build           # Production build with env/security validation
npm run build:verify    # Verification build (--mode verify)
```

Copy `frontend/.env.example` to `frontend/.env` before running locally (`VITE_API_BASE_URL=http://localhost:3000`).
