# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# MAIR-436: keep the exact Node release aligned with all frontend CI workflows.
ARG NODE_VERSION=24.22.1
FROM node:${NODE_VERSION}-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS dependencies
WORKDIR /app

# Keep the tracked npm policy read-only and the existing CI credential ephemeral.
COPY package.json package-lock.json ./
COPY vendor/ ./vendor/
RUN --mount=type=secret,id=node_auth_token,env=NODE_AUTH_TOKEN,required=true \
    --mount=type=bind,source=.npmrc,target=/app/.npmrc \
    npm ci

# Copie du code source et build
FROM dependencies AS builder
COPY . .
RUN npm run build

# --- Runtime base: only Node and the existing healthcheck are needed. ---
FROM node:${NODE_VERSION}-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS runtime-base
WORKDIR /app

# Sécurité & Healthcheck
# Refresh the vulnerable base packages through signed Debian repositories (apt: CVE-2026-109518, libpam: CVE-2025-6020, libzstd1: CVE-2026-124851, zlib1g: CVE-2026-85091, util-linux: CVE-2026-53613, glibc: CVE-2026-136270, shadow-utils: CVE-2026-150246).
RUN apt-get -o Acquire::Retries=0 update && apt-get -o Acquire::Retries=0 install -y --no-install-recommends curl libpcre2-8-0 perl-base apt \
       libpam0g libpam-modules libpam-modules-bin libpam-runtime libzstd1 zlib1g \
       bsdutils libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux util-linux-extra libc6 libc-bin login passwd \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpcre2-8-0)" ge '10.42-1+deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl-base)" ge '5.36.0-7+deb12u4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge '2.6.2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam-modules)" ge '1.5.2-6+deb12u3' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.4+dfsg2-5+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge '1:1.2.13.dfsg-1+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libmount1)" ge '2.38.1-5+deb12u4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge '2.36-9+deb12u15' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge '1:4.13.1+dfsg1-0+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login)" ge '1:4.13.1+dfsg1-0+deb12u1' \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v1.22.22 \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 nextjs

# --- Standalone runner ---
FROM runtime-base AS runner
# Configuration de l'environnement
ENV NODE_ENV=production
ENV HOSTNAME="0.0.0.0"
ENV PORT=5000
# Memory: the front runs under the 256 MiB limit of a front in the chart. On Node 24 V8 keeps a heap far larger than the
# live data (about 55 MiB used for 180-240 MiB reserved under the k6 load) and the container is OOM-killed. Bounding the old
# generation and the young generation brings the peak from 320-420 MiB to about 190 MiB locally.
ENV NODE_OPTIONS="--max-old-space-size=96 --max-semi-space-size=4"

# On copie le dossier standalone qui contient déjà son propre node_modules
# Note: Assure-toi que "output: 'standalone'" est bien activé dans ton next.config.js
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs

EXPOSE 5000

CMD ["node", "server.js"]
