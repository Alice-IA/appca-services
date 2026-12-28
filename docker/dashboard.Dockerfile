# ==============================================================================
# Appca Dashboard — Production Server Dockerfile (Dockploy: dashboard.appca.app)
# Runtime: Node.js + Next.js Server (includes app/api, auth, Stripe, Wallet, Outbox)
# Zero secrets are baked into the image; all private vars are injected at runtime.
# ==============================================================================

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Public build-time variables only (NEVER pass private keys as build ARGs)
ARG NEXT_PUBLIC_APP_URL=https://dashboard.appca.app
ARG NEXT_PUBLIC_LANDING_URL=https://appca.app
ARG NEXT_PUBLIC_SCAN_URL=https://scan.appca.app
ARG NEXT_PUBLIC_DEFAULT_CURRENCY=MXN
ARG NEXT_PUBLIC_DEFAULT_TIMEZONE=America/Mexico_City
ARG NEXT_PUBLIC_INSFORGE_URL=https://wallet.argus-ai.dev
ARG NEXT_PUBLIC_INSFORGE_ANON_KEY=""

ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_LANDING_URL=$NEXT_PUBLIC_LANDING_URL \
    NEXT_PUBLIC_SCAN_URL=$NEXT_PUBLIC_SCAN_URL \
    NEXT_PUBLIC_DEFAULT_CURRENCY=$NEXT_PUBLIC_DEFAULT_CURRENCY \
    NEXT_PUBLIC_DEFAULT_TIMEZONE=$NEXT_PUBLIC_DEFAULT_TIMEZONE \
    NEXT_PUBLIC_INSFORGE_URL=$NEXT_PUBLIC_INSFORGE_URL \
    NEXT_PUBLIC_INSFORGE_ANON_KEY=$NEXT_PUBLIC_INSFORGE_ANON_KEY \
    NEXT_OUTPUT_STANDALONE=1 \
    NEXT_TELEMETRY_DISABLED=1

RUN npm run build:dashboard

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Install OpenSSL runtime required for PKCS#7 detached signing of Apple Wallet `.pkpass` bundles
RUN apk add --no-cache openssl && \
    addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
