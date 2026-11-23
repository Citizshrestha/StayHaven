# syntax=docker/dockerfile:1

# Build from the repository root so Vite has access to root package.json,
# vite.config.js, config/productionBuild.mjs, and frontend/:
#   docker build -f frontend/Dockerfile --build-arg VITE_API_BASE_URL=https://api.example.com .

FROM node:22-bookworm-slim AS base
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

# ── Development stage (Vite dev server with HMR) ──
FROM base AS development
COPY --chown=node:node vite.config.js ./
COPY --chown=node:node config ./config
COPY --chown=node:node frontend ./frontend
RUN mkdir -p /app/node_modules/.vite /app/frontend/.vite && \
    chown -R node:node /app/node_modules/.vite /app/frontend
USER node
EXPOSE 5173
CMD ["npx", "vite", "--host", "0.0.0.0", "--port", "5173"]

# ── Builder stage (compiles React + Vite SPA to /app/dist) ──
FROM base AS builder
COPY vite.config.js ./
COPY config ./config
COPY frontend ./frontend

# Public browser build arguments (inlined by Vite; never pass server secrets here)
ARG VITE_API_BASE_URL
ARG VITE_API_URL
ARG VITE_SOCKET_URL
ARG VITE_GOOGLE_CLIENT_ID
ARG VITE_STRIPE_PUBLISHABLE_KEY
ARG ALLOW_LOCAL_API_IN_PROD_BUILD=false
ARG ALLOW_TEST_PAYMENT_KEYS_IN_PROD_BUILD=false

ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_API_URL=$VITE_API_URL \
    VITE_SOCKET_URL=$VITE_SOCKET_URL \
    VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID \
    VITE_STRIPE_PUBLISHABLE_KEY=$VITE_STRIPE_PUBLISHABLE_KEY \
    ALLOW_LOCAL_API_IN_PROD_BUILD=$ALLOW_LOCAL_API_IN_PROD_BUILD \
    ALLOW_TEST_PAYMENT_KEYS_IN_PROD_BUILD=$ALLOW_TEST_PAYMENT_KEYS_IN_PROD_BUILD

RUN npm run build

# ── Production stage (serves static SPA + proxies /api and /socket.io via Nginx) ──
FROM nginx:1.27-alpine AS production

ENV BACKEND_HOST=backend \
    BACKEND_PORT=3000 \
    NGINX_ENVSUBST_FILTER=^BACKEND_

COPY frontend/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/nginx-health || exit 1

CMD ["nginx", "-g", "daemon off;"]
