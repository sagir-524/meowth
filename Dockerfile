# An alternative to PM2, not used in production (docs/guide/operations.md).
# One image for the web server (the default command) and the worker
# ("node ace.js worker"). See README.md.

FROM node:24-slim AS base
WORKDIR /app

# The build needs no .env, database, Redis or secret
FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Readable by the app user, whatever the file modes of the checkout are
RUN node ace build && chmod -R a+rX build

FROM base AS production-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM base
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3333 \
    TZ=UTC \
    LOG_LEVEL=info \
    SESSION_DRIVER=redis \
    LIMITER_STORE=redis \
    DB_PORT=5432 \
    REDIS_PORT=6379 \
    ATTACHMENTS_PATH=/var/lib/meowth/attachments
# The only folder of ours that the app user can write to. A new named volume
# mounted here takes over its owner.
RUN install -d -o node -g node -m 700 /var/lib/meowth/attachments
# So that files survive removing a container that was started without "-v"
VOLUME /var/lib/meowth/attachments
# Both belong to root, so the app cannot change itself
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/build ./
USER node
EXPOSE 3333
# For the web server. The worker has no HTTP server: run it with "--no-healthcheck"
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# No npm or shell in front, so that "docker stop" signals Node itself
CMD ["node", "bin/server.js"]
