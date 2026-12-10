FROM rust:slim-bookworm AS rust-builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends gcc libc6-dev \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY native/collab/Cargo.toml native/collab/Cargo.lock native/collab/build.rs ./native/collab/
COPY native/collab/src ./native/collab/src

RUN cargo build --release --locked --manifest-path native/collab/Cargo.toml \
  && ARCH="$(uname -m)" \
  && case "$ARCH" in \
       x86_64) NODE_ARCH="x64" ;; \
       aarch64|arm64) NODE_ARCH="arm64" ;; \
       *) NODE_ARCH="$ARCH" ;; \
     esac \
  && cp native/collab/target/release/libmerak_native_collab.so "native/collab/merak-native-collab.linux-${NODE_ARCH}.node"

FROM node:24-bookworm-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

WORKDIR /app
RUN npm install -g pnpm@12.0.0

FROM base AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
COPY packages/ui/package.json ./packages/ui/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps

RUN pnpm build

FROM base AS prod-deps

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
COPY packages/ui/package.json ./packages/ui/

RUN pnpm install --prod --frozen-lockfile --filter @merak/server...

FROM node:24-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/app/data \
    BACKUP_DIR=/app/data/backups \
    STATIC_DIR=/app/apps/web/dist \
    SERVE_STATIC=true

COPY --from=prod-deps /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/server/package.json ./apps/server/package.json
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=prod-deps /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=prod-deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps /app/packages/ui/package.json ./packages/ui/package.json
COPY --from=prod-deps /app/packages/ui/node_modules ./packages/ui/node_modules

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/ui/dist ./packages/ui/dist
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=rust-builder /app/native/collab/merak-native-collab.*.node ./native/collab/

# Expose @ui-sdk/core for apps/server's createRequire("@ui-sdk/core/web.css") and verify native addons.
RUN mkdir -p /app/node_modules/@ui-sdk \
  && ln -s ../../packages/ui/node_modules/@ui-sdk/core /app/node_modules/@ui-sdk/core \
  && node -e "import('node:module').then(async ({ createRequire }) => { const req = createRequire('/app/apps/server/dist/app.js'); req.resolve('@ui-sdk/core/web.css'); const Database = req('better-sqlite3'); const db = new Database(':memory:'); db.prepare('SELECT 1').get(); db.close(); const sharp = req('sharp'); const webp = await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).webp().toBuffer(); if (!webp.byteLength) throw new Error('Expected non-empty sharp webp buffer'); const { initNativeCollabEngine } = await import('/app/apps/server/dist/collab/native-loader.js'); const info = initNativeCollabEngine(); if (info.engine !== 'native') throw new Error('Expected native collab addon, got: ' + info.info); console.log('Verified native addons:', info.info, 'sharp:', sharp.versions.sharp); })" \
  && mkdir -p /app/data \
  && chown -R node:node /app/data

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/server/dist/index.js"]
