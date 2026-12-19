# Everything in ONE container, for hosts that give you a single free service (Render free).
# Caddy listens on $PORT and routes: /  -> static client, /api -> hub, /game -> game server.
# Postgres is external (Neon): this container keeps no state, so Render can wipe it freely.
FROM node:22-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html style.css vite.config.js ./
COPY src ./src
COPY assets ./assets
ENV VITE_HUB_URL=/
RUN npx vite build

FROM golang:1.27-alpine AS hub
WORKDIR /src
COPY server-go/go.mod server-go/go.sum ./
RUN go mod download
COPY server-go/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/hub ./cmd/hub

FROM node:22-alpine
ENV NODE_ENV=production XDG_DATA_HOME=/tmp/xdg-data XDG_CONFIG_HOME=/tmp/xdg-config
RUN apk add --no-cache tini ca-certificates
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY server ./server
RUN rm -rf server/data server/registry.js

COPY --from=hub /out/hub /usr/local/bin/hub
COPY --from=caddy:2-alpine /usr/bin/caddy /usr/local/bin/caddy
COPY --from=web /app/dist /srv
COPY deploy/Caddyfile.render /etc/caddy/Caddyfile
COPY deploy/render-start.sh /usr/local/bin/render-start
RUN chmod +x /usr/local/bin/render-start

USER node
EXPOSE 10000
ENTRYPOINT ["/sbin/tini", "--", "render-start"]
