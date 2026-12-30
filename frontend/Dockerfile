# The Next.js web app: a standalone server on :3000.
#
# The homelab runs on x86-64. On an Apple Silicon Mac, build with:
#   docker build --platform linux/amd64 -t rhythm-web frontend

FROM node:24-trixie-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# next build writes this address into the image as the target of the /api/*
# rewrite. In the cluster the gateway sends /api/* to the API itself, so the
# rewrite goes unused; server-side calls read API_INTERNAL_URL again at run time.
ARG API_INTERNAL_URL=http://api:4000
RUN API_INTERNAL_URL=$API_INTERNAL_URL npm run build

FROM node:24-trixie-slim
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
# Listen on every address. Containers set HOSTNAME to their own name, and Next.js
# would listen only there, so a check on localhost would fail.
ENV HOSTNAME=0.0.0.0
# npm run build has already copied public/ and .next/static into standalone/.
COPY --from=build --chown=1000:1000 /app/.next/standalone ./
# The numeric id of the image's "node" user, so Kubernetes can check runAsNonRoot.
USER 1000
EXPOSE 3000
# node itself is the main process, so it receives SIGTERM and shuts down cleanly.
CMD ["node", "server.js"]
