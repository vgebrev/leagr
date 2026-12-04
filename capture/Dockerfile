# leagr-capture: headless Chromium (headless shell only) + ffmpeg. Built and shipped by
# deploy.sh; see tasks/202604290819-whatsapp-integration-adr.md (Component 3).
#
# Same pinned base as the app's prod-deps stage. Not the official Playwright image: that is
# 3.65 GB with every browser; this is about 1.5 GB.
FROM node:24-bookworm-slim@sha256:2fe369e969550cde8e867afc3fe370b260140cab4a23d467074295b42163d553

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
