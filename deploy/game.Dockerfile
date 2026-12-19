# The Node game server. It imports the client's terrain code (../src/world.js, which
# needs `three`), so the image carries /app/src and the root package's dependencies too.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src
COPY server ./server
# Never ship a developer's saved worlds, and keep the legacy registry out of the image's purpose.
RUN rm -rf server/data server/registry.js && mkdir -p server/data && chown -R node:node server/data

USER node
WORKDIR /app/server
EXPOSE 8081
# `ws` plus plain HTTP share the port; /healthz answers without needing a ticket.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8081/healthz >/dev/null || exit 1
ENTRYPOINT ["node", "index.js"]
