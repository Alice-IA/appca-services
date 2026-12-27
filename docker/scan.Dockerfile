# ==============================================================================
# Appca Scan — Mobile Employee PWA Dockerfile (Dockploy: scan.appca.app)
# Runtime: Standalone Next.js Frontend (ZERO server/private secrets)
# ==============================================================================

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Public build-time variables only (strictly NO private keys)
ARG NEXT_PUBLIC_APP_URL=https://scan.appca.app
ARG NEXT_PUBLIC_DASHBOARD_API_URL=https://dashboard.appca.app
ARG NEXT_PUBLIC_DEFAULT_CURRENCY=MXN
ARG NEXT_PUBLIC_DEFAULT_TIMEZONE=America/Mexico_City
ARG NEXT_PUBLIC_INSFORGE_URL=https://wallet.argus-ai.dev
ARG NEXT_PUBLIC_INSFORGE_ANON_KEY=""

ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_DASHBOARD_API_URL=$NEXT_PUBLIC_DASHBOARD_API_URL \
    NEXT_PUBLIC_DEFAULT_CURRENCY=$NEXT_PUBLIC_DEFAULT_CURRENCY \
    NEXT_PUBLIC_DEFAULT_TIMEZONE=$NEXT_PUBLIC_DEFAULT_TIMEZONE \
    NEXT_PUBLIC_INSFORGE_URL=$NEXT_PUBLIC_INSFORGE_URL \
    NEXT_PUBLIC_INSFORGE_ANON_KEY=$NEXT_PUBLIC_INSFORGE_ANON_KEY \
    NEXT_OUTPUT_STANDALONE=1 \
    NEXT_TELEMETRY_DISABLED=1

RUN npm run build:scan

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3001 \
    HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/scan/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/scan/public ./apps/scan/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/scan/.next/static ./apps/scan/.next/static

USER nextjs
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/api/health || exit 1

CMD ["node", "apps/scan/server.js"]
