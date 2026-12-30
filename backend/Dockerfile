# One image for every backend process. The command decides which one runs:
#
#   node dist/api/main.js         API (default), :4000, metrics :9464
#   node dist/worker/main.js      worker, metrics :9465
#   node dist/scheduler/main.js   scheduler, metrics :9466
#   node dist/scripts/migrate.js  migrations, once per deploy, before new code
#   node dist/scripts/seed.js     food and exercise catalogues, safe on every deploy
#
# The homelab runs on x86-64. On an Apple Silicon Mac, build with:
#   docker build --platform linux/amd64 -t rhythm-backend backend

FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# Runtime dependencies only: no TypeScript, no Nest CLI.
FROM node:24-trixie-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-trixie-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
# The numeric id of the image's "node" user, so Kubernetes can check runAsNonRoot.
USER 1000
EXPOSE 4000 9464 9465 9466
# node itself is the main process, so it receives SIGTERM and shuts down cleanly.
CMD ["node", "dist/api/main.js"]
