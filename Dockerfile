# syntax=docker/dockerfile:1
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@12.28.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
COPY public ./public
RUN pnpm build && pnpm prune --prod --ignore-scripts

FROM node:${NODE_VERSION}-alpine
LABEL org.opencontainers.image.source="https://github.com/K0bus/NasBoard" \
      org.opencontainers.image.description="Homelab dashboard for *arr, qBittorrent, Jellyfin, Seerr and Uptime Kuma"
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/config/nasboard.db \
    DATA_ROOT=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
# Unraid convention: nobody:users (99:100). /config holds the SQLite database.
RUN mkdir -p /config && chown 99:100 /config
USER 99:100
VOLUME ["/config"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
CMD ["node", "dist/server.js"]
