# The image for the companion server.
#
# It serves two things: the built app, and the API the app talks to. On a host in the
# cloud that means one address for both, so an installed copy of the app is complete on
# its own — no server to start, no local address to allow, no CORS.
#
#   docker build -t zuno .
#   docker run -p 8787:8787 -e ZUNO_ACCESS_KEY=... -v zuno-data:/data zuno
#
# The server has no dependencies at all, so the final image carries only Node, the
# server and the bundle.

# -- build ---------------------------------------------------------------------
FROM node:22-alpine AS build

WORKDIR /app

# The dependencies first, so a change to the source does not reinstall them.
COPY package.json package-lock.json ./
RUN npm install --no-audit --no-fund

COPY . .

# The web bundle. The desktop build is not needed and is not built.
RUN npm run web:build

# -- run -----------------------------------------------------------------------
FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    ZUNO_HOST=0.0.0.0 \
    ZUNO_PORT=8787 \
    ZUNO_DATA_DIR=/data

# The server, and the bundle it serves.
COPY --from=build /app/server ./server
COPY --from=build /app/dist ./dist

# The state: the YouTube session, the offline store and the logs. A volume keeps it
# across restarts, which is the difference between a server and a server that forgets.
VOLUME ["/data"]

EXPOSE 8787

# The health check answers without a key, so the platform's own check can use it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/__zuno/health || exit 1

CMD ["node", "server/index.mjs"]
