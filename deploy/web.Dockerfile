# Builds the browser client and serves it with Caddy, which is also the single public
# entry point: automatic HTTPS, static files, /api -> hub, /game -> game server (wss).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html style.css vite.config.js ./
COPY src ./src
COPY assets ./assets
# "/" = the hub is on the same origin as the page (Caddy routes /api there).
ARG VITE_HUB_URL=/
ENV VITE_HUB_URL=$VITE_HUB_URL
RUN npx vite build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
EXPOSE 80 443
