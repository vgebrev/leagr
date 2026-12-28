# Base images are pinned by digest so a compromised or retagged upstream cannot
# silently enter a build. The tag is kept alongside the digest for readability.
# To pick up upstream patches, re-resolve each with:
#   docker buildx imagetools inspect <tag> --format '{{.Manifest.Digest}}'

# --- Stage 1: Build the app ---
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder

WORKDIR /app

COPY package.json package-lock.json ./

# npm silently skips an optional dependency whose download fails, and sharp's native
# binaries are optional. Load sharp in the same step, so that a partial install fails here
# instead of being cached (or, in the prod-deps stage, shipped).
RUN npm ci && node -e "require('sharp')"

COPY . .

RUN npm run build
RUN mkdir -p /app/data
RUN mkdir -p /app/logs

# --- Stage 2: Install only production dependencies ---
# Must be a glibc base matching the distroless debian-13 runtime below. sharp's
# prebuilt binaries are libc-specific, and npm only installs the variant matching
# the build platform, so installing here on alpine (musl) ships binaries the
# runtime cannot load.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./

# --ignore-scripts: nothing that ships needs an install script (fsevents is the
# only dependency with one and it is darwin-only), so refusing to run them
# closes the postinstall supply-chain vector. Do NOT add this to the builder
# stage above - the build depends on `prepare` running `svelte-kit sync`.
RUN npm ci --omit=dev --ignore-scripts && node -e "require('sharp')"

# --- Stage 3: Final minimal image (distroless, nonroot) ---
# The :nonroot variant runs as uid/gid 65532 instead of root. Baking it into the
# image means the container stays unprivileged even if run without --user.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661

WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/build ./build
COPY --from=builder /app/package*.json ./
# data and logs are bind-mounted in production and these copies are shadowed,
# but owning them as 65532 keeps the image runnable without mounts.
COPY --from=builder --chown=65532:65532 /app/data ./data
COPY --from=builder --chown=65532:65532 /app/logs ./logs

EXPOSE 3000

CMD ["build"]

# --- Stage 3 (Alt): Debug image (node alpine) ---
# Swap in when you need a shell in the running container. Note this reverts to
# root and to a musl base, so it is for local debugging only - never deploy it.
#FROM node:26-alpine
#
#WORKDIR /app
#
#COPY --from=prod-deps /app/node_modules ./node_modules
#COPY --from=builder /app/build ./build
#COPY --from=builder /app/package*.json ./
#COPY --from=builder /app/data ./data
#
#EXPOSE 3000
#
#CMD ["node", "build"]
