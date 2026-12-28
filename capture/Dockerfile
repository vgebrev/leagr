# leagr-capture: headless Chromium (headless shell only) + ffmpeg. Built and shipped by
# deploy.sh; see tasks/202604290819-whatsapp-integration-adr.md (Component 3).
#
# Same pinned base as the app's prod-deps stage. Not the official Playwright image: that is
# 3.65 GB with every browser; this is about 1.5 GB.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    MUSIC_DIR=/music

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium \
 && apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*

COPY src ./src

# The image's built-in unprivileged user
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
