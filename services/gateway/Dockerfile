FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json tsconfig.json ./
COPY packages/core/package.json packages/core/tsconfig.json ./packages/core/
COPY packages/react/package.json packages/react/tsconfig.json ./packages/react/
COPY services/gateway/package.json services/gateway/tsconfig.json ./services/gateway/

RUN npm install --no-audit --no-fund

COPY packages/core/src ./packages/core/src
COPY packages/react/src ./packages/react/src
COPY services/gateway/src ./services/gateway/src

RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3097
ENV SQLITE_PATH=/var/lib/algorand-pay/gateway.db

RUN addgroup -S algopay && adduser -S algopay -G algopay \
  && mkdir -p /var/lib/algorand-pay \
  && chown -R algopay:algopay /var/lib/algorand-pay

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/core/package.json ./packages/core/package.json
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/services/gateway/package.json ./services/gateway/package.json
COPY --from=builder /app/services/gateway/dist ./services/gateway/dist

USER algopay
EXPOSE 3097

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3097/health || exit 1

CMD ["node", "services/gateway/dist/server.js"]
